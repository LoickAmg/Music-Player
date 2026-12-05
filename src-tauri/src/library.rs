//! Bibliothèque musicale locale : scan parallèle d'un dossier, métadonnées via `lofty`
//! (lecture tolérante), cache sur disque pour un démarrage instantané, et pochettes
//! (embarquées ou `cover.jpg` du dossier) extraites en fichiers servis à l'interface.

use lofty::config::{ParseOptions, ParsingMode};
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::UNIX_EPOCH;
use uuid::Uuid;
use walkdir::WalkDir;

use crate::ffmpeg;

pub const UNKNOWN_ARTIST: &str = "Artiste inconnu";
pub const UNKNOWN_ALBUM: &str = "Album inconnu";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Track {
    /// Identifiant stable dérivé du chemin : les playlists survivent à un nouveau scan.
    pub id: String,
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    /// Artiste de l'album (pour regrouper les compilations), sinon l'artiste de la piste.
    #[serde(default)]
    pub album_artist: String,
    pub track_no: Option<u32>,
    #[serde(default)]
    pub disc_no: Option<u32>,
    #[serde(default)]
    pub year: Option<u32>,
    #[serde(default)]
    pub genre: Option<String>,
    pub duration_secs: f64,
    pub has_cover: bool,
    /// Date de dernière modification du fichier (secondes Unix) : sert aux « Ajouts récents ».
    #[serde(default)]
    pub added_secs: u64,
    /// Fichier illisible (abîmé, vide, téléchargement inachevé) : la raison, montrée dans les
    /// Réglages ; ces fichiers sont tenus à l'écart des albums et des listes de morceaux.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub damage: Option<String>,
}

const NAMESPACE: Uuid = Uuid::from_bytes([
    0x6c, 0x8b, 0x3f, 0x21, 0x9d, 0x4a, 0x4b, 0x8e, 0xae, 0x53, 0x0e, 0x2d, 0x1f, 0x77, 0x4c, 0x90,
]);

pub fn track_id_for_path(path: &Path) -> String {
    Uuid::new_v5(&NAMESPACE, path.to_string_lossy().as_bytes()).to_string()
}

pub fn is_supported(path: &Path) -> bool {
    ffmpeg::is_native(path) || ffmpeg::needs_ffmpeg(path)
}

/// Lecture tolérante : beaucoup de fichiers réels ont des étiquettes imparfaites (une date
/// ID3 mal formée suffisait à faire rejeter un fichier entier en mode strict).
fn read_tagged(path: &Path, read_tags: bool) -> Option<lofty::file::TaggedFile> {
    let options = ParseOptions::new()
        .parsing_mode(ParsingMode::Relaxed)
        .read_tags(read_tags);
    Probe::open(path).ok()?.options(options).read().ok()
}

pub fn modified_secs(path: &Path) -> u64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn file_stem(path: &Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Piste inconnue".to_string())
}

