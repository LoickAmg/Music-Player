//! Commandes Tauri exposées au frontend (`invoke("...")`). Cette couche
//! ne fait que de la coordination : la vraie logique vit dans les modules
//! `queue`, `library`, `playlists`, `session`, `eq` et `audio`.

use crate::state::Locked;
use crate::library::{self, Track};
use crate::lyrics::{self, Lyrics};
use crate::playlists::Playlist;
use crate::queue::RepeatMode;
use crate::session::SessionState;
use crate::sharing::{self, ImportResult};
use crate::state::AppState;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
#[cfg(not(target_os = "android"))]
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, Serialize)]
pub struct PlaybackStatus {
    pub current_track: Option<Track>,
    pub position_secs: f64,
    pub is_paused: bool,
    pub volume: f32,
}

#[derive(Debug, Serialize)]
pub struct QueueView {
    pub track_ids: Vec<String>,
    pub position: Option<usize>,
    pub shuffle: bool,
    pub repeat: RepeatMode,
}

// Les imports apparus après le début du scan doivent survivre à son résultat.
fn preserve_new_imports(previous: &[Track], current: &[Track], scanned: &mut Vec<Track>) {
    let previous_ids: std::collections::HashSet<&str> = previous.iter().map(|t| t.id.as_str()).collect();
    let mut present: std::collections::HashSet<String> = scanned.iter().map(|t| t.id.clone()).collect();
    for track in current.iter().filter(|t| !previous_ids.contains(t.id.as_str())) {
        if present.insert(track.id.clone()) {
            scanned.push(track.clone());
        }
    }
}

#[cfg(test)]
mod scan_import_tests {
    use super::{preserve_new_imports, Track};

    fn track(id: &str) -> Track {
        Track {
            id: id.into(), path: format!("{id}.mp3"), title: id.into(),
            artist: String::new(), album: String::new(), album_artist: String::new(),
            track_no: None, disc_no: None, year: None, genre: None,
            duration_secs: 180.0, has_cover: false, added_secs: 0, damage: None,
        }
    }

    #[test]
    fn keeps_concurrent_imports_without_restoring_removed_tracks_or_duplicates() {
        let previous = vec![track("removed"), track("existing")];
        let current = vec![track("removed"), track("existing"), track("new"), track("already-scanned")];
        let mut scanned = vec![track("existing"), track("already-scanned")];
        preserve_new_imports(&previous, &current, &mut scanned);
        let ids: Vec<&str> = scanned.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, ["existing", "already-scanned", "new"]);
    }
}

fn start_playback(state: &State<AppState>, path: &str) -> Result<(), String> {
    let volume = *state.volume.locked();
    state.audio.play(path, volume)
}

fn track_or_stop(state: &State<AppState>, id: Option<String>) -> Result<Option<Track>, String> {
    match id {
        None => {
            state.audio.stop();
            Ok(None)
        }
        Some(id) => {
            let track = state
                .find_track(&id)
                .ok_or("Piste introuvable dans la bibliothèque.")?;
            start_playback(state, &track.path)?;
            // Nouveau morceau lancé : l'ancienne position de reprise ne vaut plus.
            *state.resume_at.locked() = 0.0;
            Ok(Some(track))
        }
    }
}

// ---------------------------------------------------------------------
// Bibliothèque
// ---------------------------------------------------------------------

#[tauri::command]
pub async fn pick_library_folder(app: tauri::AppHandle) -> Option<String> {
    // Sur Android, le sélecteur de dossier renvoie des adresses « content:// » qu'on ne
    // peut pas parcourir comme des fichiers : on analyse directement le stockage
    // partagé du téléphone (Musique, Téléchargements…), avec la permission d'accès
    // aux fichiers audio demandée au lancement.
    #[cfg(target_os = "android")]
    {
        let _ = app;
        Some(ANDROID_STORAGE.to_string())
    }
    #[cfg(not(target_os = "android"))]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        app.dialog().file().pick_folder(move |folder| {
            let _ = tx.send(folder);
        });
        rx.recv().ok().flatten().map(|p| p.to_string())
    }
}

/// Racine du stockage partagé sur Android.
#[cfg(target_os = "android")]
const ANDROID_STORAGE: &str = "/storage/emulated/0";

#[derive(Clone, Serialize)]
struct ScanProgress {
    done: usize,
    total: usize,
}

/// Scanne `root` (hors du fil de l'interface), met à jour la bibliothèque et son cache,
/// et diffuse l'avancement (`scan-progress`) puis le résultat (`library-updated`).
pub fn run_scan(app: &AppHandle, root: &str) -> Result<Vec<Track>, String> {
    let state = app.state::<AppState>();
    if state.scanning.swap(true, Ordering::SeqCst) {
        return Err("Un scan de la bibliothèque est déjà en cours.".to_string());
    }
    // Quoi qu'il arrive (même une panique), le scan est noté fini : sinon l'appli refusait
    // tout nouveau scan jusqu'à sa fermeture.
    struct ScanDone<'a>(&'a std::sync::atomic::AtomicBool);
    impl Drop for ScanDone<'_> {
        fn drop(&mut self) {
            self.0.store(false, Ordering::SeqCst);
        }
    }
    let done_guard = ScanDone(&state.scanning);
    let _ = app.emit("scan-progress", ScanProgress { done: 0, total: 0 });
    // Même dossier : les morceaux déjà connus et inchangés ne sont pas relus.
    let previous = if state.library_root.locked().as_deref() == Some(root) {
        state.library.locked().clone()
    } else {
        Vec::new()
    };
    // Morceaux reçus par partage : hors du dossier de musique, mais dans la bibliothèque.
    let extras = [crate::sharing::received_dir(&state), crate::sharing::imports_dir(&state.data_dir)];
    let covers = state.covers_dir();
    let mut tracks = library::scan_library_with_extras(Path::new(root), &extras, &previous, |done, total| {
        let _ = app.emit("scan-progress", ScanProgress { done, total });
    });
    // Pochettes gardées par l'appli (fichier qu'elle ne pouvait pas modifier) : toujours là.
    for track in tracks.iter_mut().filter(|t| !t.has_cover) {
        track.has_cover = library::has_kept_cover(&covers, &track.id);
    }
    // Conserver les imports effectues pendant le scan.
    {
        let same_root = state.library_root.locked().as_deref() == Some(root);
        let mut library = state.library.locked();
        if same_root {
            preserve_new_imports(&previous, &library, &mut tracks);
        }
        *library = tracks.clone();
    }
    *state.library_root.locked() = Some(root.to_string());
    // Publier la bibliotheque courante, y compris les imports recents.
    let current = state.library.locked();
    let _ = library::save_cache(&state.library_cache_path(), root, &current);
    let _ = app.emit("library-updated", &*current);
    let result = current.clone();
    drop(current);
    drop(done_guard);
    Ok(result)
}

#[tauri::command(async)]
pub fn scan_library(app: AppHandle, root: String) -> Result<Vec<Track>, String> {
    run_scan(&app, &root)
}

#[derive(Clone, Serialize)]
struct CoverBackfillProgress {
    done: u64,
    total: u64,
    found: u64,
    complete: bool,
    item: Option<CoverBackfillItem>,
}

#[derive(Clone, Serialize)]
struct CoverBackfillItem {
    id: String,
    title: String,
    artist: String,
    album: String,
    status: &'static str,
    detail: Option<String>,
}

impl CoverBackfillItem {
    fn new(track: &Track, status: &'static str, detail: Option<String>) -> Self {
        Self {
            id: track.id.clone(),
            title: track.title.clone(),
            artist: track.artist.clone(),
            album: track.album.clone(),
            status,
            detail,
        }
    }
}

/// Texte d'une panique rattrapée.
fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    payload
        .downcast_ref::<&str>()
        .map(|s| s.to_string())
        .or_else(|| payload.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "sans détail".to_string())
}

/// « Rechercher une autre pochette » (menu d'un morceau) : la pochette en place est mise de
/// côté et une nouvelle est cherchée avec les règles d'aujourd'hui (même album, jamais une
/// compilation ; voir `artwork::album_art`), sans reprendre celle d'un morceau voisin. Rien de
/// trouvé : l'ancienne est remise et l'erreur dit pourquoi. Retour du 05/12 : quelques morceaux
/// avaient reçu une image qui n'était pas la leur. Renvoie le morceau relu.
#[tauri::command(async)]
pub fn refetch_cover(app: AppHandle, track_id: String) -> Result<Track, String> {
    let state = app.state::<AppState>();
    let track = state.library.locked().iter().find(|t| t.id == track_id).cloned().ok_or("Morceau introuvable dans la bibliothèque.")?;
    let covers = state.covers_dir();
    // Pochette gardée par l'appli (ou extraite du fichier) : de côté, pour la remettre si rien
    // n'est trouvé ; retirée sinon, elle masquerait la nouvelle.
    let kept: Vec<(PathBuf, Vec<u8>)> = ["jpg", "png", "webp"]
        .iter()
        .map(|ext| covers.join(format!("{}.{ext}", track.id)))
        .filter_map(|path| std::fs::read(&path).ok().map(|data| (path, data)))
        .collect();
    for (path, _) in &kept {
        let _ = std::fs::remove_file(path);
    }
    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| library::backfill_cover(&track, &covers)))
        .unwrap_or_else(|payload| Err(format!("erreur interne ({})", panic_message(payload.as_ref()))));
    if let Err(error) = outcome {
        for (path, data) in &kept {
            let _ = std::fs::write(path, data);
        }
        return Err(format!("Aucune autre pochette trouvée pour « {} » : {error}", track.title));
    }
    let mut fresh = library::read_track(Path::new(&track.path)).ok_or("Morceau illisible après la mise à jour de la pochette.")?;
    fresh.has_cover = fresh.has_cover || library::has_kept_cover(&covers, &fresh.id);
    let tracks = {
        let mut library = state.library.locked();
        if let Some(t) = library.iter_mut().find(|t| t.path == fresh.path) {
            *t = fresh.clone();
        }
        library.clone()
    };
    if let Some(root) = state.library_root.locked().clone() {
        let _ = library::save_cache(&state.library_cache_path(), &root, &tracks);
    }
    let _ = app.emit("library-updated", &tracks);
    Ok(fresh)
}

