// Fine couche typée par-dessus `invoke()` : un point d'entrée unique par commande Rust.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  SavedSend,
  AlignModelStatus,
  DuplicateOutcome,
  FetchAvailability,
  FetchJob,
  FetchJobUpdate,
  FetchWanted,
  LinkPlaylist,
  MediaLink,
  ImmersiveProfiles,
  ImmersiveSettings,
  InitialState,
  Lyrics,
  LyricsCandidate,
  LyricsUpgrade,
  Playlist,
  PlaylistStyle,
  PlaybackStatus,
  QueueView,
  RepeatMode,
  NearbyPeer,
  ScanProgress,
  SearchResult,
  ShareImportResult,
  ShareItem,
  ShareOffer,
  TransferProgress,
  Track,
  UpdateInfo,
} from "./types";

// Android : la vue web ne transmet pas d'octets bruts à l'appli (seulement du texte) ; les
// fichiers importés y partent donc en base64.
const ON_ANDROID = /Android/i.test(navigator.userAgent);

function toBase64(bytes: Uint8Array): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes as BlobPart]));
  });
}

export const api = {
  /** Outils de téléchargement installés sur la machine. */
  fetchAvailability: () => invoke<FetchAvailability>("fetch_availability"),
  /** File de téléchargements enregistrée (reprise au démarrage). */
  fetchJobs: () => invoke<FetchJob[]>("fetch_jobs"),
  /** Ajoute des morceaux à la file ; renvoie leurs identifiants de tâche. */
  fetchEnqueue: (wanted: FetchWanted[]) => invoke<string[]>("fetch_enqueue", { wanted }),
  /** Arrête une tâche (en attente ou en cours). */
  fetchCancel: (id: string) => invoke<void>("fetch_cancel", { id }),
  /** Recherche de la page Télécharger : résultats à choisir, rien n'est téléchargé. */
  fetchSearch: (query: string) => invoke<SearchResult[]>("fetch_search", { query }),
  /** Lit une playlist, un album ou un morceau Spotify depuis son lien (PC avec spotDL). */
  fetchReadLink: (url: string) => invoke<LinkPlaylist>("fetch_read_link", { url }),
  fetchReadMediaLink: (url: string) => invoke<MediaLink>("fetch_read_media_link", { url }),
  /** Retire les tâches terminées, échouées ou arrêtées ; renvoie leur nombre. */
  fetchClearFinished: () => invoke<number>("fetch_clear_finished"),
  pickLibraryFolder: () => invoke<string | null>("pick_library_folder"),
  scanLibrary: (root: string) => invoke<Track[]>("scan_library", { root }),
  /** Recherche une pochette pour les morceaux donnés, parmi ceux qui n'en ont pas (#25). Renvoie le nombre trouvé. */
  backfillMissingCovers: (trackIds: string[]) => invoke<number>("backfill_missing_covers", { trackIds }),
  /** Nouvelle recherche de pochette pour un morceau (l'ancienne est remise si rien n'est trouvé). */
  refetchCover: (trackId: string) => invoke<Track>("refetch_cover", { trackId }),
  getLibrary: () => invoke<Track[]>("get_library"),
  openAudioFile: (path: string) => invoke<Track | null>("open_audio_file", { path }),
  getCover: (path: string, trackId: string) => invoke<string | null>("get_cover", { path, trackId }),
  getLyrics: (trackId: string, allowOnline: boolean, refresh = false) =>
    invoke<Lyrics | null>("get_lyrics", { trackId, allowOnline, refresh }),
  /** Recherche en arrière-plan d'une version synchronisée (paroles affichées sans minutage). */
  upgradeLyrics: (trackId: string, force = false) => invoke<LyricsUpgrade>("upgrade_lyrics", { trackId, force }),
  alignmentModelStatus: () => invoke<AlignModelStatus>("alignment_model_status"),
  installAlignmentModel: () => invoke<void>("install_alignment_model"),
  removeAlignmentModel: () => invoke<void>("remove_alignment_model"),
  /** Synchronisation automatique (reconnaissance vocale locale) des paroles sans minutage. */
  alignLyrics: (trackId: string) => invoke<Lyrics | null>("align_lyrics", { trackId }),
  /** Arrête la synchronisation en cours (le morceau affiché a changé). */
  cancelAlign: () => invoke<void>("cancel_align"),
  lyricsQuery: (trackId: string) => invoke<string>("lyrics_query", { trackId }),
  searchLyrics: (trackId: string, query: string) =>
    invoke<LyricsCandidate[]>("search_lyrics", { trackId, query }),
  chooseLyrics: (trackId: string, lyricsId: number) => invoke<Lyrics>("choose_lyrics", { trackId, lyricsId }),
  dismissLyrics: (trackId: string) => invoke<void>("dismiss_lyrics", { trackId }),

  playQueue: (trackIds: string[], startId?: string | null) =>
    invoke<Track | null>("play_queue", { trackIds, startId: startId ?? null }),
  playTrackNow: (trackId: string) => invoke<Track | null>("play_track_now", { trackId }),
  togglePlayPause: () => invoke<boolean>("toggle_play_pause"),
  nextTrack: () => invoke<Track | null>("next_track"),
  previousTrack: () => invoke<Track | null>("previous_track"),
  seek: (positionSecs: number) => invoke<void>("seek", { positionSecs }),
  setVolume: (volume: number) => invoke<void>("set_volume", { volume }),
  setShuffle: (on: boolean) => invoke<void>("set_shuffle", { on }),
  setRepeat: (mode: RepeatMode) => invoke<void>("set_repeat", { mode }),
  removeFromQueue: (index: number) => invoke<void>("remove_from_queue", { index }),
  /** Journal d'écoute complet (rétrospective). */
  stopPlayback: () => invoke<void>("stop_playback"),
  shareImage: async (png: Uint8Array, name: string) => invoke<string>("share_image", { png: await toBase64(png), name }),
  getListens: () => invoke<import("./recap").Listen[]>("get_listens"),
  /** Enregistre une image (carte de la rétrospective) dans Images ; renvoie son chemin. */
  saveImage: async (png: Uint8Array, name: string) => invoke<string>("save_image", { png: await toBase64(png), name }),
  /** Icône des raccourcis Windows (menu Démarrer, Bureau, barre des tâches) ; PNG absent = d'origine. */
  syncAppIcon: async (png: Uint8Array | null, force = false) =>
    invoke<number | null>("sync_app_icon", { png: png ? await toBase64(png) : null, force }),
  /** Renvoie la piste lancée si rien ne jouait, sinon null. */
  queuePlayNext: (trackIds: string[]) => invoke<Track | null>("queue_play_next", { trackIds }),
  queueAppend: (trackIds: string[]) => invoke<Track | null>("queue_append", { trackIds }),
  getQueue: () => invoke<QueueView>("get_queue"),
  getPlaybackStatus: () => invoke<PlaybackStatus>("get_playback_status"),
  pollAutoAdvance: () => invoke<Track | null>("poll_auto_advance"),

  listPlaylists: () => invoke<Playlist[]>("list_playlists"),
  createPlaylist: (name: string, theme?: string) => invoke<string>("create_playlist", { name, theme: theme ?? null }),
  setPlaylistTheme: (id: string, theme: string) => invoke<void>("set_playlist_theme", { id, theme }),
  setPlaylistStyle: (id: string, style: PlaylistStyle | null) => invoke<void>("set_playlist_style", { id, style }),
  setAppearance: (value: unknown) => invoke<void>("set_appearance", { value }),
  /** Envoie un fichier importé tel quel (sans passer par du JSON) ; renvoie son nom. */
  importAsset: async (kind: "font" | "image", ext: string, bytes: Uint8Array) =>
    ON_ANDROID
      ? invoke<string>("import_asset", { kind, ext, data: await toBase64(bytes) })
      : invoke<string>("import_asset", bytes, { headers: { "x-kind": kind, "x-ext": ext } }),
  deleteAsset: (name: string) => invoke<void>("delete_asset", { name }),
  /** Contenu d'un fichier importé (base64), pour le joindre à un paquet de thème. */
  readAsset: (name: string) => invoke<string>("read_asset", { name }),
  /** Forme d'onde d'un morceau (160 barres de 0 à 255), calculée une fois puis gardée. */
  trackWaveform: (trackId: string) => invoke<number[]>("track_waveform", { trackId }),
  /** Sorties audio du système et celle choisie (ordinateur). */
  listOutputDevices: () => invoke<{ devices: string[]; chosen: string | null }>("list_output_devices"),
  /** Change de sortie audio (null : celle du système) ; le morceau reprend au même endroit. */
  setOutputDevice: (name: string | null) => invoke<void>("set_output_device", { name }),
  deletePlaylist: (id: string) => invoke<void>("delete_playlist", { id }),
  renamePlaylist: (id: string, name: string) => invoke<void>("rename_playlist", { id, name }),
  addToPlaylist: (playlistId: string, trackId: string) =>
    invoke<void>("add_to_playlist", { playlistId, trackId }),
  addTracksToPlaylist: (playlistId: string, trackIds: string[]) =>
    invoke<number>("add_tracks_to_playlist", { playlistId, trackIds }),
  removeFromPlaylist: (playlistId: string, trackId: string) =>
    invoke<void>("remove_from_playlist", { playlistId, trackId }),
  moveTrackInPlaylist: (playlistId: string, from: number, to: number) =>
    invoke<void>("move_track_in_playlist", { playlistId, from, to }),

  setEqGains: (gains: number[]) => invoke<void>("set_eq_gains", { gains }),
  getEqGains: () => invoke<number[]>("get_eq_gains"),

  getImmersive: () => invoke<ImmersiveProfiles>("get_immersive"),
  setImmersive: (settings: ImmersiveSettings) => invoke<ImmersiveProfiles>("set_immersive", { settings }),
  /** Ambiance propre à une playlist ; null : elle suit les réglages globaux. */
  setPlaylistImmersive: (playlistId: string, settings: ImmersiveSettings | null) =>
    invoke<ImmersiveProfiles>("set_playlist_immersive", { playlistId, settings }),
  /** Playlist d'où vient la lecture lancée (null : ailleurs). */
  setImmersiveContext: (playlistId: string | null) => invoke<ImmersiveProfiles>("set_immersive_context", { playlistId }),
  setImmersiveBypass: (on: boolean) => invoke<void>("set_immersive_bypass", { on }),
  setImmersiveLite: (on: boolean) => invoke<void>("set_immersive_lite", { on }),

  /** Inverse l'état « aimé » d'un morceau ; renvoie le nouvel état. */
  toggleFavorite: (trackId: string) => invoke<boolean>("toggle_favorite", { trackId }),
  listFavorites: () => invoke<string[]>("list_favorites"),
  /** Aime plusieurs morceaux d'un coup ; renvoie le nombre ajouté. */
  addFavorites: (trackIds: string[]) => invoke<number>("add_favorites", { trackIds }),
  /** Sauvegarde (.mpsave) : enregistrée (chemin, null si annulé), lue, écoute fusionnée. */
  saveBackup: (json: string, name: string) => invoke<string | null>("save_backup", { json, name }),
  /** Paquet de thème complet (.mptheme) : « Enregistrer sous » ou feuille de partage (Android). */
  saveThemePack: (json: string, name: string) => invoke<string | null>("save_theme_pack", { json, name }),
  readBackup: (path: string) => invoke<string>("read_backup", { path }),
  importListens: (listens: import("./recap").Listen[]) => invoke<number>("import_listens", { listens }),
  /** Visualiseur : spectre du son joué (32 bandes, 0 à 255 ; vide en pause). */
  getSpectrum: () => invoke<number[]>("get_spectrum"),
  /** Morceau affiché par Windows (écran verrouillé, volet du volume) ; sans effet ailleurs. */
  mediaUpdate: (info: string) => invoke<void>("media_update", { info: JSON.parse(info) }),
  mediaClear: () => invoke<void>("media_clear"),
  /** Boutons multimédias du système (Windows) : même forme que les commandes d'Android. */
  onMediaCommand: (handler: (command: string, arg: number) => void): Promise<UnlistenFn> =>
    listen<{ command: string; arg: number }>("media-command", (e) => handler(e.payload.command, e.payload.arg)),
  /** Fichier audio reçu au lancement (« Ouvrir avec »), une seule fois. */
  takeOpenedFile: () => invoke<string | null>("take_opened_file"),
  /** Windows : inscrit l'appli comme lecteur possible et ouvre « Applications par défaut ». */
  makeDefaultPlayer: () => invoke<void>("make_default_player"),
  /** Retire les doublons choisis (corbeille sur ordinateur) ; playlists et favoris suivent la copie gardée. */
  removeDuplicates: (groups: { keep: string; remove: string[] }[]) =>
    invoke<DuplicateOutcome>("remove_duplicates", { groups }),

  /** Chemin créé, ou `null` si la boîte de dialogue a été annulée (ordinateur). */
  exportTrack: (trackId: string) => invoke<string | null>("export_track", { trackId }),
  exportPlaylist: (playlistId: string) => invoke<string | null>("export_playlist", { playlistId }),
  pickShareFile: () => invoke<string | null>("pick_share_file"),
  importShareBundle: (path: string) => invoke<ShareImportResult>("import_share_bundle", { path }),

  /** Visible des appareils voisins (même réseau) sous ce nom, prêt à recevoir. */
  nearbyStart: (name: string, code: string | null) => invoke<void>("nearby_start", { name, code }),
  nearbyStop: () => invoke<void>("nearby_stop"),
  nearbyScan: () => invoke<NearbyPeer[]>("nearby_scan"),
  nearbyAnswer: (id: string, accept: boolean) => invoke<void>("nearby_answer", { id, accept }),
  nearbySend: (peer: NearbyPeer, item: ShareItem, from: string, transferId: string) =>
    invoke<void>("nearby_send", { peer, item, from, transferId }),
  defaultRelay: () => invoke<string | null>("default_relay"),
  /** Réserve une salle sur le relais ; renvoie le code à transmettre au destinataire. */
  remoteSendStart: (item: ShareItem, from: string, relay: string | null, transferId: string) =>
    invoke<{ code: string }>("remote_send_start", { item, from, relay, transferId }),
  remoteReceive: (code: string, relay: string | null, transferId: string, patient = false) =>
    invoke<ShareImportResult>("remote_receive", { code, relay, transferId, patient }),
  /** Sons demandés depuis une discussion : envoyés avec le code choisi par le destinataire. */
  remoteSendTracks: (request: { trackIds: string[]; name: string; code: string; who: string | null }, from: string, relay: string | null, transferId: string) =>
    invoke<{ code: string }>("remote_send_tracks", { request, from, relay, transferId }),
  newShareCode: () => invoke<string>("new_share_code"),
  /** Envois par code interrompus (appli fermée en route), à reprendre avec le même code. */
  pendingRemoteSends: () => invoke<SavedSend[]>("pending_remote_sends"),
  resumeRemoteSend: (id: string, from: string, relay: string | null, transferId: string) =>
    invoke<{ code: string }>("resume_remote_send", { id, from, relay, transferId }),
  forgetRemoteSend: (id: string) => invoke<void>("forget_remote_send", { id }),
  transferCancel: (id: string) => invoke<void>("transfer_cancel", { id }),
  /** Morceaux reçus rangés dans le dossier visible au démarrage : [ancien id, nouveau]. */
  takeMovedTracks: () => invoke<[string, string][]>("take_moved_tracks"),
  /** Identifiant de cet appareil (celui annoncé aux voisins du Wi-Fi). */
  deviceIdentity: () => invoke<string>("device_identity"),
  /** Colis (son joint à un message) : archive préparée, lue et écrite par morceaux (base64). */
  parcelPrepare: (trackId: string) => invoke<{ name: string; size: number }>("parcel_prepare", { trackId }),
  parcelRead: (name: string, offset: number, len: number) => invoke<string>("parcel_read", { name, offset, len }),
  parcelWrite: (name: string, data: string, append: boolean) => invoke<number>("parcel_write", { name, data, append }),
  parcelImport: (name: string) => invoke<ShareImportResult>("parcel_import", { name }),
  parcelForget: (name: string) => invoke<void>("parcel_forget", { name }),

  getInitialState: () => invoke<InitialState>("get_initial_state"),
  saveSession: () => invoke<void>("save_session"),

  checkUpdate: () => invoke<UpdateInfo | null>("check_update"),
  installUpdate: () => invoke<void>("install_update"),
};

