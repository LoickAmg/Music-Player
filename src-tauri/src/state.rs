//! État partagé de l'application, géré par Tauri (`app.manage(...)`) et
//! accessible depuis chaque commande via `tauri::State<AppState>`.

use crate::audio::AudioHandle;
use crate::eq::{new_eq_gains, EqGains};
use crate::favorites::FavoritesStore;
use crate::library::Track;
use crate::playlists::PlaylistStore;
use crate::queue::Queue;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, MutexGuard, PoisonError};

/// Prend un verrou même si un autre fil a planté en le tenant : les données restent utilisables,
/// et une erreur isolée ne fait pas tomber toute l'application en chaîne.
pub trait Locked<T> {
    fn locked(&self) -> MutexGuard<'_, T>;
}

impl<T> Locked<T> for Mutex<T> {
    fn locked(&self) -> MutexGuard<'_, T> {
        self.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

pub struct AppState {
    pub audio: AudioHandle,
    pub queue: Mutex<Queue>,
    pub library: Mutex<Vec<Track>>,
    pub library_root: Mutex<Option<String>>,
    /// Vrai pendant un scan (au démarrage ou demandé) : évite deux scans simultanés.
    pub scanning: AtomicBool,
    /// Vrai pendant une recherche de pochettes manquantes (#25) : évite deux passages
    /// simultanés (et le scan, en même temps, sur les mêmes fichiers).
    pub backfilling_covers: AtomicBool,
    pub playlists: Mutex<PlaylistStore>,
    pub favorites: Mutex<FavoritesStore>,
    pub eq_gains: EqGains,
    /// Mode immersif : réglages globaux, par playlist, et playlist de la lecture en cours.
    pub immersive: Mutex<crate::immersive::ImmersiveProfiles>,
    pub volume: Mutex<f32>,
    /// Position (s) où reprendre le morceau en cours quand aucun n'est encore chargé dans le
    /// moteur : celle de la dernière session au démarrage, ou un saut demandé avant lecture.
    pub resume_at: Mutex<f64>,
    /// Dossier de données de l'app, où vivent `playlists.json`, `session.json`,
    /// `library.json` et les caches de pochettes et de paroles.
    pub data_dir: PathBuf,
    /// Dossier « Musique » de l'appareil, visible des autres applis : les morceaux reçus y
    /// sont rangés (voir `sharing::received_dir`). Inconnu : dossier privé de l'appli.
    pub music_dir: Option<PathBuf>,
}

impl AppState {
    pub fn new(data_dir: PathBuf) -> Self {
        let eq_gains = new_eq_gains([0.0; crate::eq::BANDS]);
        // En test, moteur muet : pas de sortie son ouverte pour chaque état créé.
        #[cfg(not(test))]
        let audio = AudioHandle::spawn(eq_gains.clone());
        #[cfg(test)]
        let audio = AudioHandle::silent();
        Self {
            audio,
            queue: Mutex::new(Queue::new()),
            library: Mutex::new(Vec::new()),
            library_root: Mutex::new(None),
            scanning: AtomicBool::new(false),
            backfilling_covers: AtomicBool::new(false),
            playlists: Mutex::new(PlaylistStore::default()),
            favorites: Mutex::new(FavoritesStore::default()),
            eq_gains,
            immersive: Mutex::new(crate::immersive::ImmersiveProfiles::default()),
            volume: Mutex::new(1.0),
            resume_at: Mutex::new(0.0),
            data_dir,
            music_dir: None,
        }
    }

    pub fn playlists_path(&self) -> PathBuf {
        self.data_dir.join("playlists.json")
    }

    pub fn favorites_path(&self) -> PathBuf {
        self.data_dir.join("favorites.json")
    }

    pub fn session_path(&self) -> PathBuf {
        self.data_dir.join("session.json")
    }

    pub fn library_cache_path(&self) -> PathBuf {
        self.data_dir.join("library.json")
    }

    pub fn covers_dir(&self) -> PathBuf {
        self.data_dir.join("covers")
    }

    pub fn app_icon_dir(&self) -> PathBuf {
        crate::shortcut_icon::icons_dir(&self.data_dir)
    }

    pub fn lyrics_dir(&self) -> PathBuf {
        self.data_dir.join("lyrics")
    }

    pub fn find_track(&self, id: &str) -> Option<Track> {
        self.library
            .locked()
            .iter()
            .find(|t| t.id == id)
            .cloned()
    }
}