/// Recherche une pochette pour les morceaux qui n'en ont pas, parmi ceux que l'interface
/// désigne par leur identifiant (jamais toute la bibliothèque : les notes vocales et
/// enregistrements, entre autres, n'ont rien à y faire). Même recherche que la page Télécharger
/// (titre et artiste), vignette du résultat qui correspond le mieux (titre, artiste, durée —
/// voir `library::backfill_cover`) embarquée dans le fichier déjà présent dans la bibliothèque,
/// sans rien retélécharger. Avancement en événements « cover-backfill-progress » ; bibliothèque
/// relue et mise en cache à la fin pour les morceaux retouchés. Renvoie le nombre de pochettes
/// trouvées.
#[tauri::command(async)]
pub fn backfill_missing_covers(app: AppHandle, track_ids: Vec<String>) -> Result<u64, String> {
    let state = app.state::<AppState>();
    if state.backfilling_covers.swap(true, Ordering::SeqCst) {
        return Err("Une recherche de pochettes est déjà en cours.".to_string());
    }
    struct Done<'a>(&'a std::sync::atomic::AtomicBool);
    impl Drop for Done<'_> {
        fn drop(&mut self) {
            self.0.store(false, Ordering::SeqCst);
        }
    }
    let _guard = Done(&state.backfilling_covers);

    let requested: std::collections::HashSet<String> = track_ids.into_iter().collect();
    let missing: Vec<Track> = state
        .library
        .locked()
        .iter()
        .filter(|t| requested.contains(&t.id) && !t.has_cover && t.damage.is_none())
        .cloned()
        .collect();
    let total = missing.len() as u64;
    let covers = state.covers_dir();
    // D'autres morceaux du même album ont déjà leur pochette : reprise sans réseau, si au moins
    // deux d'entre eux ont la même (un seul fichier à l'image fausse ne la propage pas).
    let mut siblings: std::collections::HashMap<(String, String), Vec<(String, String)>> = std::collections::HashMap::new();
    for t in state.library.locked().iter().filter(|t| t.has_cover) {
        if let Some(key) = library::album_key(t) {
            siblings.entry(key).or_default().push((t.path.clone(), t.id.clone()));
        }
    }
    let mut album_art: std::collections::HashMap<(String, String), Option<Vec<u8>>> = std::collections::HashMap::new();
    let mut found = 0u64;
    let mut last_error: Option<String> = None;
    for (i, track) in missing.iter().enumerate() {
        let _ = app.emit(
            "cover-backfill-progress",
            CoverBackfillProgress {
                done: i as u64,
                total,
                found,
                complete: false,
                item: Some(CoverBackfillItem::new(track, "searching", None)),
            },
        );
        // Une panique (image ou étiquette inattendue) ne doit ni laisser l'écran sur « Recherche… »
        // sans réponse, ni arrêter les morceaux suivants : elle devient une erreur lisible.
        let sibling = library::album_key(track).and_then(|key| {
            album_art
                .entry(key.clone())
                .or_insert_with(|| {
                    let images = siblings.get(&key).map(Vec::as_slice).unwrap_or_default().iter().take(8).filter_map(|(path, id)| library::cover_file(Path::new(path), id, &covers)).filter_map(|file| std::fs::read(file).ok());
                    library::shared_album_cover(images)
                })
                .clone()
        });
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| match &sibling {
            Some(art) => library::store_cover(track, art, &covers).or_else(|_| library::backfill_cover(track, &covers)),
            None => library::backfill_cover(track, &covers),
        }))
            .unwrap_or_else(|payload| Err(format!("erreur interne ({})", panic_message(payload.as_ref()))));
        let item = match outcome {
            Ok(()) => {
                found += 1;
                CoverBackfillItem::new(track, "found", None)
            }
            Err(error) => {
                last_error = Some(error.clone());
                CoverBackfillItem::new(track, "not_found", Some(error))
            }
        };
        let _ = app.emit("cover-backfill-progress", CoverBackfillProgress {
            done: i as u64 + 1, total, found, complete: false, item: Some(item),
        });
    }

    if found > 0 {
        // Seuls les morceaux qu'on vient de retoucher : pas toute la bibliothèque, qui peut
        // contenir d'autres morceaux sans pochette jamais passés par ce lot.
        let paths_to_reread: Vec<String> = missing.iter().map(|t| t.path.clone()).collect();
        let refreshed: Vec<Track> = paths_to_reread
            .iter()
            .filter_map(|path| library::read_track(Path::new(path)))
            .map(|mut fresh| {
                // Pochette gardée par l'appli quand le fichier ne pouvait pas être modifié.
                fresh.has_cover = fresh.has_cover || library::has_kept_cover(&covers, &fresh.id);
                fresh
            })
            .collect();
        let tracks = {
            let mut library = state.library.locked();
            for fresh in refreshed {
                if let Some(track) = library.iter_mut().find(|t| t.path == fresh.path) {
                    *track = fresh;
                }
            }
            library.clone()
        };
        if let Some(root) = state.library_root.locked().clone() {
            let _ = library::save_cache(&state.library_cache_path(), &root, &tracks);
        }
        let _ = app.emit("library-updated", &tracks);
    }
    let _ = app.emit("cover-backfill-progress", CoverBackfillProgress {
        done: total, total, found, complete: true, item: None,
    });
    // Rien de trouvé : la raison (délai dépassé, écriture refusée, aucun résultat proche…) plutôt
    // qu'un simple « aucune pochette », pour savoir quoi faire.
    match last_error {
        Some(error) if found == 0 => Err(error),
        _ => Ok(found),
    }
}

/// Ouvre un fichier audio donné par le système (« Ouvrir avec Music Player ») : lu tout de
/// suite, et ajouté à la bibliothèque s'il n'y était pas encore. Les archives de partage
/// (`.mpshare`) passent par `import_share_bundle` à la place (voir `App.vue::openFile`,
/// qui distingue les deux selon l'extension avant d'appeler l'une ou l'autre).
#[tauri::command(async)]
pub fn open_audio_file(app: AppHandle, path: String) -> Result<Option<Track>, String> {
    let state = app.state::<AppState>();
    let track = match state
        .library
        .locked()
        .iter()
        .find(|t| t.path == path)
        .cloned()
    {
        Some(track) => track,
        None => {
            let track = library::read_track(Path::new(&path))
                .ok_or("Ce fichier n'est pas un fichier audio lisible.")?;
            let tracks = {
                let mut library = state.library.locked();
                library.push(track.clone());
                library.clone()
            };
            if let Some(root) = state.library_root.locked().clone() {
                let _ = library::save_cache(&state.library_cache_path(), &root, &tracks);
            }
            let _ = app.emit("library-updated", &tracks);
            track
        }
    };
    {
        let mut queue = state.queue.locked();
        queue.set_items(vec![track.id.clone()], Some(&track.id));
    }
    track_or_stop(&state, Some(track.id))
}

#[tauri::command]
pub fn get_library(state: State<AppState>) -> Vec<Track> {
    state.library.locked().clone()
}

/// Chemin d'un fichier image de pochette (extrait dans le cache), ou `None`.
#[tauri::command(async)]
pub fn get_cover(
    state: State<'_, AppState>,
    path: String,
    track_id: String,
) -> Result<Option<String>, String> {
    Ok(
        library::cover_file(Path::new(&path), &track_id, &state.covers_dir())
            .map(|p| p.to_string_lossy().to_string()),
    )
}

#[tauri::command(async)]
pub fn get_lyrics(
    state: State<'_, AppState>,
    track_id: String,
    allow_online: bool,
    refresh: Option<bool>,
) -> Result<Option<Lyrics>, String> {
    let track = state
        .find_track(&track_id)
        .ok_or("Piste introuvable dans la bibliothèque.")?;
    lyrics::lyrics_for(
        &track,
        &state.lyrics_dir(),
        allow_online,
        refresh.unwrap_or(false),
        || {
            // Doublons du morceau dans la bibliothèque (même chanson, autre fichier).
            let Some(key) = lyrics::song_key(&track) else {
                return Vec::new();
            };
            state
                .library
                .locked()
                .iter()
                .filter(|t| {
                    t.id != track.id && lyrics::song_key(t).as_deref() == Some(key.as_str())
                })
                .cloned()
                .collect()
        },
    )
}

/// Passe automatique d'amélioration : version synchronisée recherchée en arrière-plan quand
/// les paroles affichées n'ont pas de minutage (voir `lyrics::upgrade_to_synced`).
#[tauri::command(async)]
pub fn upgrade_lyrics(
    state: State<'_, AppState>,
    track_id: String,
    force: Option<bool>,
) -> Result<lyrics::Upgrade, String> {
    let track = state
        .find_track(&track_id)
        .ok_or("Piste introuvable dans la bibliothèque.")?;
    Ok(lyrics::upgrade_to_synced(
        &track,
        &state.lyrics_dir(),
        force.unwrap_or(false),
    ))
}

/// Une seule synchronisation automatique ou installation du modèle à la fois : c'est un calcul
/// lourd (tous les cœurs du processeur), inutile d'en lancer deux.
static ALIGN_BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

struct AlignGuard;
impl AlignGuard {
    fn take() -> Result<Self, String> {
        if ALIGN_BUSY.swap(true, Ordering::SeqCst) {
            return Err("Une synchronisation est déjà en cours.".into());
        }
        crate::align::reset_cancel();
        Ok(Self)
    }
}
impl Drop for AlignGuard {
    fn drop(&mut self) {
        ALIGN_BUSY.store(false, Ordering::SeqCst);
    }
}

/// Arrête la synchronisation en cours (le morceau affiché a changé).
#[tauri::command]
pub fn cancel_align() {
    if ALIGN_BUSY.load(Ordering::SeqCst) {
        crate::align::cancel();
    }
}

#[derive(Serialize)]
pub struct AlignModelStatus {
    pub installed: bool,
    /// Taille du téléchargement (octets).
    pub bytes: u64,
}

#[tauri::command]
pub fn alignment_model_status(state: State<'_, AppState>) -> AlignModelStatus {
    AlignModelStatus {
        installed: crate::align::installed(&state.data_dir),
        bytes: crate::align::MODEL_BYTES,
    }
}

#[derive(Clone, Serialize)]
struct Progress {
    done: u64,
    total: u64,
}

/// Télécharge le modèle de synchronisation (une fois), avec l'avancement en événements
/// « align-model-progress ».
#[tauri::command(async)]
pub fn install_alignment_model(app: AppHandle) -> Result<(), String> {
    let _busy = AlignGuard::take()?;
    let data_dir = app.state::<AppState>().data_dir.clone();
    let mut last = 0u64;
    crate::align::install(&data_dir, |done, total| {
        // Un événement par Mo environ : pas de quoi saturer l'interface.
        if done - last >= 1_000_000 || done == total {
            last = done;
            let _ = app.emit("align-model-progress", Progress { done, total });
        }
    })
}

#[tauri::command]
pub fn remove_alignment_model(state: State<'_, AppState>) {
    crate::align::remove(&state.data_dir);
}

#[derive(Clone, Serialize)]
struct AlignProgress {
    track_id: String,
    fraction: f32,
}

/// Synchronise automatiquement les paroles sans minutage du morceau (reconnaissance vocale
/// locale) ; renvoie les paroles synchronisées, ou `None` s'il n'y a rien à synchroniser.
/// Avancement en événements « align-progress ».
#[tauri::command(async)]
pub fn align_lyrics(app: AppHandle, track_id: String) -> Result<Option<Lyrics>, String> {
    let state = app.state::<AppState>();
    let track = state
        .find_track(&track_id)
        .ok_or("Piste introuvable dans la bibliothèque.")?;
    let Some(text) = lyrics::unsynced_text(&track, &state.lyrics_dir()) else {
        return Ok(None);
    };
    let _busy = AlignGuard::take()?;
    let plain = text.plain.clone().unwrap_or_default();
    let mut last = -1.0f32;
    let lines = crate::align::synchronize(
        &state.data_dir,
        Path::new(&track.path),
        track.duration_secs,
        &plain,
        |fraction| {
            if fraction - last >= 0.02 || fraction >= 1.0 {
                last = fraction;
                let _ = app.emit("align-progress", AlignProgress { track_id: track_id.clone(), fraction });
            }
        },
    )?;
    Ok(Some(lyrics::store_aligned(&track, &state.lyrics_dir(), text, lines)))
}

/// Texte proposé d'office dans la recherche manuelle de paroles.
#[tauri::command]
pub fn lyrics_query(state: State<'_, AppState>, track_id: String) -> Result<String, String> {
    let track = state
        .find_track(&track_id)
        .ok_or("Piste introuvable dans la bibliothèque.")?;
    Ok(lyrics::default_query(&track))
}