fn non_empty(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// Lit les métadonnées d'un fichier audio. `None` seulement si l'extension n'est pas un
/// format audio : un fichier aux étiquettes illisibles reste listé (ffprobe, sinon nom).
pub fn read_track(path: &Path) -> Option<Track> {
    read_track_with_folder_cover(path, false)
}

fn read_track_with_folder_cover(path: &Path, folder_has_cover: bool) -> Option<Track> {
    if !is_supported(path) {
        return None;
    }
    let Some(tagged_file) = read_tagged(path, true).or_else(|| read_tagged(path, false)) else {
        let mut track = track_from_probe(path);
        track.has_cover = folder_has_cover;
        tidy_video_title(&mut track);
        // Étiquettes illisibles : c'est le lecteur de l'application qui tranche. AAC brut
        // enregistré en « .m4a » (fréquent avec les téléchargeurs) : pas d'étiquettes, mais un
        // son parfaitement lisible. Abîmé seulement si le lecteur n'en tire rien non plus (les
        // formats confiés à ffmpeg peuvent juste attendre son installation).
        if track.duration_secs <= 0.0 && ffmpeg::is_native(path) {
            match stream_duration(path) {
                Some(secs) => track.duration_secs = secs,
                None => track.damage = Some(damage_reason(path)),
            }
        }
        return Some(track);
    };
    let mut duration_secs = tagged_file.properties().duration().as_secs_f64();
    // MP4 fragmenté (audio extrait des vidéos) : la durée n'est pas dans l'en-tête.
    if duration_secs <= 0.0 && ffmpeg::is_native(path) {
        duration_secs = stream_duration(path).unwrap_or(0.0);
    }
    let tag = tagged_file
        .primary_tag()
        .or_else(|| tagged_file.first_tag());

    let title = non_empty(tag.and_then(|t| t.title().map(|s| s.to_string())));
    let artist = non_empty(tag.and_then(|t| t.artist().map(|s| s.to_string())));
    let album = non_empty(tag.and_then(|t| t.album().map(|s| s.to_string())));
    let album_artist =
        non_empty(tag.and_then(|t| t.get_string(ItemKey::AlbumArtist).map(str::to_string)));
    let genre = non_empty(tag.and_then(|t| t.genre().map(|s| s.to_string())));
    let year = tag
        .and_then(|t| t.date())
        .map(|d| u32::from(d.year))
        .filter(|y| *y > 0);
    let embedded_cover = tag.is_some_and(|t| !t.pictures().is_empty());

    let artist = artist.unwrap_or_else(|| UNKNOWN_ARTIST.to_string());
    let mut track = Track {
        id: track_id_for_path(path),
        path: path.to_string_lossy().to_string(),
        title: title.unwrap_or_else(|| file_stem(path)),
        album_artist: album_artist.unwrap_or_else(|| artist.clone()),
        artist,
        album: album.unwrap_or_else(|| UNKNOWN_ALBUM.to_string()),
        track_no: tag.and_then(|t| t.track()),
        disc_no: tag.and_then(|t| t.disk()),
        year,
        genre,
        duration_secs,
        has_cover: embedded_cover || folder_has_cover,
        added_secs: modified_secs(path),
        damage: None,
    };
    tidy_video_title(&mut track);
    Some(track)
}

// ---------------------------------------------------------------- titres de vidéos

/// Mots qui, entre parenthèses ou crochets, ne disent rien du morceau (« Official Video »…).
const VIDEO_NOISE: &[&str] = &[
    "official", "officiel", "officielle", "lyrics", "lyric", "paroles", "audio", "video", "vidéo", "clip", "visualizer",
    "visualiser", "4k", "hd", "hq", "8d", "remaster", "remastered", "mv", "explicit", "color coded",
];

fn same_text(a: &str, b: &str) -> bool {
    let n = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    n(a) == n(b)
}

/// Titre de vidéo sans son bruit : groupes entre parenthèses ou crochets qui ne parlent que de
/// la vidéo, émojis et symboles, phrase entre guillemets ajoutée à la fin.
fn strip_video_noise(title: &str) -> String {
    let mut out = String::new();
    let mut rest = title;
    while let Some(start) = rest.find(['(', '[', '【']) {
        let close = match rest[start..].chars().next() {
            Some('(') => ')',
            Some('[') => ']',
            _ => '】',
        };
        out.push_str(&rest[..start]);
        let after = &rest[start..];
        match after.find(close) {
            Some(end) => {
                let inside = after[after.chars().next().map_or(1, char::len_utf8)..end].to_lowercase();
                if !VIDEO_NOISE.iter().any(|w| inside.contains(w)) {
                    out.push_str(&after[..end + close.len_utf8()]);
                }
                rest = &after[end + close.len_utf8()..];
            }
            None => {
                out.push_str(after);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    // Phrase entre guillemets en fin de titre (« "I'm in need of…" ») : un extrait, pas le titre.
    if let Some(q) = out.find(['"', '“', '«']) {
        if q > 0 {
            out.truncate(q);
        }
    }
    let kept: String = out
        .chars()
        .filter(|c| c.is_alphanumeric() || c.is_whitespace() || "-–—'’&.,!?:+/()[]".contains(*c))
        .collect();
    kept.split_whitespace().collect::<Vec<_>>().join(" ").trim_matches(|c: char| c == '-' || c == '–' || c.is_whitespace()).to_string()
}

/// Morceau tiré d'une vidéo (artiste inconnu, ou artiste et album qui reprennent le titre de la
/// vidéo) : « Artiste - Titre (Official Video) » devient artiste « Artiste », titre « Titre ».
/// Les étiquettes propres ne sont jamais touchées.
pub fn tidy_video_title(track: &mut Track) {
    let original = track.title.clone();
    let unknown = track.artist == UNKNOWN_ARTIST || track.artist.trim().is_empty();
    // L'album seul ne compte pas : pour un single, il porte souvent le nom du morceau.
    let copied = same_text(&track.artist, &original);
    if !unknown && !copied {
        return;
    }
    let cleaned = strip_video_noise(&original);
    if cleaned.is_empty() {
        return;
    }
    let split = [" - ", " – ", " — ", " | "].iter().find_map(|sep| cleaned.split_once(sep));
    match split {
        Some((artist, title)) if !artist.trim().is_empty() && !title.trim().is_empty() && artist.chars().count() <= 60 => {
            track.artist = artist.trim().to_string();
            track.title = title.trim().to_string();
        }
        _ => {
            track.title = cleaned;
            if !unknown {
                // Artiste recopié du titre, sans « Artiste - » à en tirer : inconnu plutôt que faux.
                track.artist = UNKNOWN_ARTIST.to_string();
            }
        }
    }
    if same_text(&track.album, &original) {
        track.album = UNKNOWN_ALBUM.to_string();
    }
    if same_text(&track.album_artist, &original) || track.album_artist == UNKNOWN_ARTIST {
        track.album_artist = track.artist.clone();
    }
}

/// Ouvre le flux audio d'un fichier avec symphonia (lecteur de conteneur prêt à donner ses
/// paquets), en sautant une étiquette ID3 placée avant un FLAC. `None` si le format n'est pas lu.
pub(crate) fn open_format(path: &Path) -> Option<Box<dyn symphonia::core::formats::FormatReader>> {
    use std::io::{Read, Seek, SeekFrom};
    use symphonia::core::formats::FormatOptions;
    use symphonia::core::io::{MediaSourceStream, MediaSourceStreamOptions};
    use symphonia::core::meta::MetadataOptions;
    use symphonia::core::probe::Hint;

    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let mut header = [0u8; 10];
    let offset = if file.read_exact(&mut header).is_ok() {
        crate::audio::leading_id3_len(&header).min(len)
    } else {
        0
    };
    // L'étiquette ID3 en tête ne gêne que le FLAC ; les autres lecteurs la sautent seuls.
    let offset = if ffmpeg::extension_of(path) == "flac" {
        offset
    } else {
        0
    };
    file.seek(SeekFrom::Start(offset)).ok()?;
    let source = SkipHeader { file, offset, len };
    let stream = MediaSourceStream::new(Box::new(source), MediaSourceStreamOptions::default());
    let mut hint = Hint::new();
    hint.with_extension(&ffmpeg::extension_of(path));

    let probed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        symphonia::default::get_probe().format(
            &hint,
            stream,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
    }))
    .ok()?
    .ok()?;
    Some(probed.format)
}

/// Fichier dont le début est une étiquette ID3 avant le flux (FLAC « tagués » par certains
/// outils) : le décodeur ne voit que ce qui suit.
struct SkipHeader {
    file: std::fs::File,
    offset: u64,
    len: u64,
}

impl std::io::Read for SkipHeader {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.file.read(buf)
    }
}

impl std::io::Seek for SkipHeader {
    fn seek(&mut self, pos: std::io::SeekFrom) -> std::io::Result<u64> {
        let absolute = match pos {
            std::io::SeekFrom::Start(n) => {
                self.file.seek(std::io::SeekFrom::Start(n + self.offset))?
            }
            other => self.file.seek(other)?,
        };
        Ok(absolute.saturating_sub(self.offset))
    }
}

impl symphonia::core::io::MediaSource for SkipHeader {
    fn is_seekable(&self) -> bool {
        true
    }
    fn byte_len(&self) -> Option<u64> {
        Some(self.len - self.offset)
    }
}

/// Lecture du flux audio par le décodeur de l'application : `Some(durée en secondes)` s'il
/// sait le lire (au moins un paquet décodé), `None` sinon. La durée vient de l'en-tête du
/// flux, sinon de la somme des paquets (MP4 fragmenté, AAC brut), sans rien décoder de plus.
pub fn stream_duration(path: &Path) -> Option<f64> {
    use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};

    let mut format = open_format(path)?;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)?
        .clone();
    let params = track.codec_params.clone();
    let mut decoder = symphonia::default::get_codecs()
        .make(&params, &DecoderOptions::default())
        .ok()?;

    let to_secs = |units: u64| -> Option<f64> {
        if let Some(tb) = params.time_base {
            let t = tb.calc_time(units);
            Some(t.seconds as f64 + t.frac)
        } else {
            params
                .sample_rate
                .map(|rate| units as f64 / f64::from(rate))
        }
    };

    // Lisible ? Il faut qu'au moins un paquet se décode (un en-tête valide suivi de zéros
    // ne suffit pas).
    let mut summed: u64 = 0;
    let mut decoded = false;
    let mut packets = 0;
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        while let Ok(packet) = format.next_packet() {
            if packet.track_id() != track.id {
                continue;
            }
            summed += packet.dur;
            packets += 1;
            if !decoded {
                if decoder.decode(&packet).is_ok() {
                    decoded = true;
                    // Durée annoncée par l'en-tête : inutile de parcourir la suite. (Un MP4
                    // fragmenté annonce 0 : la somme des paquets fera foi.)
                    if let (Some(frames @ 1..), Some(rate)) = (params.n_frames, params.sample_rate)
                    {
                        return Some(frames as f64 / f64::from(rate));
                    }
                } else if packets > 64 {
                    return None;
                }
            }
        }
        None
    }))
    .ok()?;
    if let Some(secs) = result {
        return Some(secs);
    }
    if !decoded {
        return None;
    }
    to_secs(summed).or(Some(0.0))
}

/// Pourquoi un fichier est illisible, en mots simples.
fn damage_reason(path: &Path) -> String {
    use std::io::Read;
    let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    if size < 8 * 1024 {
        return "Fichier vide ou presque".into();
    }
    let mut head = vec![0u8; 64 * 1024];
    let read = std::fs::File::open(path)
        .and_then(|mut f| f.read(&mut head))
        .unwrap_or(0);
    if read > 0 && head[..read].iter().all(|b| *b == 0) {
        return "Début du fichier vide : téléchargement inachevé ?".into();
    }
    "Fichier abîmé ou format non reconnu".into()
}