/** Partage : avancement des transferts, envois proposés par un voisin, archives importées. */
export async function onShareEvents(handlers: {
  progress: (p: TransferProgress) => void;
  offer: (id: string, offer: ShareOffer) => void;
  received: (result: ShareImportResult) => void;
  /** Sauvegarde reçue d'un autre appareil (contenu du .mpsave). */
  backup: (content: string) => void;
}): Promise<UnlistenFn> {
  try {
    const offs = await Promise.all([
      listen<TransferProgress>("share-progress", (e) => handlers.progress(e.payload)),
      listen<{ id: string; offer: ShareOffer }>("nearby-offer", (e) => handlers.offer(e.payload.id, e.payload.offer)),
      listen<ShareImportResult>("share-received", (e) => handlers.received(e.payload)),
      listen<string>("backup-received", (e) => handlers.backup(e.payload)),
    ]);
    return () => offs.forEach((off) => off());
  } catch {
    return () => {};
  }
}

/** Avancement de la synchronisation automatique et du téléchargement de son modèle. */
export async function onAlignEvents(handlers: {
  progress: (trackId: string, fraction: number) => void;
  model: (done: number, total: number) => void;
}): Promise<UnlistenFn> {
  try {
    const off1 = await listen<{ track_id: string; fraction: number }>("align-progress", (e) =>
      handlers.progress(e.payload.track_id, e.payload.fraction),
    );
    const off2 = await listen<{ done: number; total: number }>("align-model-progress", (e) =>
      handlers.model(e.payload.done, e.payload.total),
    );
    return () => {
      off1();
      off2();
    };
  } catch {
    return () => {};
  }
}