#[tauri::command(async)]
pub fn search_lyrics(
    state: State<'_, AppState>,
    track_id: String,
    query: String,
) -> Result<Vec<lyrics::LyricsCandidate>, String> {
    let duration = state
        .find_track(&track_id)
        .map(|t| t.duration_secs)
        .unwrap_or(0.0);
    lyrics::search_candidates(&query, duration)
}

#[tauri::command(async)]
pub fn choose_lyrics(
    state: State<'_, AppState>,
    track_id: String,
    lyrics_id: u64,
) -> Result<Lyrics, String> {
    let track = state
        .find_track(&track_id)
        .ok_or("Piste introuvable dans la bibliothèque.")?;
    lyrics::choose(&track, &state.lyrics_dir(), lyrics_id)
}

#[tauri::command]
pub fn dismiss_lyrics(state: State<'_, AppState>, track_id: String) -> Result<(), String> {
    let track = state
        .find_track(&track_id)
        .ok_or("Piste introuvable dans la bibliothèque.")?;
    lyrics::dismiss(&track, &state.lyrics_dir());
    Ok(())
}

// ---------------------------------------------------------------------
// Lecture / file d'attente
// ---------------------------------------------------------------------

#[tauri::command(async)]
pub fn play_queue(
    state: State<'_, AppState>,
    track_ids: Vec<String>,
    start_id: Option<String>,
) -> Result<Option<Track>, String> {
    {
        let mut queue = state.queue.locked();
        queue.set_items(track_ids, start_id.as_deref());
    }
    let current = state.queue.locked().current().cloned();
    track_or_stop(&state, current)
}

#[tauri::command(async)]
pub fn play_track_now(
    state: State<'_, AppState>,
    track_id: String,
) -> Result<Option<Track>, String> {
    let already_queued = {
        let mut queue = state.queue.locked();
        queue.jump_to(&track_id)
    };
    if !already_queued {
        let mut queue = state.queue.locked();
        queue.set_items(vec![track_id.clone()], Some(&track_id));
    }
    track_or_stop(&state, Some(track_id))
}

#[tauri::command(async)]
pub fn toggle_play_pause(state: State<'_, AppState>) -> Result<bool, String> {
    let status = state.audio.status();
    if status.current_path.is_none() {
        // Réouverture de l'appli : le dernier morceau est affiché mais pas encore chargé.
        // « Lecture » le charge et reprend là où l'écoute s'était arrêtée.
        let current = state.queue.locked().current().cloned();
        let track = current
            .and_then(|id| state.find_track(&id))
            .ok_or("Aucune piste chargée.")?;
        start_playback(&state, &track.path)?;
        let resume_at = std::mem::take(&mut *state.resume_at.locked());
        if resume_at > 1.0 && resume_at < track.duration_secs - 1.0 {
            state.audio.seek(Duration::from_secs_f64(resume_at));
        }
        return Ok(false);
    }
    if status.is_paused {
        state.audio.resume();
        Ok(false)
    } else {
        state.audio.pause();
        Ok(true)
    }
}

#[tauri::command(async)]
pub fn next_track(state: State<'_, AppState>) -> Result<Option<Track>, String> {
    let next_id = state.queue.locked().skip().cloned();
    track_or_stop(&state, next_id)
}

#[tauri::command(async)]
pub fn previous_track(state: State<'_, AppState>) -> Result<Option<Track>, String> {
    let prev_id = state.queue.locked().previous().cloned();
    track_or_stop(&state, prev_id)
}

/// Ferme le morceau en cours : plus de son ni de file d'attente.
#[tauri::command]
pub fn stop_playback(state: State<AppState>) -> Result<(), String> {
    state.queue.locked().set_items(Vec::new(), None);
    state.audio.stop();
    *state.resume_at.locked() = 0.0;
    persist_session(&state).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn seek(state: State<AppState>, position_secs: f64) -> Result<(), String> {
    if state.audio.status().current_path.is_none() {
        // Rien de chargé (réouverture) : la lecture démarrera à cette position.
        *state.resume_at.locked() = position_secs.max(0.0);
        return Ok(());
    }
    state
        .audio
        .seek(Duration::from_secs_f64(position_secs.max(0.0)));
    Ok(())
}

#[tauri::command]
pub fn set_volume(state: State<AppState>, volume: f32) -> Result<(), String> {
    let volume = volume.clamp(0.0, 1.0);
    *state.volume.locked() = volume;
    state.audio.set_volume(volume);
    Ok(())
}

#[tauri::command]
pub fn set_shuffle(state: State<AppState>, on: bool) -> Result<(), String> {
    state.queue.locked().set_shuffle(on);
    Ok(())
}

#[tauri::command]
pub fn set_repeat(state: State<AppState>, mode: RepeatMode) -> Result<(), String> {
    state.queue.locked().set_repeat(mode);
    Ok(())
}

/// Journal d'écoute complet (rétrospective du mois et de l'année, calculée par l'interface,
/// qui connaît l'heure locale). Y compris l'écoute en cours si elle compte déjà.
#[tauri::command(async)]
pub fn get_listens(state: State<'_, AppState>) -> Vec<crate::listening::Listen> {
    crate::listening::load_all(&state.data_dir)
}

/// Enregistre une image (carte de la rétrospective) dans « Images/Music Player » et renvoie
/// son chemin. Le nom est réduit à des caractères sûrs ; un nom déjà pris reçoit un numéro.
#[tauri::command(async)]
pub fn save_image(app: AppHandle, png: String, name: String) -> Result<String, String> {
    let bytes = crate::appearance::decode_base64(&png)?;
    if !bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        return Err("Image invalide.".into());
    }
    let dir = app
        .path()
        .picture_dir()
        .map_err(|_| "Dossier Images introuvable sur cet appareil.".to_string())?
        .join("Music Player");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stem: String = name
        .trim_end_matches(".png")
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == ' ' { c } else { '-' })
        .collect::<String>()
        .trim()
        .chars()
        .take(60)
        .collect();
    let stem = if stem.is_empty() { "retrospective".to_string() } else { stem };
    let mut path = dir.join(format!("{stem}.png"));
    let mut n = 2;
    while path.exists() {
        path = dir.join(format!("{stem} ({n}).png"));
        n += 1;
    }
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}

/// Icône de l'appli sur les raccourcis Windows (menu Démarrer, Bureau, barre des tâches).
/// `png` (base64) absent : icône d'origine. Renvoie le nombre de raccourcis mis à jour, ou
/// rien si c'était déjà fait.
#[tauri::command(async)]
pub fn sync_app_icon(state: State<'_, AppState>, png: Option<String>, force: Option<bool>) -> Result<Option<usize>, String> {
    let bytes = png.as_deref().map(crate::appearance::decode_base64).transpose()?;
    crate::shortcut_icon::sync(bytes.as_deref(), &state.app_icon_dir(), force.unwrap_or(false))
}

/// « Lire ensuite » : ces pistes passent juste après celle en cours. Si rien n'était prévu,
/// la lecture démarre sur la première (et la piste lancée est renvoyée).
#[tauri::command(async)]
pub fn queue_play_next(state: State<'_, AppState>, track_ids: Vec<String>) -> Result<Option<Track>, String> {
    let started = state.queue.locked().play_next(&track_ids);
    start_if_needed(&state, started)
}

/// « Ajouter à la file d'attente » : à la fin de ce qui est prévu.
#[tauri::command(async)]
pub fn queue_append(state: State<'_, AppState>, track_ids: Vec<String>) -> Result<Option<Track>, String> {
    let started = state.queue.locked().enqueue(&track_ids);
    start_if_needed(&state, started)
}

fn start_if_needed(state: &State<'_, AppState>, started: bool) -> Result<Option<Track>, String> {
    if !started {
        return Ok(None);
    }
    let current = state.queue.locked().current().cloned();
    track_or_stop(state, current)
}

#[tauri::command]
pub fn remove_from_queue(state: State<AppState>, index: usize) -> Result<(), String> {
    state.queue.locked().remove_at(index);
    Ok(())
}

#[tauri::command]
pub fn get_queue(state: State<AppState>) -> QueueView {
    let queue = state.queue.locked();
    QueueView {
        track_ids: queue.playback_order().to_vec(),
        position: queue.position(),
        shuffle: queue.shuffle_enabled(),
        repeat: queue.repeat(),
    }
}

#[tauri::command]
pub fn get_playback_status(state: State<AppState>) -> PlaybackStatus {
    let status = state.audio.status();
    let current_id = state.queue.locked().current().cloned();
    let current_track = current_id.and_then(|id| state.find_track(&id));
    PlaybackStatus {
        current_track,
        position_secs: status.position_now(),
        // Aucune piste chargée (démarrage, fin de file) = rien ne joue.
        is_paused: status.is_paused || status.current_path.is_none(),
        volume: *state.volume.locked(),
    }
}

/// À appeler périodiquement par le frontend (ex : toutes les secondes) :
/// détecte la fin de piste côté rodio et avance automatiquement à la
/// suivante selon la file/le mode de répétition. Retourne la nouvelle
/// piste si elle a changé, `None` si rien n'a changé ou si la file est
/// terminée.
#[tauri::command(async)]
pub fn poll_auto_advance(state: State<'_, AppState>) -> Result<Option<Track>, String> {
    auto_advance(&state).transpose().map(Option::flatten)
}

/// Évite qu'un morceau terminé soit enchaîné deux fois (fil de fond et interface).
static ADVANCE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Enchaîne le morceau suivant quand le précédent est terminé : `None` si rien n'a changé,
/// sinon la nouvelle piste (ou `None` en fin de file). Appelé par un fil Rust, car les
/// minuteurs JavaScript sont ralentis, voire suspendus, écran éteint sur Android.
pub fn auto_advance(state: &State<AppState>) -> Option<Result<Option<Track>, String>> {
    let _guard = ADVANCE.lock().unwrap_or_else(|e| e.into_inner());
    if !state.audio.status().finished {
        return None;
    }
    state.audio.clear_finished();
    let next_id = state.queue.locked().next().cloned();
    Some(track_or_stop(state, next_id))
}

// ---------------------------------------------------------------------
// Playlists
// ---------------------------------------------------------------------

#[tauri::command]
pub fn list_playlists(state: State<AppState>) -> Vec<Playlist> {
    state.playlists.locked().playlists.clone()
}

#[tauri::command]
pub fn create_playlist(state: State<AppState>, name: String, theme: Option<String>) -> String {
    let mut store = state.playlists.locked();
    let id = store.create(name, theme);
    let _ = store.save(&state.playlists_path());
    id
}