/// Images de pochette reconnues dans le dossier d'un album, par ordre de préférence.
const FOLDER_COVER_NAMES: &[&str] = &["cover", "folder", "front", "album", "albumart"];

fn is_image(path: &Path) -> bool {
    matches!(
        ffmpeg::extension_of(path).as_str(),
        "jpg" | "jpeg" | "png" | "webp"
    )
}

/// Choisit l'image de pochette d'un dossier parmi ses images (nom conventionnel d'abord,
/// sinon l'unique image présente).
fn pick_folder_cover(images: &[PathBuf]) -> Option<PathBuf> {
    for name in FOLDER_COVER_NAMES {
        if let Some(found) = images.iter().find(|p| {
            p.file_stem()
                .map(|s| s.to_string_lossy().to_lowercase())
                .is_some_and(|s| s == *name || s.starts_with(&format!("{name} ")))
        }) {
            return Some(found.clone());
        }
    }
    (images.len() == 1).then(|| images[0].clone())
}

pub fn folder_cover(dir: &Path) -> Option<PathBuf> {
    let images: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.is_file() && is_image(p))
        .collect();
    pick_folder_cover(&images)
}

pub fn scan_library(root: &Path) -> Vec<Track> {
    scan_library_with_progress(root, |_, _| {})
}

/// Parcourt `root` et lit toutes les pistes en parallèle. `on_progress(fait, total)` est
/// appelé régulièrement pour afficher l'avancement.
/// Dossiers jamais parcourus : dossiers cachés et, sur un téléphone, les données des
/// applications (`Android/`), inaccessibles et très volumineuses.
fn is_skipped_dir(entry: &walkdir::DirEntry) -> bool {
    if !entry.file_type().is_dir() {
        return false;
    }
    let name = entry.file_name().to_string_lossy();
    name.starts_with('.') || (entry.depth() == 1 && name == "Android")
}

/// Dossiers à parcourir. Sur un téléphone, le stockage interne est complété par les
/// cartes SD, montées à part dans `/storage/XXXX-XXXX`.
fn scan_roots(root: &Path) -> Vec<PathBuf> {
    #[allow(unused_mut)]
    let mut roots = vec![root.to_path_buf()];
    #[cfg(target_os = "android")]
    if root == Path::new("/storage/emulated/0") {
        if let Ok(entries) = std::fs::read_dir("/storage") {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name != "emulated" && name != "self" && entry.path().is_dir() {
                    roots.push(entry.path());
                }
            }
        }
    }
    roots
}

pub fn scan_library_with_progress(
    root: &Path,
    on_progress: impl Fn(usize, usize) + Sync,
) -> Vec<Track> {
    scan_library_incremental(root, &[], on_progress)
}

/// Scan de `root` qui reprend tels quels les morceaux de `previous` dont le fichier n'a pas
/// changé (même date de modification) : seuls les fichiers nouveaux ou modifiés sont lus.
/// Un nouveau scan après un téléchargement prend ainsi un instant, même sur une grande
/// bibliothèque (il relisait toutes les étiquettes).
pub fn scan_library_incremental(
    root: &Path,
    previous: &[Track],
    on_progress: impl Fn(usize, usize) + Sync,
) -> Vec<Track> {
    scan_folders(&scan_roots(root), previous, on_progress)
}

/// Comme `scan_library_incremental`, avec des dossiers en plus du dossier de musique choisi
/// (morceaux reçus par partage, rangés dans le dossier de données de l'appli).
pub fn scan_library_with_extras(
    root: &Path,
    extras: &[PathBuf],
    previous: &[Track],
    on_progress: impl Fn(usize, usize) + Sync,
) -> Vec<Track> {
    let mut roots = scan_roots(root);
    let more: Vec<PathBuf> = extras.iter().filter(|d| d.is_dir() && !roots.iter().any(|r| d.starts_with(r))).cloned().collect();
    roots.extend(more);
    scan_folders(&roots, previous, on_progress)
}

fn scan_folders(roots: &[PathBuf], previous: &[Track], on_progress: impl Fn(usize, usize) + Sync) -> Vec<Track> {
    let known: HashMap<&str, &Track> = previous.iter().map(|t| (t.path.as_str(), t)).collect();
    let mut audio_files = Vec::new();
    let mut images_by_dir: HashMap<PathBuf, Vec<PathBuf>> = HashMap::new();
    for entry in roots
        .iter()
        .flat_map(|r| {
            WalkDir::new(r)
                .follow_links(true)
                .into_iter()
                .filter_entry(|e| e.depth() == 0 || !is_skipped_dir(e))
        })
        .filter_map(|e| e.ok())
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.into_path();
        if is_supported(&path) {
            audio_files.push(path);
        } else if is_image(&path) {
            if let Some(dir) = path.parent() {
                images_by_dir
                    .entry(dir.to_path_buf())
                    .or_default()
                    .push(path);
            }
        }
    }
    let covered_dirs: std::collections::HashSet<PathBuf> = images_by_dir
        .iter()
        .filter(|(_, images)| pick_folder_cover(images).is_some())
        .map(|(dir, _)| dir.clone())
        .collect();

    let total = audio_files.len();
    let done = AtomicUsize::new(0);
    on_progress(0, total);
    let mut tracks: Vec<Track> = audio_files
        .par_iter()
        .filter_map(|path| {
            let folder_has_cover = path.parent().is_some_and(|d| covered_dirs.contains(d));
            let unchanged = path.to_str().and_then(|p| known.get(p)).filter(|t| {
                t.added_secs == modified_secs(path)
                    && (t.has_cover || !folder_has_cover)
                    // Fichier signalé illisible ou sans durée : toujours réexaminé (peu nombreux,
                    // et la détection s'améliore d'une version à l'autre).
                    && t.duration_secs > 0.0
                    && t.damage.is_none()
            });
            let track = match unchanged {
                Some(t) => Some((*t).clone()),
                // Fichier piégé qui fait paniquer un lecteur d'étiquettes : signalé abîmé, au
                // lieu de faire tomber tout le scan (qui restait alors bloqué à l'écran).
                None => std::panic::catch_unwind(|| read_track_with_folder_cover(path, folder_has_cover)).unwrap_or_else(|_| {
                    let mut track = track_from_probe(path);
                    track.damage = Some("Fichier abîmé ou format non reconnu".into());
                    Some(track)
                }),
            };
            let n = done.fetch_add(1, Ordering::Relaxed) + 1;
            if n.is_multiple_of(64) || n == total {
                on_progress(n, total);
            }
            track
        })
        .collect();
    tracks.sort_by(|a, b| {
        (
            a.album_artist.to_lowercase(),
            a.album.to_lowercase(),
            a.disc_no,
            a.track_no,
            a.title.to_lowercase(),
        )
            .cmp(&(
                b.album_artist.to_lowercase(),
                b.album.to_lowercase(),
                b.disc_no,
                b.track_no,
                b.title.to_lowercase(),
            ))
    });
    tracks
}

/// Piste construite sans lofty : métadonnées de ffprobe si disponible, sinon le nom du fichier.
fn track_from_probe(path: &Path) -> Track {
    let info = ffmpeg::probe(path).unwrap_or_default();
    let artist = info.artist.unwrap_or_else(|| UNKNOWN_ARTIST.to_string());
    Track {
        id: track_id_for_path(path),
        path: path.to_string_lossy().to_string(),
        title: info.title.unwrap_or_else(|| file_stem(path)),
        album_artist: artist.clone(),
        artist,
        album: info.album.unwrap_or_else(|| UNKNOWN_ALBUM.to_string()),
        track_no: info.track_no,
        disc_no: None,
        year: None,
        genre: None,
        duration_secs: info.duration_secs,
        has_cover: false,
        added_secs: modified_secs(path),
        damage: None,
    }
}

