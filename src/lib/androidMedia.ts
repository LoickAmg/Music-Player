// Pont avec la notification de lecture Android (écran verrouillé, volet de notifications,
// casque Bluetooth). L'activité Android expose `window.AndroidMedia` ; ses commandes
// reviennent par `window.__mpMedia`. Sur ordinateur, le même pont passe par Rust : écran
// verrouillé, volet du volume et touches multimédias de Windows (media_controls.rs).

import { watch } from "vue";
import { api } from "./api";
import type { usePlayerStore } from "@/stores/player";
import { useLyricsStore } from "@/stores/lyrics";

interface AndroidMediaBridge {
  update(json: string): void;
  clear(): void;
  keepScreenOn(on: boolean): void;
  insets?(): string;
  takeOpenedFile?(): string;
  /** Paroles du morceau en cours pour le lecteur de l'écran verrouillé ("" : aucune). */
  lyrics?(json: string): void;
}

interface AndroidUpdateBridge {
  download(url: string, version: string, sha256: string): void;
  openInBrowser(url: string): void;
  backgroundAllowed?(): boolean;
  openBatterySettings?(): void;
}

/** Apparence côté Android : icône de l'écran d'accueil, raccourci avec photo, mode sombre
 *  du système. */
interface AndroidLookBridge {
  systemDark?(): boolean;
  currentIcon?(): string;
  setIcon?(id: string): boolean;
  canPinShortcut?(): boolean;
  pinShortcut?(label: string, path: string): boolean;
}

/** Feuille de partage du système (WhatsApp, Bluetooth, e-mail, Drive…), sur un fichier déjà
 *  exporté par l'appli (archive .mpshare dans le dossier « partages/ »). */
interface AndroidShareBridge {
  share(path: string): boolean;
  shareText?(text: string): boolean;
  /** Service de premier plan (notification) pendant un partage : Android ne coupe pas l'appli. */
  transferNotice?(text: string, percent: number): void;
  /** Même notification, avec son titre (« Recherche de pochettes »…) ; versions récentes. */
  taskNotice?(title: string, text: string, percent: number): void;
  transferDone?(): void;
}

/** Suppression de musique du téléphone, avec l'accord demandé par le système. */
interface AndroidFilesBridge {
  deleteFiles(json: string): boolean;
  openDefaultApps?(): boolean;
}

declare global {
  interface Window {
    AndroidLook?: AndroidLookBridge;
    AndroidShare?: AndroidShareBridge;
    AndroidFiles?: AndroidFilesBridge;
    /** Avis reçus : vérification en arrière-plan par Android (administrateur). */
    AndroidAvis?: { watch(base: string, code: string, notified: number): void; stop(): void };
    /** Proches : messages et demandes signalés appli fermée. */
    AndroidProches?: { watch(base: string, code: string, secret: string, since: number, names: string): void; stop(): void; instant?(on: boolean): void };
    __mpDeleted?: (ok: boolean) => void;
    __mpSystemDark?: (dark: boolean) => void;
    AndroidMedia?: AndroidMediaBridge;
    /** Lecteur plein écran sur l'écran verrouillé (option). */
    AndroidLockScreen?: { available(): boolean; enabled(): boolean; allowed(): boolean; setEnabled(on: boolean): void; openPermission(): void };
    AndroidUpdate?: AndroidUpdateBridge;
    __mpMedia?: (command: string, arg: number) => void;
    __mpUpdate?: (stage: string, value: number | string) => void;
    __mpInsets?: (insets: Partial<Record<"top" | "bottom" | "left" | "right" | "ime", number>>) => void;
    __mpOpenFile?: () => void;
    __mpLibraryChanged?: () => void;
  }
}

/** Marges réelles des barres système et de l'encoche, transmises par l'activité Android
 *  (au démarrage, puis à chaque rotation, pliage ou dépliage) : variables --sa-* utilisées
 *  par --safe-* (style.css). */
let nativeIme = false;

/** Champ en cours de saisie : ramené en vue quand le clavier s'ouvre. */
function keepFocusedVisible() {
  const el = document.activeElement as HTMLElement | null;
  if (!el || !/^(INPUT|TEXTAREA)$/.test(el.tagName) || el.closest("[data-keyboard-aware]")) return;
  requestAnimationFrame(() => el.scrollIntoView({ block: "center", behavior: "smooth" }));
}