#[tauri::command]
pub fn delete_playlist(state: State<AppState>, id: String) -> Result<(), String> {
    let mut store = state.playlists.locked();
    store.delete(&id);
    store
        .save(&state.playlists_path())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn rename_playlist(state: State<AppState>, id: String, name: String) -> Result<(), String> {
    let mut store = state.playlists.locked();
    store
        .rename(&id, name)
        .map_err(|_| "Playlist introuvable.".to_string())?;
    store
        .save(&state.playlists_path())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_playlist_theme(state: State<AppState>, id: String, theme: String) -> Result<(), String> {
    let mut store = state.playlists.locked();
    store
        .set_theme(&id, theme)
        .map_err(|_| "Playlist introuvable.".to_string())?;
    store
        .save(&state.playlists_path())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_playlist_style(
    state: State<AppState>,
    id: String,
    style: Option<serde_json::Value>,
) -> Result<(), String> {
    let mut store = state.playlists.locked();
    store
        .set_style(&id, style)
        .map_err(|_| "Playlist introuvable.".to_string())?;
    store
        .save(&state.playlists_path())
        .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------
// Personnalisation
// ---------------------------------------------------------------------

#[tauri::command]
pub fn set_appearance(state: State<AppState>, value: serde_json::Value) -> Result<(), String> {
    crate::appearance::save(&state.data_dir, &value).map_err(|e| e.to_string())
}

/// Fichier importé (police, image). Ordinateur : octets envoyés tels quels, en-têtes `x-kind`
/// (« font » ou « image ») et `x-ext` (extension). Android : la vue web n'y transmet pas
/// d'octets bruts, le fichier arrive en JSON `{ kind, ext, data }` (data en base64).
/// Renvoie le nom donné au fichier.
#[tauri::command(async)]
pub fn import_asset(
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => {
            let header = |name: &str| {
                request
                    .headers()
                    .get(name)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_string()
            };
            crate::appearance::import(&state.data_dir, &header("x-kind"), &header("x-ext"), bytes)
        }
        tauri::ipc::InvokeBody::Json(value) => {
            let field = |name: &str| value.get(name).and_then(|v| v.as_str()).unwrap_or("");
            let bytes = crate::appearance::decode_base64(field("data"))?;
            crate::appearance::import(&state.data_dir, field("kind"), field("ext"), &bytes)
        }
    }
}

#[tauri::command]
pub fn delete_asset(state: State<AppState>, name: String) -> Result<(), String> {
    crate::appearance::remove(&state.data_dir, &name)
}

/// Forme d'onde d'un morceau de la bibliothèque (barre de progression « forme d'onde ») : le
/// chemin vient de la bibliothèque, jamais de l'interface.
#[tauri::command(async)]
pub fn track_waveform(state: State<'_, AppState>, track_id: String) -> Result<Vec<u8>, String> {
    let path = state
        .library
        .locked()
        .iter()
        .find(|t| t.id == track_id)
        .map(|t| PathBuf::from(&t.path))
        .ok_or("Morceau introuvable.")?;
    crate::waveform::waveform(&state.data_dir, &path)
}

/// Contenu d'un fichier importé, en base64 (paquet de thème : polices et image jointes).
#[tauri::command(async)]
pub fn read_asset(state: State<'_, AppState>, name: String) -> Result<String, String> {
    use base64::Engine;
    crate::appearance::read(&state.data_dir, &name).map(|bytes| base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[tauri::command]
pub fn add_to_playlist(
    state: State<AppState>,
    playlist_id: String,
    track_id: String,
) -> Result<(), String> {
    let mut store = state.playlists.locked();
    store
        .add_track(&playlist_id, track_id)
        .map_err(|_| "Playlist introuvable.".to_string())?;
    store
        .save(&state.playlists_path())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn add_tracks_to_playlist(
    state: State<AppState>,
    playlist_id: String,
    track_ids: Vec<String>,
) -> Result<usize, String> {
    let mut store = state.playlists.locked();
    let added = store
        .add_tracks(&playlist_id, track_ids)
        .map_err(|_| "Playlist introuvable.".to_string())?;
    store
        .save(&state.playlists_path())
        .map_err(|e| e.to_string())?;
    Ok(added)
}

#[tauri::command]
pub fn remove_from_playlist(
    state: State<AppState>,
    playlist_id: String,
    track_id: String,
) -> Result<(), String> {
    let mut store = state.playlists.locked();
    store
        .remove_track(&playlist_id, &track_id)
        .map_err(|_| "Playlist introuvable.".to_string())?;
    store
        .save(&state.playlists_path())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn move_track_in_playlist(
    state: State<AppState>,
    playlist_id: String,
    from: usize,
    to: usize,
) -> Result<(), String> {
    let mut store = state.playlists.locked();
    store
        .move_track(&playlist_id, from, to)
        .map_err(|_| "Playlist introuvable.".to_string())?;
    store
        .save(&state.playlists_path())
        .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------
// Favoris
// ---------------------------------------------------------------------

/// Inverse l'état « aimé » d'un morceau ; renvoie le nouvel état.
#[tauri::command]
pub fn toggle_favorite(state: State<AppState>, track_id: String) -> Result<bool, String> {
    let mut store = state.favorites.locked();
    let now = store.toggle(&track_id);
    store
        .save(&state.favorites_path())
        .map_err(|e| e.to_string())?;
    Ok(now)
}

/// Visualiseur : spectre du son joué à l'instant (32 bandes, 0 à 255 ; vide en pause).
#[tauri::command]
pub fn get_spectrum() -> Vec<u8> {
    crate::spectrum::bands()
}

/// Fichier audio reçu au lancement (« Ouvrir avec Music Player ») ; une seule fois.
#[tauri::command]
pub fn take_opened_file() -> Option<String> {
    crate::default_app::take_pending()
}

/// Windows : inscrit l'appli comme lecteur possible et ouvre « Applications par défaut ».
#[tauri::command]
pub fn make_default_player(state: State<'_, AppState>) -> Result<(), String> {
    crate::default_app::register_and_open_settings(&state.data_dir)
}

/// Retire les doublons choisis (corbeille sur ordinateur) ; playlists et titres aimés
/// suivent la copie gardée. Renvoie aussi les fichiers que l'appli n'a pas pu effacer.
#[tauri::command(async)]
pub fn remove_duplicates(
    app: AppHandle,
    state: State<AppState>,
    groups: Vec<crate::duplicates::Removal>,
) -> Result<crate::duplicates::Outcome, String> {
    let (outcome, tracks) = {
        let mut library = state.library.locked();
        let mut playlists = state.playlists.locked();
        let mut favorites = state.favorites.locked();
        let outcome = crate::duplicates::apply(
            &mut library,
            &mut playlists,
            &mut favorites,
            &groups,
            crate::duplicates::discard,
        );
        if outcome.removed > 0 {
            playlists.save(&state.playlists_path()).map_err(|e| e.to_string())?;
            favorites.save(&state.favorites_path()).map_err(|e| e.to_string())?;
        }
        (outcome, library.clone())
    };
    if outcome.removed > 0 {
        if let Some(root) = state.library_root.locked().clone() {
            let _ = library::save_cache(&state.library_cache_path(), &root, &tracks);
        }
        let _ = app.emit("library-updated", &tracks);
    }
    Ok(outcome)
}

/// Aime plusieurs morceaux d'un coup (import des titres likés) ; renvoie le nombre ajouté.
#[tauri::command]
pub fn add_favorites(state: State<AppState>, track_ids: Vec<String>) -> Result<usize, String> {
    let mut store = state.favorites.locked();
    let added = track_ids.into_iter().filter(|id| store.track_ids.insert(id.clone())).count();
    if added > 0 {
        store.save(&state.favorites_path()).map_err(|e| e.to_string())?;
    }
    Ok(added)
}

#[tauri::command]
pub fn list_favorites(state: State<AppState>) -> Vec<String> {
    state.favorites.locked().track_ids.iter().cloned().collect()
}

// ---------------------------------------------------------------------
// Partage (export / import d'archives .mpshare)
// ---------------------------------------------------------------------

/// Propose un emplacement (boîte de dialogue native, ordinateur seulement) puis écrit
/// l'archive ; `None` si la boîte de dialogue a été annulée. Android : voir
/// `sharing::EXTENSION` et le dossier `partages/`, exposés autrement (feuille de partage).
#[cfg(not(target_os = "android"))]
fn pick_save_path(app: &AppHandle, suggested_name: &str) -> Option<PathBuf> {
    pick_save_path_as(app, suggested_name, "Partage Music Player", sharing::EXTENSION)
}

/// Boîte « Enregistrer sous » pour un type de fichier donné (partage, sauvegarde).
#[cfg(not(target_os = "android"))]
fn pick_save_path_as(app: &AppHandle, suggested_name: &str, label: &str, ext: &str) -> Option<PathBuf> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_file_name(suggested_name)
        .add_filter(label, &[ext])
        .save_file(move |path| {
            let _ = tx.send(path);
        });
    rx.recv().ok().flatten().and_then(|p| p.into_path().ok())
}

#[cfg(target_os = "android")]
fn pick_save_path_as(app: &AppHandle, suggested_name: &str, _label: &str, _ext: &str) -> Option<PathBuf> {
    pick_save_path(app, suggested_name)
}

#[cfg(target_os = "android")]
fn pick_save_path(app: &AppHandle, suggested_name: &str) -> Option<PathBuf> {
    // Pas de boîte « Enregistrer sous » ici : l'archive est préparée dans le cache de l'appli,
    // le seul dossier que le FileProvider de la feuille de partage expose (ShareBridge.kt).
    Some(share_temp_dir(app)?.join(suggested_name))
}

/// Dossier des archives temporaires (partage Android, envoi à proximité ou par code), dans le
/// cache de l'appli. Les archives de plus d'un jour y sont effacées à chaque appel.
pub fn share_temp_dir(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_cache_dir().ok()?.join("partages");
    std::fs::create_dir_all(&dir).ok()?;
    if let Ok(entries) = std::fs::read_dir(&dir) {
        let day = Duration::from_secs(24 * 60 * 60);
        for entry in entries.flatten() {
            let old = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age > day);
            if old {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    Some(dir)
}

fn bundle_filename(name: &str) -> String {
    let safe: String = name
        .chars()
        .map(|c| if "\\/:*?\"<>|".contains(c) { '_' } else { c })
        .collect();
    format!("{}.{}", safe.trim().chars().take(80).collect::<String>(), sharing::EXTENSION)
}

/// Exporte un morceau dans une archive de partage ; renvoie le chemin créé, ou `None` si
/// l'utilisateur a annulé (ordinateur).
#[tauri::command(async)]
pub fn export_track(app: AppHandle, track_id: String) -> Result<Option<String>, String> {
    let state = app.state::<AppState>();
    let track = state.find_track(&track_id).ok_or("Morceau introuvable.")?;
    let Some(dest) = pick_save_path(&app, &bundle_filename(&track.title)) else {
        return Ok(None);
    };
    sharing::export_track(&state, &dest, &track_id)?;
    Ok(Some(dest.to_string_lossy().to_string()))
}

/// Exporte une playlist entière dans une archive de partage.
#[tauri::command(async)]
pub fn export_playlist(app: AppHandle, playlist_id: String) -> Result<Option<String>, String> {
    let state = app.state::<AppState>();
    let name = state
        .playlists
        .locked()
        .get(&playlist_id)
        .ok_or("Playlist introuvable.")?
        .name
        .clone();
    let Some(dest) = pick_save_path(&app, &bundle_filename(&name)) else {
        return Ok(None);
    };
    sharing::export_playlist(&state, &dest, &playlist_id)?;
    Ok(Some(dest.to_string_lossy().to_string()))
}

// ---------------------------------------------------------------------
// Colis : son joint à un message d'un proche. L'archive est préparée ici ; l'interface la
// chiffre et la dépose sur le relais par morceaux (1 Mo au plus), le destinataire la reprend
// de même puis l'importe. Seuls des fichiers du dossier des partages sont lus ou écrits.
// ---------------------------------------------------------------------

/// Morceau de colis lu ou écrit en une fois, au plus.
const PARCEL_PIECE_MAX: u32 = 1024 * 1024;

fn parcel_path(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let ok = !name.is_empty() && name.len() <= 80 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.') && !name.contains("..");
    if !ok {
        return Err("Nom de colis invalide.".into());
    }
    Ok(share_temp_dir(app).ok_or("Dossier temporaire indisponible.")?.join(name))
}

#[derive(Serialize)]
pub struct ParcelFile {
    pub name: String,
    pub size: u64,
}

/// Prépare l'archive d'un morceau à joindre à un message.
#[tauri::command(async)]
pub fn parcel_prepare(app: AppHandle, track_id: String) -> Result<ParcelFile, String> {
    let state = app.state::<AppState>();
    let name = format!("colis-{}.{}", uuid::Uuid::new_v4().simple(), sharing::EXTENSION);
    let path = parcel_path(&app, &name)?;
    sharing::export_track(&state, &path, &track_id)?;
    let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
    Ok(ParcelFile { name, size })
}

/// Lit un morceau d'un colis (base64).
#[tauri::command(async)]
pub fn parcel_read(app: AppHandle, name: String, offset: u64, len: u32) -> Result<String, String> {
    use base64::Engine as _;
    use std::io::{Read as _, Seek as _};
    let mut file = std::fs::File::open(parcel_path(&app, &name)?).map_err(|e| e.to_string())?;
    file.seek(std::io::SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut buf = Vec::with_capacity(len.min(PARCEL_PIECE_MAX) as usize);
    file.take(u64::from(len.min(PARCEL_PIECE_MAX))).read_to_end(&mut buf).map_err(|e| e.to_string())?;
    Ok(base64::engine::general_purpose::STANDARD.encode(buf))
}

/// Écrit un morceau reçu (base64) à la suite du colis (ou au début, `append` faux).
#[tauri::command(async)]
pub fn parcel_write(app: AppHandle, name: String, data: String, append: bool) -> Result<u64, String> {
    use base64::Engine as _;
    use std::io::Write as _;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.as_bytes()).map_err(|_| "Morceau de colis illisible.".to_string())?;
    if bytes.len() > PARCEL_PIECE_MAX as usize {
        return Err("Morceau de colis trop gros.".into());
    }
    let path = parcel_path(&app, &name)?;
    let mut file = std::fs::OpenOptions::new().create(true).write(true).append(append).truncate(!append).open(&path).map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| e.to_string())?;
    if std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0) > crate::transfer::MAX_SIZE {
        let _ = std::fs::remove_file(&path);
        return Err("Colis trop gros.".into());
    }
    Ok(bytes.len() as u64)
}

/// Importe un colis reçu (rangé dans Musique/Music Player/Reçus), puis l'efface.
#[tauri::command(async)]
pub fn parcel_import(app: AppHandle, name: String) -> Result<ImportResult, String> {
    let path = parcel_path(&app, &name)?;
    let state = app.state::<AppState>();
    let result = sharing::import_bundle(&state, &path);
    let _ = std::fs::remove_file(&path);
    let result = result?;
    let _ = app.emit("library-updated", &*state.library.locked());
    Ok(result)
}

/// Efface un colis du dossier des partages (envoyé, ou réception abandonnée).
#[tauri::command]
pub fn parcel_forget(app: AppHandle, name: String) {
    if let Ok(path) = parcel_path(&app, &name) {
        let _ = std::fs::remove_file(path);
    }
}

// ---------------------------------------------------------------------
// Sauvegarde (fichier .mpsave : playlists, titres aimés, écoute, réglages)
// ---------------------------------------------------------------------

pub const BACKUP_EXTENSION: &str = "mpsave";
const BACKUP_MAX: u64 = 30 * 1024 * 1024;

/// Écrit la sauvegarde préparée par l'interface (JSON) ; ordinateur : « Enregistrer sous »,
/// Android : dans le cache, partagée ensuite par la feuille de partage. `None` : annulé.
#[tauri::command(async)]
pub fn save_backup(app: AppHandle, json: String, name: String) -> Result<Option<String>, String> {
    serde_json::from_str::<serde_json::Value>(&json).map_err(|_| "Sauvegarde invalide.".to_string())?;
    let file = bundle_filename(&name).replace(&format!(".{}", sharing::EXTENSION), &format!(".{BACKUP_EXTENSION}"));
    let Some(dest) = pick_save_path_as(&app, &file, "Sauvegarde Music Player", BACKUP_EXTENSION) else {
        return Ok(None);
    };
    std::fs::write(&dest, json).map_err(|e| e.to_string())?;
    Ok(Some(dest.to_string_lossy().to_string()))
}

/// Paquet de thème complet (couleurs, polices importées, fond, motif, icônes), lot 0.12.0.
pub const THEME_PACK_EXTENSION: &str = "mptheme";
const THEME_PACK_MAX: usize = 60 * 1024 * 1024;

/// Le texte est-il un paquet de thème plausible (JSON, bon format, taille raisonnable) ? Le
/// contenu détaillé est vérifié par l'interface à l'import.
fn valid_theme_pack(json: &str) -> Result<(), String> {
    if json.len() > THEME_PACK_MAX {
        return Err("Thème trop volumineux (60 Mo au plus).".into());
    }
    let value: serde_json::Value = serde_json::from_str(json).map_err(|_| "Thème invalide.".to_string())?;
    if value.get("format").and_then(|f| f.as_str()) != Some("music-player-theme-pack") {
        return Err("Ce fichier n'est pas un thème Music Player.".into());
    }
    Ok(())
}

/// Écrit un paquet de thème préparé par l'interface ; ordinateur : « Enregistrer sous »,
/// Android : dans le cache, partagé ensuite par la feuille de partage. `None` : annulé.
#[tauri::command(async)]
pub fn save_theme_pack(app: AppHandle, json: String, name: String) -> Result<Option<String>, String> {
    valid_theme_pack(&json)?;
    let file = bundle_filename(&name).replace(&format!(".{}", sharing::EXTENSION), &format!(".{THEME_PACK_EXTENSION}"));
    let Some(dest) = pick_save_path_as(&app, &file, "Thème Music Player", THEME_PACK_EXTENSION) else {
        return Ok(None);
    };
    std::fs::write(&dest, json).map_err(|e| e.to_string())?;
    Ok(Some(dest.to_string_lossy().to_string()))
}

/// Contenu d'une sauvegarde ouverte avec l'appli (« Ouvrir avec Music Player »).
/// Image à partager (carte de paroles, récap) : posée dans le cache de l'appli, où la feuille de
/// partage d'Android va la chercher. Effacée avec les autres partages au bout d'un jour.
#[tauri::command(async)]
pub fn share_image(app: AppHandle, png: String, name: String) -> Result<String, String> {
    let bytes = crate::appearance::decode_base64(&png)?;
    if !bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        return Err("Image invalide.".into());
    }
    let dir = share_temp_dir(&app).ok_or("Dossier temporaire indisponible.")?;
    let stem: String = name.chars().map(|c| if c.is_alphanumeric() || c == '-' || c == ' ' { c } else { '-' }).take(80).collect();
    let path = dir.join(format!("{}.png", stem.trim()));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command(async)]
pub fn read_backup(path: String) -> Result<String, String> {
    let path = PathBuf::from(path);
    if crate::ffmpeg::extension_of(&path) != BACKUP_EXTENSION {
        return Err("Ce fichier n'est pas une sauvegarde Music Player.".into());
    }
    if std::fs::metadata(&path).map_err(|e| e.to_string())?.len() > BACKUP_MAX {
        return Err("Sauvegarde trop volumineuse.".into());
    }
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// Ajoute à l'historique d'écoute les écoutes d'une sauvegarde qui n'y sont pas déjà ;
/// renvoie le nombre ajouté.
#[tauri::command(async)]
pub fn import_listens(state: State<'_, AppState>, listens: Vec<crate::listening::Listen>) -> Result<usize, String> {
    crate::listening::merge(&state.data_dir, listens)
}

/// Propose de choisir une archive de partage à importer (boîte de dialogue, ordinateur
/// seulement : sur Android, un chemin choisi ainsi serait une adresse `content://` que
/// `import_share_bundle` ne sait pas lire — on y importe plutôt par « Ouvrir avec »).
#[tauri::command(async)]
pub fn pick_share_file(app: AppHandle) -> Option<String> {
    #[cfg(target_os = "android")]
    {
        let _ = app;
        None
    }
    #[cfg(not(target_os = "android"))]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        app.dialog()
            .file()
            .add_filter("Partage Music Player", &[sharing::EXTENSION])
            .pick_file(move |file| {
                let _ = tx.send(file);
            });
        rx.recv()
            .ok()
            .flatten()
            .and_then(|p| p.into_path().ok())
            .map(|p| p.to_string_lossy().to_string())
    }
}

// ---------------------------------------------------------------------
// Partage à proximité (même réseau) et à distance (par code)
// ---------------------------------------------------------------------

/// Rend l'appareil visible des voisins sous ce nom (relancé si le nom change).
#[tauri::command(async)]
pub fn nearby_start(app: AppHandle, name: String, code: Option<String>) -> Result<(), String> {
    let code = code.filter(|c| c.len() == 9 && c.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-'));
    crate::nearby::start(&app, &name, code.as_deref())
}

#[tauri::command(async)]
pub fn nearby_stop() {
    crate::nearby::stop();
}

/// Identifiant de cet appareil (le même que celui annoncé aux voisins du Wi-Fi).
#[tauri::command]
pub fn device_identity(state: State<AppState>) -> String {
    crate::nearby::device_id(&state.data_dir)
}

/// Appareils avec Music Player ouvert sur le même réseau.
#[tauri::command(async)]
pub fn nearby_scan(app: AppHandle) -> Result<Vec<crate::nearby::Peer>, String> {
    crate::nearby::scan(&app, Duration::from_millis(2500))
}

/// Réponse à un envoi reçu d'un voisin (événement « nearby-offer »).
#[tauri::command]
pub fn nearby_answer(id: String, accept: bool) {
    crate::nearby::answer(&id, accept);
}

fn report(app: &AppHandle, id: &str) -> impl FnMut(&'static str, u64, u64) + Send + 'static {
    let app = app.clone();
    let id = id.to_string();
    move |stage, done, total| {
        crate::transfer::emit(&app, crate::transfer::Progress::new(&id, stage, done, total))
    }
}

/// Avancement d'une partie d'un envoi par cycles : « Partie 2 sur 5 » accompagne chaque étape.
fn report_part(app: &AppHandle, id: &str, part: usize, parts: usize, tracks: (usize, usize)) -> impl FnMut(&'static str, u64, u64) + Send + 'static {
    let app = app.clone();
    let id = id.to_string();
    move |stage, done, total| {
        let mut p = crate::transfer::Progress::new(&id, stage, done, total);
        if stage != "reprise" {
            p.message = Some(format!("Partie {} sur {parts}", part + 1));
        }
        // Avancement de tout l'envoi (#11) : « morceaux 80 sur 1 160 », partie en cours.
        p.part = u32::try_from(part + 1).ok();
        p.parts = u32::try_from(parts).ok();
        p.tracks_done = Some(tracks.0 as u64);
        p.tracks_total = (tracks.1 > 0).then_some(tracks.1 as u64);
        crate::transfer::emit(&app, p)
    }
}

/// Coupure pendant un envoi par cycles : temps laissé aux deux appareils pour se retrouver
/// avant d'abandonner (écran éteint, appli en arrière-plan, changement de réseau). Avant, 10
/// essais (environ 7 minutes), puis tout l'envoi s'arrêtait.
const RESUME_WINDOW: Duration = Duration::from_secs(30 * 60);

/// Message de reprise montré pendant l'attente, des deux côtés.
fn resume_report(app: &AppHandle, id: &str, part: usize, parts: usize, tracks: (usize, usize), waiting_for: &str) {
    let mut p = crate::transfer::Progress::new(id, "reprise", 0, 0);
    p.message = Some(format!("Partie {} sur {parts} : connexion coupée, en attente {waiting_for} (30 minutes au plus)…", part + 1));
    p.part = u32::try_from(part + 1).ok();
    p.parts = u32::try_from(parts).ok();
    p.tracks_done = Some(tracks.0 as u64);
    p.tracks_total = (tracks.1 > 0).then_some(tracks.1 as u64);
    crate::transfer::emit(app, p);
}

fn finish_report(app: &AppHandle, id: &str, result: &Result<(), String>) {
    let mut p = crate::transfer::Progress::new(id, "fini", 0, 0);
    if let Err(e) = result {
        p.stage = if e.contains("refusé") { "refuse" } else { "erreur" };
        p.message = Some(e.clone());
    }
    crate::transfer::emit(app, p);
    crate::transfer::forget(id);
}

/// Envoie un morceau ou une playlist à un appareil voisin ; avancement en « share-progress ».
#[tauri::command(async)]
pub fn nearby_send(
    app: AppHandle,
    peer: crate::nearby::Peer,
    item: crate::transfer::Item,
    from: String,
    transfer_id: String,
) -> Result<(), String> {
    // Le partage à proximité n'est pas chiffré : jamais le lien entre appareils par ce chemin.
    if matches!(item, crate::transfer::Item::Backup(_)) {
        return Err("Ce contenu ne passe que par un code de partage.".into());
    }
    let cancel = crate::transfer::cancel_flag(&transfer_id);
    let result = crate::transfer::prepare(&app, &item, &from).and_then(|(path, offer)| {
        let sent = crate::nearby::send_to(&peer.addresses, &path, &offer, &cancel, report(&app, &transfer_id));
        let _ = std::fs::remove_file(&path);
        sent
    });
    finish_report(&app, &transfer_id, &result);
    result
}

fn relay_or_default(relay: Option<String>) -> Result<String, String> {
    relay
        .map(|r| r.trim().to_string())
        .filter(|r| !r.is_empty())
        .or_else(|| crate::remote::default_relay().map(str::to_string))
        .ok_or_else(|| "Aucun relais de partage n'est réglé (Réglages → Partage).".to_string())
}

/// Adresse du relais choisie à la construction de l'application, s'il y en a une.
#[tauri::command]
pub fn default_relay() -> Option<String> {
    crate::remote::default_relay().map(str::to_string)
}

#[derive(Serialize)]
pub struct RemoteStart {
    pub code: String,
}

/// Prépare l'archive et réserve une salle sur le relais ; renvoie le code à donner au
/// destinataire. L'envoi continue en arrière-plan (« share-progress ») jusqu'à ce qu'il le
/// saisisse (15 minutes au plus).
#[tauri::command(async)]
pub fn remote_send_start(
    app: AppHandle,
    item: crate::transfer::Item,
    from: String,
    relay: Option<String>,
    transfer_id: String,
) -> Result<RemoteStart, String> {
    let relay = relay_or_default(relay)?;
    // Grosse playlist : envoi par cycles (parties de 150 Mo / 40 morceaux au plus, une à une),
    // chaque partie importée dès son arrivée chez le destinataire.
    // Toute playlist passe par là (même en une partie) : l'envoi est gardé sur le disque et peut
    // être repris avec le même code si l'appli est fermée en route.
    if let crate::transfer::Item::Playlist(id) = &item {
        let (name, theme, parts) = sharing::playlist_parts(&app.state::<AppState>(), id)?;
        let tracks: Vec<Track> = parts.into_iter().flatten().collect();
        let job = PartsJob { name, theme, who: None, code: None, start: 0, saved_id: None };
        return send_by_parts(app, relay, &from, transfer_id, tracks, job);
    }
    let (path, offer) = crate::transfer::prepare(&app, &item, &from)?;
    let pending = match crate::remote::open_send(&relay) {
        Ok(p) => p,
        Err(e) => {
            let _ = std::fs::remove_file(&path);
            return Err(e);
        }
    };
    let code = pending.code.text();
    let cancel = crate::transfer::cancel_flag(&transfer_id);
    std::thread::spawn(move || {
        let result = pending.finish(&relay, &path, &offer, &cancel, report(&app, &transfer_id));
        let _ = std::fs::remove_file(&path);
        finish_report(&app, &transfer_id, &result);
    });
    Ok(RemoteStart { code })
}

/// Ce qu'il faut savoir d'un envoi par parties, en plus des morceaux.
struct PartsJob {
    name: String,
    theme: Option<String>,
    /// À qui (discussion), pour la reprise.
    who: Option<String>,
    /// Code imposé (choisi par le destinataire, ou envoi repris) ; sinon une salle neuve.
    code: Option<crate::remote::Code>,
    /// Première partie à envoyer (reprise).
    start: usize,
    /// Identifiant de l'envoi gardé sur le disque (reprise) ; sinon un nouveau.
    saved_id: Option<String>,
}

/// Envoi par cycles (parties de 150 Mo / 40 morceaux au plus), avec le même code du début à la
/// fin. Plus rapide qu'avant : la partie suivante est préparée pendant que la précédente part
/// (avant, chaque partie attendait sa préparation puis 3 s). Gardé sur le disque après chaque
/// partie (`sending`) : appli fermée en route, l'envoi se reprend avec le même code, à la
/// partie où il s'était arrêté.
fn send_by_parts(app: AppHandle, relay: String, from: &str, transfer_id: String, tracks: Vec<Track>, job: PartsJob) -> Result<RemoteStart, String> {
    if tracks.is_empty() {
        return Err("Aucun de ces morceaux n'est encore dans la bibliothèque.".into());
    }
    let dir = share_temp_dir(&app).ok_or("Dossier temporaire indisponible.")?;
    let data_dir = app.state::<AppState>().data_dir.clone();
    let track_ids: Vec<String> = tracks.iter().map(|t| t.id.clone()).collect();
    let parts = sharing::split_parts(tracks, sharing::file_size);
    let count = parts.len();
    let start = job.start.min(count.saturating_sub(1));
    // Salle neuve (code à donner), ou salle d'un code déjà connu, rejointe à chaque partie.
    let (mut first, code) = match job.code {
        Some(code) => (None, code),
        None => {
            let pending = crate::remote::open_send(&relay)?;
            let code = pending.code.clone();
            (Some(pending), code)
        }
    };
    let text = code.text();
    let saved_id = job.saved_id.unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
    let mut saved = crate::sending::SavedSend {
        id: saved_id.clone(),
        code: text.clone(),
        name: job.name.clone(),
        theme: job.theme.clone(),
        track_ids,
        next: start,
        parts: count,
        who: job.who,
        at: crate::sending::now(),
    };
    crate::sending::save(&data_dir, &saved);
    crate::sending::mark_running(&saved_id, true);
    let cancel = crate::transfer::cancel_flag(&transfer_id);
    let from: String = if from.trim().is_empty() { "Music Player".into() } else { from.trim().chars().take(40).collect() };
    let group = uuid::Uuid::new_v4().simple().to_string();
    let tracks_total: usize = parts.iter().map(Vec::len).sum();
    let (name, theme) = (job.name, job.theme);
    std::thread::spawn(move || {
        // Préparation en avance d'une partie : pendant qu'une partie part, la suivante s'écrit.
        let (ready, prepared) = std::sync::mpsc::sync_channel::<(usize, PathBuf, Result<u64, String>)>(1);
        let prep_parts = parts.clone();
        let (prep_dir, prep_name, prep_theme, prep_group) = (dir.clone(), name.clone(), theme.clone(), group.clone());
        let prep_cancel = crate::transfer::cancel_flag(&transfer_id);
        std::thread::spawn(move || {
            for (i, part) in prep_parts.iter().enumerate().skip(start) {
                if prep_cancel.load(Ordering::SeqCst) {
                    return;
                }
                let path = prep_dir.join(format!("{prep_group}-{i}.{}", sharing::EXTENSION));
                let size = sharing::export_playlist_part(&path, &prep_name, prep_theme.clone(), part)
                    .and_then(|()| std::fs::metadata(&path).map(|m| m.len()).map_err(|e| e.to_string()));
                if ready.send((i, path.clone(), size)).is_err() {
                    let _ = std::fs::remove_file(&path);
                    return;
                }
            }
        });
        let result = (|| -> Result<(), String> {
            for (i, path, size) in prepared.iter() {
                let size = match size {
                    Ok(size) => size,
                    Err(e) => {
                        let _ = std::fs::remove_file(&path);
                        return Err(e);
                    }
                };
                if let Err(e) = crate::transfer::cancelled(&cancel) {
                    let _ = std::fs::remove_file(&path);
                    return Err(e);
                }
                let offer = crate::transfer::Offer {
                    id: format!("{group}-{i}"),
                    from: from.clone(),
                    kind: "playlist".into(),
                    name: name.clone(),
                    tracks: tracks_total,
                    size,
                    acks: true,
                    part: i,
                    parts: count,
                };
                let done_tracks: usize = parts[..i].iter().map(Vec::len).sum();
                // Coupure : la même partie est proposée de nouveau (même code) tant que le
                // destinataire peut revenir ; il reprend là où il s'est arrêté (#11).
                let mut cut_since: Option<std::time::Instant> = None;
                let sent = loop {
                    let link = match first.take() {
                        Some(p) => Ok(p),
                        None => crate::remote::rejoin_send(&relay, &code, &cancel),
                    };
                    let sent = link.and_then(|p| p.finish(&relay, &path, &offer, &cancel, report_part(&app, &transfer_id, i, count, (done_tracks, tracks_total))));
                    match sent {
                        Ok(()) => break Ok(()),
                        // Première partie de cet envoi : le destinataire n'a encore rien reçu ici
                        // (attente et nouveaux essais habituels de l'envoi).
                        Err(e) if i == start || crate::transfer::cancelled(&cancel).is_err() || e.contains("refus") => break Err(e),
                        Err(e) => {
                            let since = *cut_since.get_or_insert_with(std::time::Instant::now);
                            if since.elapsed() >= RESUME_WINDOW {
                                break Err(e);
                            }
                            resume_report(&app, &transfer_id, i, count, (done_tracks, tracks_total), "du destinataire");
                            crate::transfer::pause(Duration::from_secs(5), &cancel)?;
                        }
                    }
                };
                let _ = std::fs::remove_file(&path);
                sent.map_err(|e| if i > 0 { format!("Partie {} sur {count} non envoyée : {e}", i + 1) } else { e })?;
                saved.next = i + 1;
                saved.at = crate::sending::now();
                crate::sending::save(&data_dir, &saved);
                if i + 1 < count {
                    // Le temps que le destinataire importe la partie et revienne dans la salle.
                    crate::transfer::pause(Duration::from_secs(1), &cancel)?;
                }
            }
            Ok(())
        })();
        // Fini, annulé ou refusé : rien à reprendre. Sinon (coupure, appli fermée), l'envoi
        // reste proposé à la reprise avec le même code.
        let over = result.is_ok() || crate::transfer::cancelled(&cancel).is_err() || result.as_ref().is_err_and(|e| e.contains("refus"));
        if over {
            crate::sending::forget(&data_dir, &saved.id);
        }
        crate::sending::mark_running(&saved.id, false);
        finish_report(&app, &transfer_id, &result);
    });
    Ok(RemoteStart { code: text })
}

/// Envoie ces morceaux (une partie des sons d'une playlist) avec le code choisi par le
/// destinataire : il les a demandés depuis une discussion (sons qu'il n'a pas déjà), et attend
/// dans la salle de ce code. Mêmes parties, même reprise qu'un envoi par code.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TracksRequest {
    pub track_ids: Vec<String>,
    /// Nom de la playlist d'où viennent les sons.
    pub name: String,
    pub code: String,
    /// À qui (nom du proche), pour l'activité et la reprise.
    pub who: Option<String>,
}

#[tauri::command(async)]
pub fn remote_send_tracks(app: AppHandle, request: TracksRequest, from: String, relay: Option<String>, transfer_id: String) -> Result<RemoteStart, String> {
    let relay = relay_or_default(relay)?;
    let TracksRequest { track_ids, name, code, who } = request;
    let code = crate::remote::parse_code(&code)?;
    let tracks: Vec<Track> = {
        let state = app.state::<AppState>();
        let library = state.library.locked();
        let by_id: std::collections::HashMap<&str, &Track> = library.iter().map(|t| (t.id.as_str(), t)).collect();
        track_ids.iter().filter_map(|id| by_id.get(id.as_str()).map(|t| (*t).clone())).collect()
    };
    let job = PartsJob { name, theme: None, who, code: Some(code), start: 0, saved_id: None };
    send_by_parts(app, relay, &from, transfer_id, tracks, job)
}

/// Code neuf (le destinataire le choisit et le donne à l'expéditeur dans la discussion).
#[tauri::command]
pub fn new_share_code() -> String {
    crate::remote::new_code().text()
}

/// Envois par code interrompus (appli fermée en route), à reprendre avec le même code.
#[tauri::command]
pub fn pending_remote_sends(app: AppHandle) -> Vec<crate::sending::SavedSendInfo> {
    crate::sending::pending(&app.state::<AppState>().data_dir)
}

/// Reprend un envoi interrompu, avec le même code, à la partie où il s'était arrêté. Si des
/// morceaux ont quitté la bibliothèque entre-temps, le découpage change : on repart du début
/// (le destinataire ne garde pas deux fois un morceau déjà reçu).
#[tauri::command(async)]
pub fn resume_remote_send(app: AppHandle, id: String, from: String, relay: Option<String>, transfer_id: String) -> Result<RemoteStart, String> {
    let relay = relay_or_default(relay)?;
    let data_dir = app.state::<AppState>().data_dir.clone();
    let saved = crate::sending::load(&data_dir, &id).ok_or("Cet envoi n'est plus disponible.")?;
    let code = crate::remote::parse_code(&saved.code)?;
    let tracks: Vec<Track> = {
        let state = app.state::<AppState>();
        let library = state.library.locked();
        let by_id: std::collections::HashMap<&str, &Track> = library.iter().map(|t| (t.id.as_str(), t)).collect();
        saved.track_ids.iter().filter_map(|id| by_id.get(id.as_str()).map(|t| (*t).clone())).collect()
    };
    let start = if tracks.len() == saved.track_ids.len() { saved.next } else { 0 };
    let job = PartsJob { name: saved.name, theme: saved.theme, who: saved.who, code: Some(code), start, saved_id: Some(saved.id) };
    send_by_parts(app, relay, &from, transfer_id, tracks, job)
}

/// Abandonne un envoi interrompu (il ne sera plus proposé).
#[tauri::command]
pub fn forget_remote_send(app: AppHandle, id: String) {
    crate::sending::forget(&app.state::<AppState>().data_dir, &id);
}

/// Reçoit ce qui est envoyé avec ce code, puis l'importe dans la bibliothèque.
#[tauri::command(async)]
pub fn remote_receive(
    app: AppHandle,
    code: String,
    relay: Option<String>,
    transfer_id: String,
    patient: Option<bool>,
) -> Result<ImportResult, String> {
    let relay = relay_or_default(relay)?;
    let code = crate::remote::parse_code(&code)?;
    let dir = share_temp_dir(&app).ok_or("Dossier temporaire indisponible.")?;
    let dest = dir.join(format!("{transfer_id}.{}", sharing::EXTENSION));
    let cancel = crate::transfer::cancel_flag(&transfer_id);
    let result = receive_all(&app, &relay, &code, &dest, &cancel, &transfer_id, patient.unwrap_or(false));
    let _ = std::fs::remove_file(&dest);
    finish_report(&app, &transfer_id, &result.as_ref().map(|_| ()).map_err(Clone::clone));
    result
}

/// Réception d'un envoi, en une fois ou par cycles : chaque partie est importée dès son
/// arrivée dans la même playlist. Coupure : la partie est reprise automatiquement pendant 30
/// minutes ; au-delà, saisir de nouveau le même code reprend à la partie manquante (tant que
/// l'expéditeur la propose encore), sans recommencer ce qui est arrivé.
fn receive_all(
    app: &AppHandle,
    relay: &str,
    code: &crate::remote::Code,
    dest: &Path,
    cancel: &std::sync::atomic::AtomicBool,
    transfer_id: &str,
    patient: bool,
) -> Result<ImportResult, String> {
    let resume_file = share_temp_dir(app).map(|d| d.join(RESUME_FILE));
    let resumed = resume_file.as_deref().and_then(|f| PartsResume::load(f, code));
    let (mut total, parts, start, tracks_total) = match resumed {
        Some(r) => (r.total, r.parts, r.next, r.tracks_total),
        None => {
            // Sons demandés depuis une discussion : l'expéditeur doit d'abord voir la demande
            // (son appli ouverte) ; on l'attend 10 minutes au lieu de 2.
            let first = if patient {
                crate::remote::receive_part(relay, code, dest, cancel, true, report(app, transfer_id))?
            } else {
                crate::remote::receive(relay, code, dest, cancel, report(app, transfer_id))?
            };
            let parts = first.parts;
            let total = crate::transfer::import_received_into(app, dest, None, parts <= 1)?;
            if parts <= 1 {
                return Ok(total);
            }
            (total, parts, 1, first.tracks)
        }
    };
    let into = total.playlist_id.clone();
    let mut missing = None;
    for k in start..parts {
        let tracks = (total.track_ids.len(), tracks_total);
        let mut cut_since: Option<std::time::Instant> = None;
        let received = loop {
            let got = crate::remote::receive_part(relay, code, dest, cancel, true, report_part(app, transfer_id, k, parts, tracks)).and_then(|offer| {
                if offer.kind != "playlist" || offer.parts != parts || offer.part != k {
                    return Err(UNEXPECTED.into());
                }
                Ok(())
            });
            match got {
                Ok(()) => break Ok(()),
                Err(e) if e == UNEXPECTED || crate::transfer::cancelled(cancel).is_err() => break Err(e),
                Err(e) => {
                    let since = *cut_since.get_or_insert_with(std::time::Instant::now);
                    if since.elapsed() >= RESUME_WINDOW {
                        break Err(e);
                    }
                    resume_report(app, transfer_id, k, parts, tracks, "de l'expéditeur");
                    crate::transfer::pause(Duration::from_secs(5), cancel)?;
                }
            }
        };
        let imported = received.and_then(|()| crate::transfer::import_received_part(app, dest, into.as_deref(), false, &total.track_ids));
        match imported {
            Ok(part) => {
                total.added_tracks += part.added_tracks;
                total.skipped_tracks += part.skipped_tracks;
                total.merged_tracks += part.merged_tracks;
                total.duplicate_tracks += part.duplicate_tracks;
                total.track_ids.extend(part.track_ids);
                if let Some(f) = resume_file.as_deref() {
                    PartsResume::save(f, code, (parts, k + 1, tracks_total), &total);
                }
            }
            Err(e) => {
                missing = Some(format!(
                    "Partie {} sur {parts} non reçue ({e}). Les {} morceaux déjà reçus sont dans la playlist « {} ». Saisissez de nouveau le même code pour reprendre à la partie {}, tant que l'envoi est ouvert chez l'expéditeur.",
                    k + 1,
                    total.track_ids.len(),
                    total.name,
                    k + 1
                ));
                if let Some(f) = resume_file.as_deref() {
                    PartsResume::save(f, code, (parts, k, tracks_total), &total);
                }
                break;
            }
        }
    }
    if missing.is_none() {
        if let Some(f) = resume_file.as_deref() {
            let _ = std::fs::remove_file(f);
        }
    }
    // Annoncée une seule fois, complète ou non : la playlist apparaît avec ce qui est arrivé.
    let _ = app.emit("share-received", &total);
    match missing {
        Some(message) => Err(message),
        None => Ok(total),
    }
}

const UNEXPECTED: &str = "Envoi inattendu de l'expéditeur.";
/// Où en est une réception par cycles interrompue (dossier temporaire du partage).
const RESUME_FILE: &str = "reprise.json";
/// Une reprise n'a plus de sens au-delà de la durée maximale d'une salle du relais.
const RESUME_MAX_AGE: Duration = Duration::from_secs(12 * 60 * 60);

/// Réception par cycles interrompue : reprise à la partie `next` avec le même code. Le code
/// lui-même n'est pas enregistré, seulement son empreinte (pour reconnaître le même envoi).
#[derive(Serialize, serde::Deserialize)]
struct PartsResume {
    code: String,
    parts: usize,
    next: usize,
    /// Morceaux de tout l'envoi (annoncés par l'expéditeur), pour l'avancement.
    tracks: usize,
    at: u64,
    name: String,
    playlist_id: Option<String>,
    added: usize,
    skipped: usize,
    merged: usize,
    duplicates: usize,
    track_ids: Vec<String>,
}

impl PartsResume {
    fn fingerprint(code: &crate::remote::Code) -> String {
        use sha2::Digest;
        let digest = sha2::Sha256::digest(format!("music-player/reprise/{}", code.text()).as_bytes());
        digest.iter().map(|b| format!("{b:02x}")).collect()
    }

    fn now() -> u64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
    }

    fn save(file: &Path, code: &crate::remote::Code, (parts, next, tracks): (usize, usize, usize), total: &ImportResult) {
        let state = PartsResume {
            code: Self::fingerprint(code),
            parts,
            next,
            tracks,
            at: Self::now(),
            name: total.name.clone(),
            playlist_id: total.playlist_id.clone(),
            added: total.added_tracks,
            skipped: total.skipped_tracks,
            merged: total.merged_tracks,
            duplicates: total.duplicate_tracks,
            track_ids: total.track_ids.clone(),
        };
        if let Ok(text) = serde_json::to_string(&state) {
            let _ = std::fs::write(file, text);
        }
    }

    /// (totaux déjà reçus, nombre de parties, prochaine partie) pour ce code, s'il y a lieu.
    fn load(file: &Path, code: &crate::remote::Code) -> Option<ResumePoint> {
        let state: PartsResume = serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()?;
        let fresh = Self::now().saturating_sub(state.at) < RESUME_MAX_AGE.as_secs();
        (state.code == Self::fingerprint(code) && fresh && state.next > 0 && state.next < state.parts).then(|| ResumePoint {
            parts: state.parts,
            next: state.next,
            tracks_total: state.tracks,
            total: ImportResult {
                name: state.name,
                kind: "playlist".into(),
                added_tracks: state.added,
                skipped_tracks: state.skipped,
                playlist_id: state.playlist_id,
                track_ids: state.track_ids,
                merged_tracks: state.merged,
                duplicate_tracks: state.duplicates,
            },
        })
    }
}

struct ResumePoint {
    parts: usize,
    next: usize,
    tracks_total: usize,
    total: ImportResult,
}

/// Morceaux reçus déplacés au démarrage (ancien identifiant, nouveau), une seule fois.
#[tauri::command]
pub fn take_moved_tracks() -> Vec<(String, String)> {
    sharing::take_moved()
}

/// Annule un envoi ou une réception en cours.
#[tauri::command]
pub fn transfer_cancel(id: String) {
    crate::transfer::cancel(&id);
}

/// Importe une archive de partage reçue d'un autre appareil (choisie dans une boîte de
/// dialogue, ou ouverte depuis le système — voir `App.vue::openFile`).
#[tauri::command(async)]
pub fn import_share_bundle(app: AppHandle, path: String) -> Result<ImportResult, String> {
    let state = app.state::<AppState>();
    let result = sharing::import_bundle(&state, Path::new(&path))?;
    let _ = app.emit("library-updated", &*state.library.locked());
    Ok(result)
}

// ---------------------------------------------------------------------
// Égaliseur
// ---------------------------------------------------------------------

#[tauri::command]
pub fn set_eq_gains(state: State<AppState>, gains: Vec<f32>) -> Result<(), String> {
    let gains = crate::eq::gains_from_values(&gains).ok_or("Réglage de l'égaliseur invalide.")?;
    *state.eq_gains.locked() = gains;
    Ok(())
}

/// Sorties audio du système et celle choisie (`None` : celle du système).
#[derive(Debug, Serialize)]
pub struct OutputDevices {
    pub devices: Vec<String>,
    pub chosen: Option<String>,
}

#[tauri::command(async)]
pub fn list_output_devices() -> OutputDevices {
    OutputDevices { devices: crate::audio::output_devices(), chosen: crate::audio::output_choice() }
}

/// Change de sortie audio (le morceau reprend au même endroit) et la retient.
#[tauri::command]
pub fn set_output_device(state: State<AppState>, name: Option<String>) -> Result<(), String> {
    crate::audio::set_output_choice(name, true);
    persist_session(&state).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_eq_gains(state: State<AppState>) -> crate::eq::Gains {
    *state.eq_gains.locked()
}

// ---------------------------------------------------------------------
// Mode immersif (rotation 8D, acoustique de salle)
// ---------------------------------------------------------------------

/// Applique au son les réglages qui valent maintenant (playlist en cours ou globaux).
fn publish_immersive(state: &State<AppState>) -> crate::immersive::ImmersiveProfiles {
    let profiles = state.immersive.locked().clone();
    crate::immersive::publish(profiles.effective());
    profiles
}

#[tauri::command]
pub fn get_immersive(state: State<AppState>) -> crate::immersive::ImmersiveProfiles {
    state.immersive.locked().clone()
}

/// Réglages globaux (ceux de toutes les écoutes hors playlist qui a sa propre ambiance).
#[tauri::command]
pub fn set_immersive(state: State<AppState>, settings: crate::immersive::ImmersiveSettings) -> crate::immersive::ImmersiveProfiles {
    state.immersive.locked().global = settings.sanitized();
    publish_immersive(&state)
}

/// Ambiance propre à une playlist ; `None` : la playlist suit les réglages globaux.
#[tauri::command]
pub fn set_playlist_immersive(
    state: State<AppState>,
    playlist_id: String,
    settings: Option<crate::immersive::ImmersiveSettings>,
) -> Result<crate::immersive::ImmersiveProfiles, String> {
    if playlist_id.trim().is_empty() {
        return Err("Playlist inconnue.".to_string());
    }
    {
        let mut profiles = state.immersive.locked();
        match settings {
            Some(s) => {
                profiles.playlists.insert(playlist_id, s.sanitized());
            }
            None => {
                profiles.playlists.remove(&playlist_id);
            }
        }
    }
    let profiles = publish_immersive(&state);
    let _ = persist_session(&state);
    Ok(profiles)
}

/// Playlist d'où vient la lecture lancée (`None` : ailleurs que dans une playlist).
#[tauri::command]
pub fn set_immersive_context(state: State<AppState>, playlist_id: Option<String>) -> crate::immersive::ImmersiveProfiles {
    state.immersive.locked().context = playlist_id.filter(|id| !id.trim().is_empty());
    publish_immersive(&state)
}

/// « Comparer » maintenu : son sans effet, réglages gardés.
#[tauri::command]
pub fn set_immersive_bypass(on: bool) {
    crate::immersive::set_bypass(on);
}

/// Mode léger de l'appli : réverbération allégée.
#[tauri::command]
pub fn set_immersive_lite(on: bool) {
    crate::immersive::set_lite(on);
}

// ---------------------------------------------------------------------
// Session (persistance entre lancements)
// ---------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct InitialState {
    pub library_root: Option<String>,
    pub library: Vec<Track>,
    pub queue: QueueView,
    pub current_track: Option<Track>,
    pub position_secs: f64,
    pub volume: f32,
    pub eq_gains: crate::eq::Gains,
    pub playlists: Vec<Playlist>,
    /// Identifiants des morceaux aimés.
    pub favorites: Vec<String>,
    /// Un scan tourne en arrière-plan : la bibliothèque affichée vient du cache.
    pub scanning: bool,
    /// Réglages d'apparence enregistrés (`null` : apparence par défaut).
    pub appearance: serde_json::Value,
    /// Dossier des fichiers importés (polices, images), servis par le protocole « asset ».
    pub custom_dir: String,
}

#[tauri::command]
pub fn get_initial_state(state: State<AppState>) -> InitialState {
    let library = state.library.locked().clone();
    let queue = state.queue.locked();
    let current_id = queue.current().cloned();
    InitialState {
        library_root: state.library_root.locked().clone(),
        library,
        queue: QueueView {
            track_ids: queue.playback_order().to_vec(),
            position: queue.position(),
            shuffle: queue.shuffle_enabled(),
            repeat: queue.repeat(),
        },
        current_track: current_id.and_then(|id| state.find_track(&id)),
        // La lecture n'est pas relancée automatiquement au démarrage ; l'interface affiche
        // la position où elle reprendra.
        position_secs: *state.resume_at.locked(),
        volume: *state.volume.locked(),
        eq_gains: *state.eq_gains.locked(),
        playlists: state.playlists.locked().playlists.clone(),
        favorites: state.favorites.locked().track_ids.iter().cloned().collect(),
        scanning: state.scanning.load(Ordering::SeqCst),
        appearance: crate::appearance::load(&state.data_dir),
        custom_dir: crate::appearance::custom_dir(&state.data_dir)
            .to_string_lossy()
            .to_string(),
    }
}

#[tauri::command]
pub fn save_session(state: State<AppState>) -> Result<(), String> {
    persist_session(&state).map_err(|e| e.to_string())
}

pub fn persist_session(state: &State<AppState>) -> std::io::Result<()> {
    let queue = state.queue.locked();
    let status = state.audio.status();
    // Morceau pas encore relancé depuis l'ouverture : on garde la position de reprise
    // (sinon la sauvegarde automatique l'écrasait par 0).
    let position_secs = if status.current_path.is_some() {
        status.position_secs
    } else {
        *state.resume_at.locked()
    };

    let session = SessionState {
        library_root: state.library_root.locked().clone(),
        queue: queue.playback_order().to_vec(),
        current_track_id: queue.current().cloned(),
        position_secs,
        volume: *state.volume.locked(),
        shuffle: queue.shuffle_enabled(),
        repeat: queue.repeat(),
        eq_gains: *state.eq_gains.locked(),
        output_device: crate::audio::output_choice(),
        immersive: state.immersive.locked().clone(),
    };
    session.save(&state.session_path())
}

/// Reconstruit l'état applicatif au démarrage à partir de `session.json`, `playlists.json`
/// et du cache `library.json` (affichage instantané, sans attendre un scan complet).
/// Retourne le dossier de la bibliothèque, à rescanner ensuite en arrière-plan.
pub fn restore_state(state: &AppState, data_dir: &Path) -> Option<String> {
    let playlists =
        crate::playlists::PlaylistStore::load(&PathBuf::from(data_dir).join("playlists.json"));
    *state.playlists.locked() = playlists;

    let favorites =
        crate::favorites::FavoritesStore::load(&PathBuf::from(data_dir).join("favorites.json"));
    *state.favorites.locked() = favorites;

    let session = SessionState::load(&PathBuf::from(data_dir).join("session.json"));
    *state.volume.locked() = session.volume;
    *state.eq_gains.locked() = session.eq_gains;
    crate::immersive::publish(session.immersive.effective());
    *state.immersive.locked() = session.immersive.clone();
    crate::audio::set_output_choice(session.output_device.clone(), session.output_device.is_some());

    if let Some(root) = &session.library_root {
        let cached = library::load_cache(&state.library_cache_path(), root).unwrap_or_default();
        *state.library.locked() = cached;
        *state.library_root.locked() = Some(root.clone());
    }

    let mut queue = state.queue.locked();
    if !session.queue.is_empty() {
        queue.set_items(session.queue, session.current_track_id.as_deref());
        *state.resume_at.locked() = session.position_secs.max(0.0);
        // Remarque : si le shuffle était actif à la fermeture, l'ordre exact
        // n'est pas restauré tel quel (on retire un nouveau tirage aléatoire
        // plutôt que l'ordre sauvegardé) — simplification volontaire, sans
        // impact fonctionnel puisque le shuffle reste actif.
        queue.set_shuffle(session.shuffle);
        queue.set_repeat(session.repeat);
    }
    session.library_root
}

#[cfg(test)]
mod resume_tests {
    use super::{ImportResult, PartsResume};
    use crate::remote::Code;

    fn received(n: usize) -> ImportResult {
        ImportResult {
            name: "Grosse".into(),
            kind: "playlist".into(),
            added_tracks: n,
            skipped_tracks: 0,
            playlist_id: Some("pl".into()),
            track_ids: (0..n).map(|i| format!("t{i}")).collect(),
            merged_tracks: 1,
            duplicate_tracks: 2,
        }
    }

    #[test]
    fn a_cut_reception_resumes_at_the_missing_part_with_the_same_code() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("reprise.json");
        let code = Code { room: "123456".into(), words: "lune-sable".into() };
        // Coupure pendant la partie 3 sur 29 (parties 1 et 2 reçues : 80 morceaux).
        PartsResume::save(&file, &code, (29, 2, 1160), &received(80));
        let point = PartsResume::load(&file, &code).expect("reprise");
        assert_eq!((point.parts, point.next, point.tracks_total), (29, 2, 1160));
        assert_eq!(point.total.track_ids.len(), 80);
        assert_eq!(point.total.playlist_id.as_deref(), Some("pl"));
        assert_eq!((point.total.merged_tracks, point.total.duplicate_tracks), (1, 2));
        // Le code n'est pas enregistré en clair.
        let text = std::fs::read_to_string(&file).unwrap();
        assert!(!text.contains("lune-sable") && !text.contains("123456"));
        // Un autre code ne reprend rien.
        assert!(PartsResume::load(&file, &Code { room: "123456".into(), words: "autre-mot".into() }).is_none());
    }

    #[test]
    fn a_finished_or_stale_reception_is_not_resumed() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("reprise.json");
        let code = Code { room: "123456".into(), words: "lune-sable".into() };
        PartsResume::save(&file, &code, (3, 3, 100), &received(100));
        assert!(PartsResume::load(&file, &code).is_none(), "toutes les parties reçues");
        PartsResume::save(&file, &code, (3, 1, 100), &received(40));
        let text = std::fs::read_to_string(&file).unwrap();
        let stale = text.replacen("\"at\":", "\"at\":1,\"_\":", 1);
        std::fs::write(&file, stale).unwrap();
        assert!(PartsResume::load(&file, &code).is_none(), "trop ancienne");
    }
}

#[cfg(test)]
mod theme_pack_tests {
    use super::valid_theme_pack;

    #[test]
    fn only_a_theme_pack_is_saved() {
        assert!(valid_theme_pack(r#"{"format":"music-player-theme-pack","version":1}"#).is_ok());
        assert!(valid_theme_pack(r#"{"format":"autre"}"#).is_err());
        assert!(valid_theme_pack("pas du json").is_err());
    }
}