// ---------------------------------------------------------------- cache

#[derive(Serialize, Deserialize)]
struct LibraryCache {
    root: String,
    tracks: Vec<Track>,
}

pub fn save_cache(file: &Path, root: &str, tracks: &[Track]) -> std::io::Result<()> {
    let json = serde_json::to_vec(&LibraryCache {
        root: root.to_string(),
        tracks: tracks.to_vec(),
    })?;
    let tmp = file.with_extension("tmp");
    std::fs::write(&tmp, json)?;
    std::fs::rename(tmp, file)
}

/// Pistes du dernier scan de `root`, si le cache correspond bien à ce dossier.
pub fn load_cache(file: &Path, root: &str) -> Option<Vec<Track>> {
    let cache: LibraryCache = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    // Bibliothèque déjà analysée : les titres de vidéos sont nettoyés sans nouvelle analyse.
    (cache.root == root).then(|| {
        let mut tracks = cache.tracks;
        tracks.iter_mut().for_each(tidy_video_title);
        tracks
    })
}

// ---------------------------------------------------------------- pochettes

/// Écrit la pochette d'une piste (embarquée, sinon celle du dossier) dans `cache_dir` et
/// retourne le chemin du fichier, servi tel quel à l'interface (protocole « asset »).
pub fn cover_file(track_path: &Path, track_id: &str, cache_dir: &Path) -> Option<PathBuf> {
    for ext in ["jpg", "png", "webp"] {
        let cached = cache_dir.join(format!("{track_id}.{ext}"));
        if cached.is_file() {
            return Some(cached);
        }
    }
    std::fs::create_dir_all(cache_dir).ok()?;
    let options = ParseOptions::new().parsing_mode(ParsingMode::Relaxed);
    let embedded = Probe::open(track_path)
        .ok()
        .and_then(|p| p.options(options).read().ok())
        .and_then(|file| {
            let tag = file.primary_tag().or_else(|| file.first_tag())?;
            let picture = tag.pictures().first()?;
            let ext = match picture.mime_type().map(|m| m.as_str()) {
                Some("image/png") => "png",
                Some("image/webp") => "webp",
                _ => "jpg",
            };
            Some((picture.data().to_vec(), ext))
        });
    let (bytes, ext) = match embedded {
        Some(found) => found,
        None => {
            let image = folder_cover(track_path.parent()?)?;
            let ext = match ffmpeg::extension_of(&image).as_str() {
                "png" => "png",
                "webp" => "webp",
                _ => "jpg",
            };
            (std::fs::read(image).ok()?, ext)
        }
    };
    let out = cache_dir.join(format!("{track_id}.{ext}"));
    std::fs::write(&out, bytes).ok()?;
    Some(out)
}

/// La pochette intégrée au fichier est-elle carrée ? `Some(false)` : image en 16:9 ou 4:3,
/// c'est-à-dire la vignette d'une vidéo (yt-dlp), à remplacer par la pochette de l'album.
/// `None` : pas d'image, ou image illisible.
pub fn cover_is_square(path: &Path) -> Option<bool> {
    let options = ParseOptions::new().parsing_mode(ParsingMode::Relaxed);
    let file = Probe::open(path).ok()?.options(options).read().ok()?;
    let tag = file.primary_tag().or_else(|| file.first_tag())?;
    let data = tag.pictures().first()?.data().to_vec();
    let (w, h) = image::ImageReader::new(std::io::Cursor::new(data)).with_guessed_format().ok()?.into_dimensions().ok()?;
    // Tolérance : quelques pixels d'écart restent une pochette carrée.
    Some(w.abs_diff(h) * 50 <= w.max(h))
}