/** Avancement de la recherche de pochettes manquantes (#25). */
export async function onCoverBackfillProgress(
  handler: (p: { done: number; total: number; found: number }) => void,
): Promise<UnlistenFn> {
  try {
    return await listen<{ done: number; total: number; found: number }>("cover-backfill-progress", (e) => handler(e.payload));
  } catch {
    return () => {};
  }
}

/** Abonnements aux événements du scan (sans effet dans le mode démo du navigateur). */
export async function onScanEvents(handlers: {
  progress: (p: ScanProgress) => void;
  updated: (tracks: Track[]) => void;
}): Promise<UnlistenFn> {
  try {
    const off1 = await listen<ScanProgress>("scan-progress", (e) => handlers.progress(e.payload));
    const off2 = await listen<Track[]>("library-updated", (e) => handlers.updated(e.payload));
    return () => {
      off1();
      off2();
    };
  } catch {
    return () => {};
  }
}

/** Abonnements à la file de téléchargements (sans effet dans le mode démo du navigateur). */
export async function onFetchEvents(handlers: {
  queue: (jobs: FetchJob[]) => void;
  job: (update: FetchJobUpdate) => void;
  error: (message: string) => void;
  /** Avancement d'une tâche : part téléchargée (0 à 1), ou null si l'outil ne la donne pas. */
  progress?: (update: { id: string; part: number | null }) => void;
}): Promise<UnlistenFn> {
  const offs: UnlistenFn[] = [];
  try {
    offs.push(await listen<FetchJob[]>("fetch-queue-updated", (e) => handlers.queue(e.payload)));
    offs.push(await listen<FetchJobUpdate>("fetch-job-updated", (e) => handlers.job(e.payload)));
    offs.push(await listen<string>("fetch-error", (e) => handlers.error(e.payload)));
    const progress = handlers.progress;
    if (progress) offs.push(await listen<{ id: string; part: number | null }>("fetch-job-progress", (e) => progress(e.payload)));
  } catch {
    // Mode démo : pas d'événements.
  }
  return () => {
    for (const off of offs.splice(0)) off();
  };
}