/** Navigateurs (et anciennes versions Android) : hauteur du clavier tirée de la zone visible. */
function installKeyboardFallback() {
  const vv = window.visualViewport;
  if (!vv) return;
  const update = () => {
    if (nativeIme) return;
    const hidden = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    document.documentElement.style.setProperty("--sa-ime", `${hidden > 80 ? hidden : 0}px`);
    if (hidden > 80) keepFocusedVisible();
  };
  vv.addEventListener("resize", update);
  vv.addEventListener("scroll", update);
}

export function installInsets() {
  const apply: NonNullable<Window["__mpInsets"]> = (insets) => {
    const root = document.documentElement.style;
    for (const side of ["top", "bottom", "left", "right", "ime"] as const) {
      const v = insets[side];
      if (typeof v === "number" && Number.isFinite(v)) root.setProperty(`--sa-${side}`, `${v}px`);
    }
    if (typeof insets.ime === "number") nativeIme = true;
    keepFocusedVisible();
  };
  window.__mpInsets = apply;
  installKeyboardFallback();
  try {
    const initial = window.AndroidMedia?.insets?.();
    if (initial) apply(JSON.parse(initial));
  } catch {
    // ancienne activité Android : les marges du navigateur (env) s'appliquent seules
  }
}

/** « Ouvrir avec Music Player » (fichier audio venant d'une autre appli) et musique du
 *  téléphone modifiée (téléchargement, copie, suppression). */
export function installAndroidFiles(handlers: { open: (path: string) => void; libraryChanged: () => void }) {
  const take = () => {
    try {
      const path = window.AndroidMedia?.takeOpenedFile?.();
      if (path) handlers.open(path);
    } catch {
      // ancienne activité Android
    }
  };
  window.__mpOpenFile = take;
  window.__mpLibraryChanged = handlers.libraryChanged;
  take(); // fichier reçu au lancement de l'appli
}

/** Lance la feuille de partage d'Android sur un fichier déjà exporté par l'appli ; faux
 *  (ou pas d'effet) ailleurs qu'Android, ou si Android a refusé (rare). */
export function shareFile(path: string): boolean {
  try {
    return window.AndroidShare?.share(path) ?? false;
  } catch {
    return false;
  }
}

/** Feuille de partage d'Android pour un texte (code de partage à envoyer par messagerie) ;
 *  faux ailleurs qu'Android. */
export function shareText(text: string): boolean {
  try {
    return window.AndroidShare?.shareText?.(text) ?? false;
  } catch {
    return false;
  }
}

let noticeShown = false;
let lastNotice = "";

/** Android : notification « partage en cours » (percent : 0 à 100, ou -1 si inconnu), qui
 *  garde l'appli en vie écran éteint ou en arrière-plan. Sans effet ailleurs. */
export function transferNotice(text: string, percent: number, title = "Partage en cours") {
  // Une mise à jour par changement visible (Android limite le rythme des notifications).
  const key = `${percent}|${title}|${text}`;
  if (noticeShown && key === lastNotice) return;
  lastNotice = key;
  try {
    const bridge = window.AndroidShare;
    if (bridge?.taskNotice) bridge.taskNotice(title, text, percent);
    else bridge?.transferNotice?.(text, percent);
    noticeShown = true;
  } catch {
    // ancienne activité Android
  }
}

export function transferNoticeDone() {
  if (!noticeShown) return;
  noticeShown = false;
  lastNotice = "";
  try {
    window.AndroidShare?.transferDone?.();
  } catch {
    // ancienne activité Android
  }
}

/** Tâche longue en cours (partage, recherche de pochettes…), par source. */
export interface BackgroundTask {
  title: string;
  text: string;
  /** 0 à 100, ou -1 si inconnu. */
  percent: number;
}
const tasks = new Map<string, BackgroundTask>();

/**
 * Déclare (ou retire, avec null) la tâche en cours d'une source. Tant qu'il en reste une, la
 * notification Android « tâche en cours » garde l'appli en vie hors de l'écran : sans elle,
 * Android fige l'appli dès qu'on la quitte et la tâche s'arrête (retour du 05/12). La première
 * tâche déclarée est montrée ; « + N autres » quand il y en a plusieurs.
 */
export function backgroundTask(source: string, task: BackgroundTask | null) {
  if (task) tasks.set(source, task);
  else tasks.delete(source);
  const [first, ...others] = [...tasks.values()];
  if (!first) {
    transferNoticeDone();
    return;
  }
  const more = others.length ? ` (+ ${others.length} autre${others.length > 1 ? "s" : ""} tâche${others.length > 1 ? "s" : ""})` : "";
  transferNotice(`${first.text}${more}`, first.percent, first.title);
}