/// Paroles embarquées dans les étiquettes (ID3 USLT, Vorbis LYRICS, MP4 ©lyr…).
pub fn embedded_lyrics(path: &Path) -> Option<String> {
    let options = ParseOptions::new().parsing_mode(ParsingMode::Relaxed);
    let file = Probe::open(path).ok()?.options(options).read().ok()?;
    let tag = file.primary_tag().or_else(|| file.first_tag())?;
    tag.get_string(ItemKey::Lyrics)
        .or_else(|| tag.get_string(ItemKey::UnsyncLyrics))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Pochette manquante retrouvée après coup (#25, suite : morceaux déjà en bibliothèque avant
/// ce correctif, ou téléchargés avant lui). Même recherche que la page Télécharger (titre et
/// artiste), vignette du meilleur résultat embarquée directement dans le fichier déjà présent
/// (voir `best_cover_match`) : ne retélécharge pas le son, et ne touche à rien si aucun résultat
/// ne correspond assez.
pub fn backfill_cover(track: &Track, cache_dir: &Path) -> Result<(), String> {
    // D'abord la pochette officielle de l'album (catalogue iTunes, carrée) ; la vignette YouTube
    // ne vient qu'en secours.
    if let Some(art) = crate::artwork::album_art(&track.title, &track.artist, &track.album, Some(track.duration_secs)) {
        return store_cover(track, &art, cache_dir);
    }
    // Morceau introuvable tel quel (étiquette mal orthographiée…) : la pochette de son album.
    let album_artist = if track.album_artist.trim().is_empty() || track.album_artist == UNKNOWN_ARTIST { &track.artist } else { &track.album_artist };
    if let Some(art) = crate::artwork::album_cover(&track.album, album_artist) {
        return store_cover(track, &art, cache_dir);
    }
    video_cover(track, cache_dir)
}

/// Pochette commune d'un album, d'après celles de ses morceaux qui en ont une : l'image la plus
/// fréquente, si au moins deux morceaux la partagent et qu'aucune autre ne l'égale. Retour du
/// 05/12 : un seul fichier à l'image fausse la donnait à 2 ou 3 morceaux de son album.
pub fn shared_album_cover(images: impl Iterator<Item = Vec<u8>>) -> Option<Vec<u8>> {
    let mut counts: Vec<(Vec<u8>, usize)> = Vec::new();
    for image in images {
        match counts.iter_mut().find(|(known, _)| *known == image) {
            Some((_, n)) => *n += 1,
            None => counts.push((image, 1)),
        }
    }
    counts.sort_by_key(|c| std::cmp::Reverse(c.1));
    match counts.as_slice() {
        [(image, n), rest @ ..] if *n >= 2 && rest.first().is_none_or(|(_, m)| m < n) => Some(image.clone()),
        _ => None,
    }
}

/// Clé d'album pour reprendre la pochette d'un morceau voisin : nom de l'album et artiste de
/// l'album, sous forme comparable. `None` sans vrai nom d'album (« Album inconnu », vide) ni
/// artiste : trop vague pour être sûr que c'est la même pochette.
pub fn album_key(track: &Track) -> Option<(String, String)> {
    let album = crate::lyrics::normalize(&track.album);
    let artist = if track.album_artist.trim().is_empty() || track.album_artist == UNKNOWN_ARTIST { &track.artist } else { &track.album_artist };
    let artist = crate::lyrics::normalize(artist);
    (track.album != UNKNOWN_ALBUM && !album.trim().is_empty() && artist.trim() != "" && artist != crate::lyrics::normalize(UNKNOWN_ARTIST)).then_some((album, artist))
}

/// Pose la pochette : dans le fichier si possible, sinon dans le dossier des pochettes de
/// l'appli (\`cache_dir/<id>.jpg\`, lu en premier par \`cover_file\`). Sur Android, l'appli ne peut
/// modifier que les fichiers qu'elle a créés : un morceau copié depuis un ordinateur ou venu
/// d'une autre appli refusait l'écriture (« failed to write to file », retour du 05/12).
pub fn store_cover(track: &Track, data: &[u8], cache_dir: &Path) -> Result<(), String> {
    if embed_cover(Path::new(&track.path), data).is_ok() {
        // Copie extraite (ou gardée) d'une ancienne pochette : lue avant le fichier, elle
        // masquerait la nouvelle.
        for ext in ["jpg", "png", "webp"] {
            let _ = std::fs::remove_file(cache_dir.join(format!("{}.{ext}", track.id)));
        }
        return Ok(());
    }
    std::fs::create_dir_all(cache_dir).map_err(|error| error.to_string())?;
    for ext in ["jpg", "png", "webp"] {
        let _ = std::fs::remove_file(cache_dir.join(format!("{}.{ext}", track.id)));
    }
    let ext = if data.starts_with(&[0x89, b'P', b'N', b'G']) { "png" } else { "jpg" };
    std::fs::write(cache_dir.join(format!("{}.{ext}", track.id)), data).map_err(|error| error.to_string())
}

/// Pochette gardée par l'appli pour ce morceau (dossier des pochettes), même si le fichier n'en
/// a pas : un nouveau scan ne doit pas la faire disparaître.
pub fn has_kept_cover(cache_dir: &Path, track_id: &str) -> bool {
    ["jpg", "png", "webp"].iter().any(|ext| cache_dir.join(format!("{track_id}.{ext}")).is_file())
}

/// Secours : vignette de la vidéo YouTube qui correspond le mieux (titre, artiste, durée),
/// recadrée en carré, intégrée au fichier.
pub(crate) fn video_cover(track: &Track, cache_dir: &Path) -> Result<(), String> {
    let query = if track.artist.is_empty() || track.artist == UNKNOWN_ARTIST {
        track.title.clone()
    } else {
        format!("{} {}", track.artist, track.title)
    };
    let results = crate::fetch::ytdlp::search_songs(&query).map_err(|error| error.to_string())?;
    let thumbnail = best_cover_match(track, &results).ok_or_else(|| {
        "Aucun résultat ne correspond assez à ce morceau (titre, artiste, durée).".to_string()
    })?;
    // maxresdefault (1280×720) n'a pas de bandes noires mais n'existe pas toujours : secours hqdefault.
    let bytes = fetch_thumbnail(&thumbnail.replace("/hqdefault.", "/maxresdefault."))
        .or_else(|_| fetch_thumbnail(&thumbnail))?;
    let bytes = square_crop_jpeg(&bytes).unwrap_or(bytes);
    store_cover(track, &bytes, cache_dir)
}

/// Recadre une vignette YouTube en carré : retire d'abord les bandes noires du haut et du bas
/// (`hqdefault.jpg` = 480×360 dont 45 px de noir de chaque côté), puis découpe le carré centré.
/// Renvoie `None` (pochette non recadrée, mais toujours embarquée) si l'image n'est pas un JPEG
/// décodable : un recadrage raté ne doit pas faire échouer toute la recherche de pochette.
fn square_crop_jpeg(bytes: &[u8]) -> Option<Vec<u8>> {
    use image::{imageops::FilterType, ImageFormat};

    let image = image::load_from_memory_with_format(bytes, ImageFormat::Jpeg).ok()?;
    let rgb = image.to_rgb8();
    let (width, height) = rgb.dimensions();
    let is_black = |y: u32| (0..width).all(|x| rgb.get_pixel(x, y).0.iter().all(|&c| c < 24));
    let top = (0..height).take_while(|&y| is_black(y)).count() as u32;
    // Image entièrement noire : rien à recadrer de façon utile.
    if top == height {
        return None;
    }
    let bottom = (0..height).rev().take_while(|&y| is_black(y)).count() as u32;
    let useful = height - top - bottom;
    let side = width.min(useful);
    let x = (width - side) / 2;
    let y = top + (useful - side) / 2;
    let cropped = image.crop_imm(x, y, side, side);
    // Les vignettes YouTube ne dépassent jamais 480px de côté : pas besoin d'agrandir, seulement
    // de garder une taille raisonnable pour l'étiquette.
    let cropped = if side > 400 {
        cropped.resize(400, 400, FilterType::Lanczos3)
    } else {
        cropped
    };

    let mut out = Vec::new();
    cropped
        .write_to(&mut std::io::Cursor::new(&mut out), ImageFormat::Jpeg)
        .ok()?;
    Some(out)
}

/// Vignette du résultat le plus fiable, jamais celle du premier résultat venu : même
/// correspondance que la page Télécharger (titre, artiste, durée), pour ne pas embarquer la
/// pochette d'un morceau différent. `None` si aucun résultat n'est accepté.
fn best_cover_match(
    track: &Track,
    results: &[crate::fetch::ytdlp::SearchResult],
) -> Option<String> {
    use crate::fetch::matching::{score_match, TrackInfo};
    let wanted = TrackInfo {
        title: &track.title,
        artist: &track.artist,
        duration_secs: Some(track.duration_secs),
    };
    results
        .iter()
        .filter_map(|r| {
            let thumbnail = r.thumbnail.clone()?;
            let candidate = TrackInfo {
                title: &r.title,
                artist: &r.artist,
                duration_secs: r.duration_secs,
            };
            let score = score_match(wanted, candidate);
            score.accepted.then_some((score.total, thumbnail))
        })
        .max_by(|a, b| a.0.total_cmp(&b.0))
        .map(|(_, thumbnail)| thumbnail)
}

/// Vignette YouTube (`i.ytimg.com`), quelques dizaines de Ko en général : limite large par
/// prudence plutôt que pour un vrai besoin.
fn fetch_thumbnail(url: &str) -> Result<Vec<u8>, String> {
    use std::io::Read;
    // 40 s, comme les catalogues de pochettes : sur une connexion lente (mesuré au Bénin et sur
    // l'émulateur), la grande vignette ne passait pas en 20 s et la pochette n'était pas posée.
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(40)))
        .build()
        .into();
    let mut response = agent
        .get(url)
        .header(
            "User-Agent",
            "MusicPlayer (https://github.com/LoickAmg/Music-Player)",
        )
        .call()
        .map_err(|error| error.to_string())?;
    if response.status().as_u16() != 200 {
        return Err(format!(
            "La vignette a répondu {}.",
            response.status().as_u16()
        ));
    }
    let mut bytes = Vec::new();
    response
        .body_mut()
        .with_config()
        .limit(2 * 1024 * 1024)
        .reader()
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    Ok(bytes)
}

