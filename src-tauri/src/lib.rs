pub mod align;
pub mod appearance;
pub mod artwork;
pub mod audio;
pub mod commands;
pub mod dolby;
pub mod default_app;
pub mod duplicates;
pub mod eq;
pub mod favorites;
pub mod immersive;
pub mod ffmpeg;
pub mod library;
pub mod media_controls;
pub mod listening;
pub mod lyrics;
pub mod nearby;
pub mod opus;
pub mod bounded;
pub mod fetch;
pub mod playlists;
pub mod power;
pub mod queue;
pub mod remote;
pub mod sealed;
pub mod sending;
pub mod session;
pub mod sharing;
pub mod spectrum;
pub mod transfer;
pub mod shortcut_icon;
pub mod state;
pub mod updater;
pub mod waveform;

use crate::state::Locked;
use state::AppState;
use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Une seule fenêtre : un fichier ouvert depuis l'Explorateur arrive dans celle qui tourne.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        if let Some(path) = default_app::file_from_args(&argv) {
            let _ = app.emit("open-file", path);
        }
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }));
    let builder = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init());
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    builder
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("music-player"));
            std::fs::create_dir_all(&data_dir).ok();
            #[cfg(desktop)]
            default_app::set_pending(default_app::file_from_args(&std::env::args().collect::<Vec<_>>()));

            let mut state = AppState::new(data_dir.clone());
            state.music_dir = sharing::public_music_dir(app.path().audio_dir().ok());
            // Téléphone : yt-dlp est rangé dans les données de l'appli (fetch/ytdlp_zip.rs).
            fetch::android::set_data_dir(&data_dir);
            let library_root = commands::restore_state(&state, &data_dir);
            // Morceaux reçus avant la 0.5.16, cachés dans le dossier privé : rangés dans le
            // dossier visible, avant le scan qui les y retrouvera.
            sharing::remember_moved(sharing::move_received(&state));
            app.manage(state);
            // Écran verrouillé et touches multimédias (Windows).
            let system_media = media_controls::SystemMedia::default();
            if let Some(window) = app.get_webview_window("main") {
                system_media.attach(app.handle(), &window);
            }
            app.manage(system_media);

            // Moteur de téléchargement : file enregistrée, reprise des morceaux restés en attente.
            let (fetch_runtime, fetch_problem) = fetch::commands::FetchRuntime::open(&data_dir);
            if let Some(problem) = fetch_problem {
                eprintln!("{problem}");
            }
            let fetch_runtime = std::sync::Arc::new(fetch_runtime);
            app.manage(std::sync::Arc::clone(&fetch_runtime));
            fetch::commands::start_worker(app.handle().clone(), fetch_runtime);

            // La bibliothèque s'affiche aussitôt depuis le cache ; le rescan (nouveaux
            // fichiers, étiquettes modifiées) se fait en arrière-plan.
            if let Some(root) = library_root {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    let _ = commands::run_scan(&handle, &root);
                });
            }

            // Enchaînement des morceaux côté Rust : continue écran éteint (Android), quand
            // l'interface est en veille. L'interface est prévenue par un événement.
            let handle = app.handle().clone();
            // Écoute laissée en cours à la dernière fermeture : enregistrée maintenant.
            listening::recover_pending(&data_dir);
            let mut tracker = listening::Tracker::default();
            let mut ticks: u32 = 0;
            let mut keep_awake = power::KeepAwake::default();
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_millis(300));
                let state = handle.state::<AppState>();
                // Journal d'écoute (rétrospective du mois et de l'année) : temps réellement écouté.
                {
                    let status = state.audio.status();
                    let playing = status.current_path.is_some() && !status.is_paused && !status.finished;
                    keep_awake.set(playing);
                    // Rien de chargé : pas de recherche dans la bibliothèque 3 fois par seconde.
                    let current = status.current_path.as_ref().and_then(|_| state.queue.locked().current().cloned()).and_then(|id| state.find_track(&id));
                    let shown = current.as_ref();
                    if let Some(done) = tracker.tick(shown, playing) {
                        let _ = listening::record(&state.data_dir, &done);
                        listening::save_pending(&state.data_dir, None);
                    }
                    ticks = ticks.wrapping_add(1);
                    if ticks.is_multiple_of(50) && playing {
                        listening::save_pending(&state.data_dir, tracker.current());
                    }
                }
                match commands::auto_advance(&state) {
                    Some(Ok(track)) => {
                        let _ = handle.emit("track-changed", track);
                    }
                    Some(Err(e)) => {
                        let _ = handle.emit("playback-error", e);
                    }
                    None => {}
                }
            });

            // Sauvegarde la session quand la fenêtre principale se ferme,
            // pour retrouver piste/position/volume/EQ au prochain lancement.
            if let Some(window) = app.get_webview_window("main") {
                let app_handle = app.handle().clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { .. } = event {
                        let state = app_handle.state::<AppState>();
                        let state_ref: tauri::State<AppState> = state;
                        let _ = commands::persist_session(&state_ref);
                    }
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::pick_library_folder,
            commands::scan_library,
            commands::backfill_missing_covers,
            commands::refetch_cover,
            fetch::commands::fetch_availability,
            fetch::commands::fetch_search,
            fetch::commands::fetch_jobs,
            fetch::commands::fetch_enqueue,
            fetch::commands::fetch_cancel,
            fetch::commands::fetch_clear_finished,
            fetch::link::fetch_read_link,
            fetch::link::fetch_read_media_link,
            commands::get_library,
            commands::open_audio_file,
            commands::get_cover,
            commands::get_lyrics,
            commands::upgrade_lyrics,
            commands::alignment_model_status,
            commands::install_alignment_model,
            commands::remove_alignment_model,
            commands::align_lyrics,
            commands::cancel_align,
            commands::lyrics_query,
            commands::search_lyrics,
            commands::choose_lyrics,
            commands::dismiss_lyrics,
            commands::play_queue,
            commands::play_track_now,
            commands::toggle_play_pause,
            commands::next_track,
            commands::previous_track,
            commands::seek,
            commands::stop_playback,
            commands::share_image,
            commands::set_volume,
            commands::set_shuffle,
            commands::set_repeat,
            commands::sync_app_icon,
            commands::get_listens,
            commands::save_image,
            commands::queue_play_next,
            commands::queue_append,
            commands::remove_from_queue,
            commands::get_queue,
            commands::get_playback_status,
            commands::poll_auto_advance,
            commands::list_playlists,
            commands::create_playlist,
            commands::delete_playlist,
            commands::rename_playlist,
            commands::set_playlist_theme,
            commands::set_playlist_style,
            commands::set_appearance,
            commands::import_asset,
            commands::delete_asset,
            commands::read_asset,
            commands::track_waveform,
            commands::list_output_devices,
            commands::set_output_device,
            commands::add_to_playlist,
            commands::add_tracks_to_playlist,
            commands::remove_from_playlist,
            commands::move_track_in_playlist,
            commands::set_eq_gains,
            commands::get_eq_gains,
            commands::get_immersive,
            commands::set_immersive,
            commands::set_playlist_immersive,
            commands::set_immersive_context,
            commands::set_immersive_bypass,
            commands::set_immersive_lite,
            commands::get_initial_state,
            commands::save_session,
            commands::toggle_favorite,
            commands::add_favorites,
            commands::remove_duplicates,
            commands::take_opened_file,
            commands::save_backup,
            commands::save_theme_pack,
            commands::read_backup,
            commands::import_listens,
            commands::get_spectrum,
            media_controls::media_update,
            media_controls::media_clear,
            commands::make_default_player,
            commands::list_favorites,
            commands::export_track,
            commands::export_playlist,
            commands::pick_share_file,
            commands::import_share_bundle,
            commands::nearby_start,
            commands::nearby_stop,
            commands::nearby_scan,
            commands::nearby_answer,
            commands::nearby_send,
            commands::default_relay,
            commands::remote_send_start,
            commands::remote_receive,
            commands::remote_send_tracks,
            commands::new_share_code,
            commands::pending_remote_sends,
            commands::resume_remote_send,
            commands::forget_remote_send,
            commands::transfer_cancel,
            commands::take_moved_tracks,
            commands::device_identity,
            commands::parcel_prepare,
            commands::parcel_read,
            commands::parcel_write,
            commands::parcel_import,
            commands::parcel_forget,
            updater::check_update,
            updater::install_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