/** Empêche (vrai) ou rend possible (faux) la mise en veille de l'écran du téléphone. */
export function keepScreenOn(on: boolean) {
  try {
    window.AndroidMedia?.keepScreenOn(on);
  } catch {
    // ancienne version de l'activité Android : sans effet
  }
}

type Player = ReturnType<typeof usePlayerStore>;

/** Ordinateur : le morceau part vers Rust, les boutons du système reviennent en événements. */
function desktopBridge(): AndroidMediaBridge {
  void api.onMediaCommand((command, arg) => window.__mpMedia?.(command, arg)).catch(() => {});
  return {
    update: (json) => void api.mediaUpdate(json).catch(() => {}),
    clear: () => void api.mediaClear().catch(() => {}),
    keepScreenOn: () => {},
  };
}

export function installAndroidMedia(player: Player) {
  const bridge = window.AndroidMedia ?? desktopBridge();

  window.__mpMedia = (command, arg) => {
    if (!player.currentTrack) return;
    switch (command) {
      case "play":
        if (player.isPaused) void player.togglePlayPause();
        break;
      case "pause":
        if (!player.isPaused) void player.togglePlayPause();
        break;
      case "toggle":
        void player.togglePlayPause();
        break;
      case "next":
        void player.next();
        break;
      case "previous":
        void player.previous();
        break;
      case "seek":
        void player.seek(arg / 1000);
        break;
      case "seekBy":
        void player.seek(Math.max(0, player.positionAt(performance.now()) + arg / 1000));
        break;
    }
  };

  let coverFor = "";
  let coverPath = "";
  async function publish() {
    const track = player.currentTrack;
    if (!track) {
      bridge!.clear();
      return;
    }
    if (coverFor !== track.id) {
      coverFor = track.id;
      coverPath = "";
      if (track.has_cover) {
        try {
          coverPath = (await api.getCover(track.path, track.id)) ?? "";
        } catch {
          // pas de pochette : la notification s'en passe
        }
      }
    }
    bridge!.update(
      JSON.stringify({
        title: track.title,
        artist: track.artist,
        album: track.album,
        durationMs: Math.round(track.duration_secs * 1000),
        positionMs: Math.round(player.positionAt(performance.now()) * 1000),
        playing: !player.isPaused,
        cover: coverPath,
      }),
    );
  }

  watch(
    () => [player.currentTrack?.id, player.isPaused],
    () => void publish(),
    { immediate: true },
  );
  // Paroles pour le lecteur de l'écran verrouillé (Android) : lignes au moment où elles
  // s'affichent dans l'appli (décalage choisi et avance de 150 ms compris).
  if (typeof bridge.lyrics === "function") {
    const lyricsStore = useLyricsStore();
    watch(
      () => [player.currentTrack?.id, lyricsStore.trackId, lyricsStore.lyrics, lyricsStore.offsetMs] as const,
      ([trackId, lyricsFor, lyrics, offset]) => {
        if (!trackId || lyricsFor !== trackId || !lyrics || lyrics.instrumental) {
          bridge.lyrics!("");
          return;
        }
        const lines = (lyrics.synced ?? []).map((l) => [Math.max(0, l.time_ms - offset - 150), l.text]);
        bridge.lyrics!(JSON.stringify({ lines, plain: lines.length ? "" : (lyrics.plain ?? "") }));
      },
      { immediate: true },
    );
  }
  // Position de la barre de progression de l'écran verrouillé après un saut.
  player.$onAction(({ name, after }) => {
    if (name === "seek") after(() => void publish());
  });
}

/** Android : demande au système d'effacer ces fichiers audio (fenêtre d'accord). Vrai si la
 *  personne a accepté ; null hors Android ou si la demande n'a pas pu être faite. */
export function deleteAudioFiles(paths: string[]): Promise<boolean | null> {
  const bridge = window.AndroidFiles;
  if (!bridge) return Promise.resolve(null);
  return new Promise((resolve) => {
    window.__mpDeleted = (ok) => {
      window.__mpDeleted = undefined;
      resolve(ok);
    };
    let started: boolean;
    try {
      started = bridge.deleteFiles(JSON.stringify(paths));
    } catch {
      started = false;
    }
    if (!started) {
      window.__mpDeleted = undefined;
      resolve(null);
    }
  });
}

/** Android : ouvre les réglages « Applis par défaut » du téléphone ; faux ailleurs. */
export function openDefaultApps(): boolean {
  try {
    return window.AndroidFiles?.openDefaultApps?.() ?? false;
  } catch {
    return false;
  }
}