/// Écrit la pochette dans l'étiquette principale du fichier (créée si le fichier n'en avait
/// aucune), en plus de ce qui s'y trouve déjà.
pub(crate) fn embed_cover(path: &Path, data: &[u8]) -> Result<(), String> {
    use lofty::config::WriteOptions;
    use lofty::picture::{MimeType, Picture, PictureType};
    use lofty::tag::Tag;

    let mut tagged = lofty::read_from_path(path).map_err(|error| error.to_string())?;
    if tagged.primary_tag().is_none() {
        let kind = tagged.primary_tag_type();
        tagged.insert_tag(Tag::new(kind));
    }
    let tag = tagged
        .primary_tag_mut()
        .ok_or_else(|| "Étiquette introuvable après création.".to_string())?;
    // Une seule pochette : celle qu'on écrit remplace les précédentes (vignette de la vidéo
    // intégrée par yt-dlp, par exemple), sinon la première trouvée resterait affichée.
    while !tag.pictures().is_empty() {
        tag.remove_picture(0);
    }
    let mime = if data.starts_with(&[0x89, b'P', b'N', b'G']) { MimeType::Png } else { MimeType::Jpeg };
    let picture = Picture::unchecked(data.to_vec())
        .pic_type(PictureType::CoverFront)
        .mime_type(mime)
        .build();
    tag.push_picture(picture);
    tagged
        .save_to_path(path, WriteOptions::default())
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod video_title_tests {
    use super::{tidy_video_title, Track, UNKNOWN_ALBUM, UNKNOWN_ARTIST};

    fn track(title: &str, artist: &str, album: &str) -> Track {
        Track {
            id: "t".into(),
            path: "/x.mp3".into(),
            title: title.into(),
            artist: artist.into(),
            album: album.into(),
            album_artist: artist.into(),
            track_no: None,
            disc_no: None,
            year: None,
            genre: None,
            duration_secs: 180.0,
            has_cover: false,
            added_secs: 0,
            damage: None,
        }
    }

    #[test]
    fn splits_an_untagged_video_title() {
        let mut t = track("Lomepal - Trop beau (lyrics video)", UNKNOWN_ARTIST, UNKNOWN_ALBUM);
        tidy_video_title(&mut t);
        assert_eq!((t.artist.as_str(), t.title.as_str()), ("Lomepal", "Trop beau"));
        assert_eq!(t.album_artist, "Lomepal");
    }

    #[test]
    fn cleans_tags_copied_from_the_video_title() {
        let raw = "Season 25 - SHOTTA'S (8D Audio) 🎧 \"I'm in need of you\"";
        let mut t = track(raw, raw, raw);
        tidy_video_title(&mut t);
        assert_eq!((t.artist.as_str(), t.title.as_str(), t.album.as_str()), ("Season 25", "SHOTTA'S", UNKNOWN_ALBUM));
    }

    #[test]
    fn keeps_versions_and_good_tags() {
        let mut slowed = track("Shotta's (SLOWED + REVERB) [Official Video]", UNKNOWN_ARTIST, UNKNOWN_ALBUM);
        tidy_video_title(&mut slowed);
        assert_eq!(slowed.title, "Shotta's (SLOWED + REVERB)");
        // Single : l'album porte le nom du morceau, les étiquettes sont bonnes.
        let mut single = track("Skyfall", "Adele", "Skyfall");
        tidy_video_title(&mut single);
        assert_eq!((single.artist.as_str(), single.title.as_str(), single.album.as_str()), ("Adele", "Skyfall", "Skyfall"));
        let mut tagged = track("Trop beau (Official Video)", "Lomepal", "Jeannine");
        tidy_video_title(&mut tagged);
        assert_eq!(tagged.title, "Trop beau (Official Video)", "étiquettes propres jamais touchées");
    }
}

#[cfg(test)]
mod tests {
    use crate::state::Locked;
    use super::*;

    /// Réseau, sur une copie : `MP_FICHIER` (morceau à l'image fausse), `MP_POCHETTE` (où écrire
    /// la nouvelle pochette pour la regarder). Même chemin que « Rechercher une autre pochette ».
    #[test]
    #[ignore]
    fn vraie_nouvelle_pochette() {
        let Ok(source) = std::env::var("MP_FICHIER") else { return };
        let dir = tempfile::tempdir().unwrap();
        let copy = dir.path().join(Path::new(&source).file_name().unwrap());
        fs::copy(&source, &copy).unwrap();
        let track = read_track(&copy).expect("morceau lisible");
        let before = fs::read(cover_file(&copy, &track.id, &dir.path().join("avant")).expect("image avant")).unwrap();
        let covers = dir.path().join("covers");
        backfill_cover(&track, &covers).expect("pochette trouvée");
        let after = fs::read(cover_file(&copy, &track.id, &covers).expect("image après")).unwrap();
        assert_ne!(before, after, "la même image est revenue");
        if let Ok(out) = std::env::var("MP_POCHETTE") {
            fs::write(out, &after).unwrap();
        }
    }

    #[test]
    fn la_pochette_d_un_album_n_est_reprise_que_si_deux_morceaux_la_partagent() {
        let a = || b"pochette-album".to_vec();
        let b = || b"image-isolee".to_vec();
        assert_eq!(shared_album_cover([a(), b(), a()].into_iter()), Some(a()));
        // Un seul morceau avec une image : on ne sait pas si c'est la bonne.
        assert_eq!(shared_album_cover([b()].into_iter()), None);
        // Deux images différentes à égalité : aucune n'est sûre.
        assert_eq!(shared_album_cover([a(), a(), b(), b()].into_iter()), None);
        assert_eq!(shared_album_cover(std::iter::empty()), None);
    }
    use std::fs;
    use std::io::Write;

    fn make_test_wav(dir: &Path, filename: &str, secs: u32) -> PathBuf {
        let path = dir.join(filename);
        let sample_rate = 8000u32;
        let data_size = sample_rate * secs * 2;
        let mut f = fs::File::create(&path).unwrap();
        f.write_all(b"RIFF").unwrap();
        f.write_all(&(36 + data_size).to_le_bytes()).unwrap();
        f.write_all(b"WAVEfmt ").unwrap();
        f.write_all(&16u32.to_le_bytes()).unwrap();
        f.write_all(&1u16.to_le_bytes()).unwrap();
        f.write_all(&1u16.to_le_bytes()).unwrap();
        f.write_all(&sample_rate.to_le_bytes()).unwrap();
        f.write_all(&(sample_rate * 2).to_le_bytes()).unwrap();
        f.write_all(&2u16.to_le_bytes()).unwrap();
        f.write_all(&16u16.to_le_bytes()).unwrap();
        f.write_all(b"data").unwrap();
        f.write_all(&data_size.to_le_bytes()).unwrap();
        f.write_all(&vec![0u8; data_size as usize]).unwrap();
        path
    }

    #[test]
    fn incremental_scan_reuses_unchanged_tracks() {
        let dir = tempfile::tempdir().unwrap();
        let a = make_test_wav(dir.path(), "a.wav", 1);
        let mut known = read_track(&a).expect("piste lisible");
        known.title = "Titre déjà connu".into();
        let tracks = scan_library_incremental(dir.path(), std::slice::from_ref(&known), |_, _| {});
        assert_eq!(tracks.len(), 1);
        assert_eq!(
            tracks[0].title, "Titre déjà connu",
            "le fichier inchangé n'est pas relu"
        );
        // Un fichier nouveau est bien lu.
        make_test_wav(dir.path(), "b.wav", 1);
        let tracks = scan_library_incremental(dir.path(), &[known], |_, _| {});
        assert_eq!(tracks.len(), 2);
    }

    #[test]
    fn unsupported_extension_is_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notes.txt");
        fs::write(&path, b"hello").unwrap();
        assert!(read_track(&path).is_none());
    }

    #[test]
    fn reads_duration_and_falls_back_to_filename_for_title() {
        let dir = tempfile::tempdir().unwrap();
        let path = make_test_wav(dir.path(), "Mon Morceau.wav", 2);
        let track = read_track(&path).expect("le WAV de test doit être lisible");
        assert!(track.duration_secs >= 1.9 && track.duration_secs <= 2.2);
        assert_eq!(track.title, "Mon Morceau");
        assert_eq!(track.artist, UNKNOWN_ARTIST);
        assert_eq!(track.album_artist, UNKNOWN_ARTIST);
        assert!(!track.has_cover);
        assert!(track.added_secs > 0);
    }

    #[test]
    fn formats_needing_ffmpeg_are_listed_even_when_lofty_cannot_read_them() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("High For This.eac3");
        fs::write(&path, b"donnees non lisibles par lofty").unwrap();
        let track = read_track(&path).expect("un format ffmpeg reste listé");
        assert_eq!(track.title, "High For This");
    }

    #[test]
    fn audio_files_with_unreadable_tags_are_still_listed() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("casse.mp3");
        fs::write(&path, b"pas un mp3").unwrap();
        let track = read_track(&path).expect("un fichier audio ne doit jamais disparaître du scan");
        assert_eq!(track.title, "casse");
    }

    #[test]
    fn damaged_files_are_flagged_with_a_reason() {
        let dir = tempfile::tempdir().unwrap();
        // Téléchargement inachevé : le début du fichier n'est que des zéros.
        let partial = dir.path().join("07 - Schéma.flac");
        let mut bytes = vec![0u8; 200 * 1024];
        bytes.extend_from_slice(b"fin du fichier");
        fs::write(&partial, bytes).unwrap();
        let track = read_track(&partial).unwrap();
        assert_eq!(
            track.damage.as_deref(),
            Some("Début du fichier vide : téléchargement inachevé ?")
        );
        let tiny = dir.path().join("casse.mp3");
        fs::write(&tiny, b"pas un mp3").unwrap();
        assert_eq!(
            read_track(&tiny).unwrap().damage.as_deref(),
            Some("Fichier vide ou presque")
        );
        // Un vrai morceau n'est pas concerné.
        let good = make_test_wav(dir.path(), "bon.wav", 1);
        assert!(read_track(&good).unwrap().damage.is_none());
        // Bibliothèque d'une version précédente (sans diagnostic) : le fichier est relu.
        let mut old = read_track(&partial).unwrap();
        old.damage = None;
        let tracks = scan_library_incremental(dir.path(), &[old], |_, _| {});
        let again = tracks
            .iter()
            .find(|t| t.path == partial.to_string_lossy())
            .unwrap();
        assert!(again.damage.is_some());
    }

    #[test]
    fn track_id_is_stable_and_unique_per_path() {
        let dir = tempfile::tempdir().unwrap();
        let a = make_test_wav(dir.path(), "a.wav", 1);
        let b = make_test_wav(dir.path(), "b.wav", 1);
        assert_eq!(read_track(&a).unwrap().id, read_track(&a).unwrap().id);
        assert_ne!(read_track(&a).unwrap().id, read_track(&b).unwrap().id);
    }

    #[test]
    fn scan_finds_files_recursively_reports_progress_and_detects_folder_covers() {
        let dir = tempfile::tempdir().unwrap();
        make_test_wav(dir.path(), "root.wav", 1);
        let sub = dir.path().join("Album");
        fs::create_dir(&sub).unwrap();
        make_test_wav(&sub, "nested.wav", 1);
        fs::write(sub.join("cover.jpg"), b"\xFF\xD8\xFFfake").unwrap();
        fs::write(dir.path().join("readme.txt"), b"pas de la musique").unwrap();

        let last = std::sync::Mutex::new((0, 0));
        let tracks = scan_library_with_progress(dir.path(), |d, t| *last.locked() = (d, t));
        assert_eq!(tracks.len(), 2);
        assert_eq!(*last.locked(), (2, 2));
        let nested = tracks.iter().find(|t| t.title == "nested").unwrap();
        let root = tracks.iter().find(|t| t.title == "root").unwrap();
        assert!(
            nested.has_cover,
            "le cover.jpg du dossier compte comme pochette"
        );
        assert!(!root.has_cover);

        let cache_dir = dir.path().join("cache");
        let cover = cover_file(Path::new(&nested.path), &nested.id, &cache_dir).unwrap();
        assert_eq!(fs::read(cover).unwrap(), b"\xFF\xD8\xFFfake");
        assert!(cover_file(Path::new(&root.path), &root.id, &cache_dir).is_none());
    }

    #[test]
    fn folder_cover_prefers_conventional_names() {
        let imgs = vec![PathBuf::from("x/scan.jpg"), PathBuf::from("x/Folder.JPG")];
        assert_eq!(
            pick_folder_cover(&imgs),
            Some(PathBuf::from("x/Folder.JPG"))
        );
        let lone = vec![PathBuf::from("x/whatever.png")];
        assert_eq!(
            pick_folder_cover(&lone),
            Some(PathBuf::from("x/whatever.png"))
        );
        let many = vec![PathBuf::from("x/a.jpg"), PathBuf::from("x/b.jpg")];
        assert_eq!(pick_folder_cover(&many), None);
    }

    #[test]
    fn cache_round_trips_and_rejects_another_root() {
        let dir = tempfile::tempdir().unwrap();
        let wav = make_test_wav(dir.path(), "a.wav", 1);
        let tracks = vec![read_track(&wav).unwrap()];
        let file = dir.path().join("library.json");
        save_cache(&file, "C:/Musique", &tracks).unwrap();
        assert_eq!(load_cache(&file, "C:/Musique").unwrap().len(), 1);
        assert!(load_cache(&file, "D:/Autre").is_none());
    }

    fn wanted_track(title: &str, artist: &str, duration_secs: f64) -> Track {
        Track {
            id: "t".into(),
            path: "/x.mp3".into(),
            title: title.into(),
            artist: artist.into(),
            album: UNKNOWN_ALBUM.into(),
            album_artist: artist.into(),
            track_no: None,
            disc_no: None,
            year: None,
            genre: None,
            duration_secs,
            has_cover: false,
            added_secs: 0,
            damage: None,
        }
    }

    fn result(
        title: &str,
        artist: &str,
        duration_secs: Option<f64>,
        thumbnail: &str,
    ) -> crate::fetch::ytdlp::SearchResult {
        crate::fetch::ytdlp::SearchResult {
            title: title.into(),
            artist: artist.into(),
            duration_secs,
            url: "https://youtube.com/watch?v=x".into(),
            thumbnail: Some(thumbnail.into()),
        }
    }

    #[test]
    fn backfill_picks_the_best_matching_result_not_the_first() {
        let track = wanted_track("Trop beau", "Lomepal", 200.0);
        let results = vec![
            // Sans rapport : jamais pris, même en premier.
            result("Vlog du jour 12", "Chaîne random", Some(600.0), "wrong.jpg"),
            result(
                "Trop beau (Clip officiel)",
                "Lomepal",
                Some(201.0),
                "right.jpg",
            ),
        ];
        assert_eq!(
            best_cover_match(&track, &results),
            Some("right.jpg".to_string())
        );
    }

    #[test]
    fn backfill_refuses_when_nothing_matches_well_enough() {
        let track = wanted_track("Trop beau", "Lomepal", 200.0);
        let results = vec![result(
            "Vlog du jour 12",
            "Chaîne random",
            Some(600.0),
            "wrong.jpg",
        )];
        assert_eq!(best_cover_match(&track, &results), None);
    }

    /// Minuscule JPEG valide (1x1, généré avec une image RGB), pour tester l'embarquement sans
    /// dépendre d'une vraie vignette YouTube.
    fn tiny_jpeg() -> Vec<u8> {
        let image = image::RgbImage::from_pixel(10, 6, image::Rgb([200, 50, 120]));
        let mut out = Vec::new();
        image::DynamicImage::ImageRgb8(image)
            .write_to(
                &mut std::io::Cursor::new(&mut out),
                image::ImageFormat::Jpeg,
            )
            .unwrap();
        out
    }

    #[test]
    fn square_crop_keeps_the_smaller_dimension() {
        // 10x6 (comme une vignette 480x360 en modèle réduit) : le carré doit faire 6x6.
        let cropped = square_crop_jpeg(&tiny_jpeg()).expect("un JPEG valide doit être recadrable");
        let decoded =
            image::load_from_memory_with_format(&cropped, image::ImageFormat::Jpeg).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (6, 6));
    }

    #[test]
    fn square_crop_removes_letterbox_bars_first() {
        // 40x30 (4:3) : 5 px de noir en haut et en bas, 20 de couleur au milieu → carré de 20.
        let mut image = image::RgbImage::from_pixel(40, 30, image::Rgb([0, 0, 0]));
        for y in 5..25 {
            for x in 0..40 {
                image.put_pixel(x, y, image::Rgb([200, 50, 120]));
            }
        }
        let mut jpeg = Vec::new();
        image::DynamicImage::ImageRgb8(image)
            .write_to(&mut std::io::Cursor::new(&mut jpeg), image::ImageFormat::Jpeg)
            .unwrap();
        let cropped = square_crop_jpeg(&jpeg).unwrap();
        let decoded =
            image::load_from_memory_with_format(&cropped, image::ImageFormat::Jpeg).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (20, 20));
        let center = decoded.to_rgb8().get_pixel(10, 0).0;
        assert!(center[0] > 150, "la bande noire ne doit pas rester en haut : {center:?}");
    }

    #[test]
    fn square_crop_refuses_non_jpeg_data_without_failing() {
        // Si la vignette n'est pas un JPEG décodable, on ne recadre pas, mais on ne doit pas
        // paniquer : `backfill_cover` embarque alors l'image telle quelle (voir `unwrap_or`).
        assert_eq!(square_crop_jpeg(b"pas une image"), None);
    }

    #[test]
    fn embed_cover_is_refused_by_a_file_lofty_cannot_read() {
        // Fichier que lofty ne sait pas lire (voir `audio_files_with_unreadable_tags_are_still_listed`
        // plus haut) : l'embarquement de la pochette doit échouer proprement, pas paniquer.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("casse.mp3");
        fs::write(&path, b"pas un mp3").unwrap();
        assert!(embed_cover(&path, &tiny_jpeg()).is_err());
    }

    /// Frame MPEG-1 Layer III minimale (128 kbps, 44100 Hz, stéréo, sans CRC), répétée pour que
    /// lofty puisse détecter le format et calculer une durée. Pas de son réel : seul l'en-tête
    /// compte pour ce test (embarquement et relecture de la pochette, pas du son).
    fn minimal_mp3(frames: usize) -> Vec<u8> {
        const FRAME_LEN: usize = 417; // floor(144 * 128000 / 44100)
        let mut header = vec![0xFFu8, 0xFB, 0x90, 0x44];
        header.resize(FRAME_LEN, 0);
        header.repeat(frames)
    }

    #[test]
    fn embed_cover_round_trips_on_mp3() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.mp3");
        fs::write(&path, minimal_mp3(20)).unwrap();
        embed_cover(&path, &tiny_jpeg()).expect("l'embarquement doit réussir sur un MP3 valide");
        let reread = read_track(&path).expect("le fichier doit rester lisible après écriture");
        assert!(
            reread.has_cover,
            "la pochette doit être retrouvée à la relecture"
        );
    }

    #[test]
    fn a_file_that_cannot_be_written_keeps_its_cover_in_the_app_folder() {
        // Android : l'appli ne peut pas modifier un morceau qu'elle n'a pas créé. La pochette
        // va dans le dossier des pochettes, et compte pour le morceau (y compris après un scan).
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("copie.mp3");
        fs::write(&path, minimal_mp3(20)).unwrap();
        let mut perms = fs::metadata(&path).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&path, perms).unwrap();
        let track = read_track(&path).unwrap();
        let covers = dir.path().join("covers");
        assert!(!has_kept_cover(&covers, &track.id));
        store_cover(&track, &tiny_jpeg(), &covers).unwrap();
        assert!(has_kept_cover(&covers, &track.id));
        assert!(!read_track(&path).unwrap().has_cover, "le fichier n'a pas été touché");
        assert_eq!(cover_file(&path, &track.id, &covers), Some(covers.join(format!("{}.jpg", track.id))));
        let mut perms = fs::metadata(&path).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        fs::set_permissions(&path, perms).unwrap();
    }

    #[test]
    fn a_video_thumbnail_is_told_apart_from_an_album_cover() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("morceau.mp3");
        fs::write(&path, minimal_mp3(20)).unwrap();
        assert_eq!(cover_is_square(&path), None, "pas encore d'image");
        embed_cover(&path, &tiny_jpeg()).unwrap();
        assert_eq!(cover_is_square(&path), Some(false), "10 × 6 : vignette de vidéo");
        let square = image::RgbImage::from_pixel(8, 8, image::Rgb([10, 20, 30]));
        let mut bytes = Vec::new();
        image::DynamicImage::ImageRgb8(square).write_to(&mut std::io::Cursor::new(&mut bytes), image::ImageFormat::Jpeg).unwrap();
        embed_cover(&path, &bytes).unwrap();
        assert_eq!(cover_is_square(&path), Some(true), "8 × 8 : pochette d'album");
    }

    #[test]
    fn embed_cover_replaces_the_picture_already_there() {
        // Vignette de vidéo intégrée par yt-dlp, puis pochette officielle : une seule image reste,
        // la nouvelle (sinon la première trouvée resterait affichée).
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("video.mp3");
        fs::write(&path, minimal_mp3(20)).unwrap();
        embed_cover(&path, &tiny_jpeg()).unwrap();
        let mut official = tiny_jpeg();
        official.extend_from_slice(b"pochette officielle");
        embed_cover(&path, &official).unwrap();
        let tagged = lofty::read_from_path(&path).unwrap();
        let pictures = tagged.primary_tag().unwrap().pictures();
        assert_eq!(pictures.len(), 1);
        assert_eq!(pictures[0].data(), official.as_slice());
    }

    #[test]
    fn embed_cover_round_trips_on_m4a() {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/dolby-5.1.m4a");
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.m4a");
        fs::copy(&fixture, &path).expect("copie de la fixture M4A");
        embed_cover(&path, &tiny_jpeg()).expect("l'embarquement doit réussir sur un M4A valide");
        let reread = read_track(&path).expect("le fichier doit rester lisible après écriture");
        assert!(
            reread.has_cover,
            "la pochette doit être retrouvée à la relecture"
        );
    }
}
