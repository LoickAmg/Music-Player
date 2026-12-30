<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, provide, ref, watch } from "vue";
import { listen } from "@tauri-apps/api/event";
import { api, onAlignEvents, onScanEvents, onShareEvents } from "@/lib/api";
import { shareSummary } from "@/lib/shareSummary";
import { installAndroidFiles, installAndroidMedia, installInsets } from "@/lib/androidMedia";
import { nudgeClock, setClockRunning } from "@/lib/clock";
import type { Track } from "@/lib/types";
import { restoreIconSize } from "@/lib/profileIcon";
import { SCROLLER } from "@/lib/virtual";
import { useAmbienceStore } from "@/stores/ambience";
import { useAppearanceStore } from "@/stores/appearance";
import { useEqStore } from "@/stores/eq";
import { useImmersiveStore } from "@/stores/immersive";
import { lite } from "@/lib/perf";
import { useFavoritesStore } from "@/stores/favorites";
import { useLibraryStore } from "@/stores/library";
import { useLyricsStore } from "@/stores/lyrics";
import { usePlayerStore } from "@/stores/player";
import { usePlaylistsStore } from "@/stores/playlists";
import { useActivityStore } from "@/stores/activity";
import { useCoversStore } from "@/stores/covers";
import { useShareStore } from "@/stores/share";
import { useUiStore } from "@/stores/ui";
import { useUpdaterStore } from "@/stores/updater";
import AppBackdrop from "@/components/AppBackdrop.vue";
import Icon from "@/components/Icon.vue";
import MobileBar from "@/components/MobileBar.vue";
import MobileTop from "@/components/MobileTop.vue";
import NowPlaying from "@/components/NowPlaying.vue";
import AddToPlaylists from "@/components/AddToPlaylists.vue";
import SelectionBar from "@/components/SelectionBar.vue";
import { useBaladeurStore } from "@/stores/baladeur";
import LyricsSearch from "@/components/LyricsSearch.vue";
import LyricsShare from "@/components/LyricsShare.vue";
import DevicesNotice from "@/components/DevicesNotice.vue";
import { setBanner } from "@/lib/alerts";
import PlaylistDialog from "@/components/PlaylistDialog.vue";
import PlayerBar from "@/components/PlayerBar.vue";
import ShareActivity from "@/components/ShareActivity.vue";
import ShareDialog from "@/components/ShareDialog.vue";
import FeedbackDialog from "@/components/FeedbackDialog.vue";
import FriendChat from "@/components/FriendChat.vue";
import SidePanel from "@/components/SidePanel.vue";
import Sidebar from "@/components/Sidebar.vue";
import LibraryNav from "@/components/LibraryNav.vue";
import TrackMenu from "@/components/TrackMenu.vue";
import TrackPicker from "@/components/TrackPicker.vue";
import UpdateDialog from "@/components/UpdateDialog.vue";
import WhatsNew from "@/components/WhatsNew.vue";
import { notesFromReleaseBody, SEEN_KEY, unseenReleases } from "@/lib/whatsNew";
import AlbumDetail from "@/views/AlbumDetail.vue";
import AlbumsView from "@/views/AlbumsView.vue";
import ArtistsView from "@/views/ArtistsView.vue";
import FavoritesView from "@/views/FavoritesView.vue";
import { useAvisStore } from "@/stores/avis";
import { useFriendsStore } from "@/stores/friends";
import { parseLink, useSyncStore } from "@/stores/sync";
import PlaylistView from "@/views/PlaylistView.vue";
import PlaylistsView from "@/views/PlaylistsView.vue";
import RecentView from "@/views/RecentView.vue";
import SearchView from "@/views/SearchView.vue";
import SongsView from "@/views/SongsView.vue";

// Écrans ouverts plus rarement : chargés à leur première ouverture (fichiers séparés), pour un
// démarrage plus léger. Les écrans d'usage courant (accueil, morceaux, albums, artistes,
// playlists, recherche) restent chargés tout de suite.
const ProfileView = defineAsyncComponent(() => import("@/views/ProfileView.vue"));
const DevicesView = defineAsyncComponent(() => import("@/views/DevicesView.vue"));
const SharedView = defineAsyncComponent(() => import("@/views/SharedView.vue"));
const VoicesView = defineAsyncComponent(() => import("@/views/VoicesView.vue"));
const DuplicatesView = defineAsyncComponent(() => import("@/views/DuplicatesView.vue"));
const FriendsView = defineAsyncComponent(() => import("@/views/FriendsView.vue"));
const SpotifyImportView = defineAsyncComponent(() => import("@/views/SpotifyImportView.vue"));
const DownloadView = defineAsyncComponent(() => import("@/views/DownloadView.vue"));
const AvisView = defineAsyncComponent(() => import("@/views/AvisView.vue"));
const SettingsView = defineAsyncComponent(() => import("@/views/SettingsView.vue"));
const AppearanceView = defineAsyncComponent(() => import("@/views/AppearanceView.vue"));
const StatsView = defineAsyncComponent(() => import("@/views/StatsView.vue"));
const ActivityView = defineAsyncComponent(() => import("@/views/ActivityView.vue"));
const Baladeur = defineAsyncComponent(() => import("@/components/Baladeur.vue"));

const library = useLibraryStore();
const player = usePlayerStore();
const playlists = usePlaylistsStore();
const favorites = useFavoritesStore();
const friends = useFriendsStore();
const sync = useSyncStore();
const share = useShareStore();
const eq = useEqStore();
const immersive = useImmersiveStore();
// Mode léger : réverbération allégée (moitié moins de filtres).
watch(lite, (on) => void api.setImmersiveLite(on).catch(() => undefined), { immediate: true });
const appearance = useAppearanceStore();
const ui = useUiStore();
const baladeur = useBaladeurStore();
// Changer de page termine la sélection de morceaux en cours.
watch(
  () => JSON.stringify(ui.route),
  () => ui.clearSelection(),
);
setBanner((message) => ui.notify(message));
// Clé de la transition de page : le nom de la route suffit, sauf pour un album ou une
// playlist (sinon ouvrir un autre album ne jouerait pas la transition).
const pageKey = computed(() => {
  const r = ui.route;
  return r.name === "album" ? `album:${r.key}` : r.name === "playlist" ? `playlist:${r.id}` : r.name === "artists" ? `artists:${r.artist ?? ""}` : r.name;
});
const lyrics = useLyricsStore();
// Vues reliées par la rangée de puces « Bibliothèque » (téléphone).
const LIBRARY_ROUTES = ["songs", "albums", "artists", "favorites", "stats", "download"];
const ambience = useAmbienceStore();
const updater = useUpdaterStore();

const ready = ref(false);
const demoMode = "__MP_DEMO__" in window;
const scroller = ref<HTMLElement | null>(null);
const sidebar = ref<InstanceType<typeof Sidebar> | null>(null);
provide(SCROLLER, scroller);

// Chaque changement de page repart du haut.
watch(
  () => ui.route,
  () => scroller.value?.scrollTo({ top: 0 }),
);

installInsets();

// Téléphone, fenêtre étroite, ou écran tactile jusqu'à 1100 px (tablette, pliable ouvert en
// paysage) : interface tactile (onglets en bas, lecteur compact). Même requête que les
// règles CSS « mobiles ».
const narrow = window.matchMedia("(max-width: 760px), (pointer: coarse) and (max-width: 1100px)");
ui.isMobile = narrow.matches;
narrow.addEventListener("change", (e) => (ui.isMobile = e.matches));
const coarse = window.matchMedia("(pointer: coarse)");
ui.isTouch = coarse.matches;
coarse.addEventListener("change", (e) => (ui.isTouch = e.matches));
const onAndroid = /Android/i.test(navigator.userAgent);

// WebView trop ancienne pour les couleurs dynamiques (color-mix, Chrome 111+) : conseil
// de mise à jour affiché une fois.
const WEBVIEW_NOTICE = "mp:webview-notice";
const oldWebView = ref(
  onAndroid &&
    !CSS.supports("color", "color-mix(in srgb, red, blue)") &&
    (() => {
      try {
        return localStorage.getItem(WEBVIEW_NOTICE) !== "1";
      } catch {
        return true;
      }
    })(),
);
function dismissWebViewNotice() {
  oldWebView.value = false;
  try {
    localStorage.setItem(WEBVIEW_NOTICE, "1");
  } catch {
    // stockage indisponible
  }
}

// Les couleurs de l'interface suivent la pochette du morceau en cours.
watch(
  () => player.currentTrack,
  (track) => void ambience.follow(track),
  { immediate: true },
);

// L'horloge d'affichage (progression, paroles) ne tourne que pendant la lecture ; une
// image suffit après une pause, un saut ou un changement de morceau.
watch(
  () => !player.isPaused && !!player.currentTrack,
  (on) => setClockRunning(on),
  { immediate: true },
);
watch(
  () => [player.positionStamp, player.currentTrack?.id, ui.nowPlayingOpen],
  () => nudgeClock(),
);

// Paroles cherchées dès le début du morceau (prêtes quand on les affiche), et celles du
// morceau suivant préparées en avance.
watch(
  () => player.currentTrack?.id,
  (id) => {
    void lyrics.load(id ?? null);
    lyrics.prefetch(player.upNextIds[0]);
  },
);

function isTyping(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
}

function onKey(e: KeyboardEvent) {
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && e.key.toLowerCase() === "f") {
    e.preventDefault();
    sidebar.value?.focusSearch();
    return;
  }
  if (ctrl && e.key.toLowerCase() === "l") {
    e.preventDefault();
    ui.togglePanel("lyrics");
    return;
  }
  if (isTyping(e) || !player.currentTrack) return;
  if (e.code === "Space") {
    e.preventDefault();
    void player.togglePlayPause();
  } else if (ctrl && e.key === "ArrowRight") {
    void player.next();
  } else if (ctrl && e.key === "ArrowLeft") {
    void player.previous();
  } else if (e.key === "ArrowRight") {
    void player.skip(e.shiftKey ? 10 : 5);
  } else if (e.key === "ArrowLeft") {
    void player.skip(e.shiftKey ? -10 : -5);
  }
}

let unlisten: (() => void) | null = null;

/** Résumé affiché après l'import d'une archive de partage (reçus, déjà là, doublons). */
const shareImportMessage = shareSummary;

// Fichier ouvert depuis une autre appli : une archive de partage (.mpshare) est importée,
// un fichier audio est lu tout de suite (écran « À l'écoute » affiché).
async function openFile(path: string) {
  // Sauvegarde : proposée à la restauration dans les Réglages (rien n'est appliqué d'office).
  if (/\.mpsave$/i.test(path)) {
    try {
      ui.backupToRestore = await api.readBackup(path);
      ui.go({ name: "settings" });
    } catch (e) {
      ui.notify(String(e));
    }
    return;
  }
  if (/\.mpshare$/i.test(path)) {
    try {
      // La bibliothèque (avec les morceaux importés) arrive par l'événement « library-updated »,
      // déjà écouté plus bas : un nouveau scan du dossier de la bibliothèque passerait à côté
      // des fichiers importés, qui vivent hors de ce dossier.
      const result = await api.importShareBundle(path);
      share.noteShared(result.track_ids, "recu");
      await playlists.fetchAll();
      ui.notify(shareImportMessage(result));
    } catch (e) {
      ui.notify(String(e));
    }
    return;
  }
  try {
    const track = await api.openAudioFile(path);
    await player.afterTrackChange(track);
    if (track) ui.openNowPlaying();
  } catch (e) {
    player.error = String(e);
  }
}

// Retour dans l'appli : bibliothèque mise à jour (morceaux téléchargés entre-temps), au plus
// une fois par minute.
let lastRefresh = performance.now();
function onReturn() {
  // Android : visible des voisins seulement à l'écran (le verrou mDNS suit l'activité).
  if (onAndroid && share.visible) {
    if (document.hidden) void api.nearbyStop().catch(() => {});
    else void share.startVisible();
  }
  if (!document.hidden) void sync.check();
  if (document.hidden || performance.now() - lastRefresh < 60_000) return;
  lastRefresh = performance.now();
  void library.refresh();
}

/** Nom présenté aux appareils voisins : celui du profil, sinon le type d'appareil. */
const deviceName = computed(() => appearance.settings.profile.name.trim() || (onAndroid ? "Téléphone Android" : "Ordinateur"));
watch(deviceName, (name) => void share.setDeviceName(name));
// Proches : nouveau morceau, pause ou reprise publiés aussitôt ; carte d'ami à jour.
watch(
  () => [player.currentTrack?.id, player.isPaused],
  () => void friends.publish(),
);
let cardTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  () => [appearance.settings.profile.name, appearance.settings.profile.avatar],
  () => {
    // Changement fait ici (pas une carte reprise d'un autre appareil) : publié 2 s plus tard.
    if (friends.adoptingCard) return;
    friends.markCardDirty();
    if (cardTimer) clearTimeout(cardTimer);
    cardTimer = setTimeout(() => void friends.syncCard(), 2000);
  },
);
// Appareils liés : un changement ici est publié quelques secondes plus tard.
watch(
  () => [playlists.items, favorites.ids],
  () => sync.localChange(),
);
// Une synchronisation écartée pendant le scan (tout semblerait absent) reprend à sa fin.
watch(
  () => library.scanning,
  (scanning, before) => {
    if (before && !scanning) void sync.check();
  },
);
const offPlayback: (() => void)[] = [];
const onPopState = () => ui.onPopState();
let saveInterval: ReturnType<typeof setInterval> | null = null;

/** Premier lancement après une mise à jour : « Quoi de neuf ? », une seule fois. */
async function showWhatsNew() {
  let current: string;
  try {
    const { getVersion } = await import("@tauri-apps/api/app");
    current = await getVersion();
  } catch {
    return;
  }
  if (!current) return;
  let lastSeen: string | null;
  try {
    lastSeen = localStorage.getItem(SEEN_KEY);
  } catch {
    return;
  }
  const releases = unseenReleases(current, lastSeen);
  if (releases.length) ui.whatsNew = { title: "Quoi de neuf ?", releases, seen: current };
}

/** Mise à jour proposée : ses nouveautés, tirées du texte de la version GitHub. */
const updateNotes = computed(() => notesFromReleaseBody(updater.available?.notes));
function showUpdateNotes() {
  const version = updater.available?.version;
  if (!version) return;
  ui.whatsNew = { title: `Nouveautés de la ${version}`, releases: [{ version, date: "", items: updateNotes.value }] };
}

onMounted(async () => {
  unlisten = await onScanEvents({
    progress: (p) => library.applyProgress(p),
    updated: (tracks) => library.applyScanResult(tracks),
  });
  offPlayback.push(
    await onAlignEvents({
      progress: (trackId, fraction) => lyrics.onAlignProgress(trackId, fraction),
      model: (done, total) => lyrics.onModelProgress(done, total),
    }),
  );
  const initial = await api.getInitialState();
  appearance.setFromInitialState(initial.appearance, initial.custom_dir);
  library.setFromInitialState(initial.library_root, initial.library, initial.scanning);
  playlists.setFromInitialState(initial.playlists);
  favorites.setFromInitialState(initial.favorites);
  eq.setFromInitialState(initial.eq_gains);
  void immersive.load();
  player.setFromInitialState({
    current_track: initial.current_track,
    position_secs: initial.position_secs,
    volume: initial.volume,
    queue: initial.queue,
  });
  ready.value = true;
  restoreIconSize();
  player.startPolling();
  offPlayback.push(
    await onShareEvents({
      progress: (p) => share.onProgress(p),
      offer: (id, offer) => share.onOffer(id, offer),
      received: (result) => share.onReceived(result),
      // Sauvegarde reçue (synchronisation) : proposée à la restauration dans les Réglages.
      backup: (content) => {
        ui.go({ name: "settings" });
        // Lien d'un appareil à l'autre : accepté seulement si l'on attendait un lien.
        const link = parseLink(content);
        if (link) {
          if (!sync.onLink(link)) ui.notify("Lien ignoré : passez par Réglages → Appareils liés.");
          return;
        }
        ui.backupToRestore = content;
      },
    }),
  );
  void share.init(deviceName.value);
  // Recherche de pochettes suivie partout dans l'appli (pas seulement dans les Réglages).
  void useCoversStore().listen();
  // Suivi de toutes les tâches (vue « Activité », notification Android qui les garde en vie).
  useActivityStore();
  // Proches : statut des amis et de ce que j'écoute (si activé).
  friends.start();
  // Appareils liés : synchronisation quelques secondes après l'ouverture, puis régulièrement.
  setTimeout(() => void sync.start(), 8_000);
  // Administrateur : nouveaux avis vérifiés toutes les 3 minutes (notification du système).
  useAvisStore().start();
  // Morceau suivant enchaîné côté Rust (continue écran éteint) : l'interface suit.
  try {
    offPlayback.push(await listen<Track | null>("track-changed", (e) => void player.afterTrackChange(e.payload)));
    offPlayback.push(await listen<string>("playback-error", (e) => (player.error = e.payload)));
    // Ordinateur : fichier ouvert depuis l'Explorateur pendant que l'appli tourne déjà.
    offPlayback.push(await listen<string>("open-file", (e) => void openFile(e.payload)));
  } catch {
    // mode démo du navigateur
  }
  // Bouton retour d'Android : l'historique de la vue web suit les pages de l'interface.
  window.history.replaceState({ mp: "root" }, "");
  window.addEventListener("popstate", onPopState);
  installAndroidMedia(player);
  installAndroidFiles({
    open: (path) => void openFile(path),
    libraryChanged: () => void library.refresh(),
  });
  // Ordinateur : appli lancée par un double-clic sur un fichier audio.
  if (!onAndroid) {
    const opened = await api.takeOpenedFile().catch(() => null);
    if (opened) void openFile(opened);
  }
  document.addEventListener("visibilitychange", onReturn);
  // Nouvelle version publiée ? (vérifiée une fois l'interface affichée)
  if (!demoMode) setTimeout(() => void updater.check(), 4000);
  void showWhatsNew();
  saveInterval = setInterval(() => void api.saveSession(), 15_000);
  window.addEventListener("keydown", onKey);
});

onBeforeUnmount(() => {
  player.stopPolling();
  friends.stop();
  unlisten?.();
  offPlayback.forEach((off) => off());
  window.removeEventListener("popstate", onPopState);
  document.removeEventListener("visibilitychange", onReturn);
  if (saveInterval) clearInterval(saveInterval);
  window.removeEventListener("keydown", onKey);
});
</script>

<template>
  <div v-if="ready" class="app" :class="{ mobile: ui.isMobile, 'has-track': !!player.currentTrack }">
    <AppBackdrop />
    <Sidebar v-if="!ui.isMobile" ref="sidebar" />

    <div class="main">
      <PlayerBar v-if="!ui.isMobile" />
      <div v-if="demoMode" class="banner demo">
        Mode démonstration (navigateur) : pistes fictives, pas de son. L'application de bureau lit vos vrais fichiers.
      </div>
      <!-- Messages : bandeaux en haut sur ordinateur ; sur téléphone, cartes au-dessus du
           mini-lecteur, à portée de pouce (en haut, elles passaient sous la barre d'état).
           La mise à jour, elle, s'ouvre en fenêtre centrée sur téléphone (UpdateDialog). -->
      <div class="notices">
      <Transition name="fade">
        <div v-if="updater.available && !updater.dismissed && !ui.isMobile" class="banner update" role="status">
          <span v-if="updater.installing">
            Téléchargement de la version {{ updater.available.version }}…
            <template v-if="updater.progress !== null">{{ Math.round(updater.progress * 100) }} %</template>
            <template v-if="!onAndroid">— l'application redémarrera toute seule.</template>
          </span>
          <span v-else-if="updater.message">{{ updater.message }}</span>
          <span v-else>Music Player {{ updater.available.version }} est disponible (version installée : {{ updater.available.current }}).</span>
          <span v-if="!updater.installing" class="banner-actions">
            <button v-if="updateNotes.length" type="button" class="pill pill-ghost" @click="showUpdateNotes">Quoi de neuf ?</button>
            <button type="button" class="pill pill-accent" @click="updater.install()">Mettre à jour</button>
            <button type="button" class="icon-btn" aria-label="Plus tard" @click="updater.dismissed = true"><Icon name="close" :size="14" /></button>
          </span>
        </div>
      </Transition>
      <Transition name="fade">
        <div v-if="player.error" class="banner error" role="alert">
          <span>{{ player.error }}</span>
          <button type="button" class="icon-btn" aria-label="Fermer" @click="player.error = null"><Icon name="close" :size="14" /></button>
        </div>
      </Transition>
      <Transition name="fade">
        <div v-if="oldWebView" class="banner error" role="status">
          <span>
            Le composant d'affichage de ce téléphone est ancien : mettez à jour « Android System WebView »
            (Play Store ou boutique du téléphone) pour un affichage correct.
          </span>
          <button type="button" class="icon-btn" aria-label="Fermer" @click="dismissWebViewNotice"><Icon name="close" :size="14" /></button>
        </div>
      </Transition>
      </div>

      <div class="body">
        <div
          ref="scroller"
          class="content"
          :class="{ home: !library.root || ui.route.name === 'recent', ambient: !!player.currentTrack }"
        >
          <MobileTop v-if="ui.isMobile" />
          <!-- Téléphone : la barre du bas n'a plus d'onglets Albums/Artistes — la rangée
               de puces relie toutes les vues de la bibliothèque. -->
          <LibraryNav v-if="ui.isMobile && LIBRARY_ROUTES.includes(ui.route.name)" class="lib-nav-slot" />
          <!-- Premier scan (aucun dossier encore enregistré) : l'avancement s'affiche tout de
               suite, au lieu de laisser « Bienvenue » à l'écran sans signe de vie. -->
          <div v-if="!library.root && !library.scanning" class="welcome">
            <img class="welcome-art" src="/logo.png" alt="" />
            <h1>Bienvenue</h1>
            <p>Choisissez le dossier où se trouve votre musique : l'application l'analyse une fois, puis s'ouvre instantanément.</p>
            <button type="button" class="pill pill-accent" @click="library.chooseFolderAndScan()">
              <Icon name="folder" :size="15" /> {{ onAndroid ? "Analyser la musique du téléphone" : "Choisir mon dossier de musique" }}
            </button>
            <p v-if="library.error" class="welcome-error" role="alert">{{ library.error }}</p>
          </div>
          <div v-else-if="!library.tracks.length && library.scanning" class="welcome">
            <span class="big-spinner" />
            <h1>Analyse de votre musique…</h1>
            <p v-if="library.progress?.total">{{ library.progress.done.toLocaleString("fr-FR") }} / {{ library.progress.total.toLocaleString("fr-FR") }} fichiers</p>
          </div>
          <Transition name="page" mode="out-in">
            <div :key="pageKey" class="page-slot">
              <RecentView v-if="ui.route.name === 'recent'" />
              <AlbumsView v-else-if="ui.route.name === 'albums'" />
              <ArtistsView v-else-if="ui.route.name === 'artists'" :artist="ui.route.artist" />
              <SongsView v-else-if="ui.route.name === 'songs'" />
              <FavoritesView v-else-if="ui.route.name === 'favorites'" />
              <VoicesView v-else-if="ui.route.name === 'voices'" />
              <DuplicatesView v-else-if="ui.route.name === 'duplicates'" />
              <FriendsView v-else-if="ui.route.name === 'friends'" />
              <SpotifyImportView v-else-if="ui.route.name === 'spotify'" />
              <DownloadView v-else-if="ui.route.name === 'download'" />
              <AvisView v-else-if="ui.route.name === 'avis'" />
              <AlbumDetail v-else-if="ui.route.name === 'album'" :key="ui.route.key" :album-key="ui.route.key" />
              <PlaylistView v-else-if="ui.route.name === 'playlist'" :key="ui.route.id" :id="ui.route.id" />
              <SearchView v-else-if="ui.route.name === 'search'" :query="ui.route.query" />
              <SettingsView v-else-if="ui.route.name === 'settings'" />
              <AppearanceView v-else-if="ui.route.name === 'appearance'" />
              <ProfileView v-else-if="ui.route.name === 'profile'" />
              <DevicesView v-else-if="ui.route.name === 'devices'" />
              <SharedView v-else-if="ui.route.name === 'shared'" />
              <StatsView v-else-if="ui.route.name === 'stats'" />
              <ActivityView v-else-if="ui.route.name === 'activity'" />
              <PlaylistsView v-else-if="ui.route.name === 'playlists'" />
            </div>
          </Transition>
          <button v-if="!ui.isMobile && ui.canGoBack && ui.route.name !== 'recent' && !(ui.route.name === 'artists' && ui.route.artist)" type="button" class="back icon-btn" aria-label="Retour" @click="ui.back()">
            <Icon name="back" :size="18" />
          </button>
        </div>
        <SidePanel v-if="ui.panel && !ui.isMobile" />
      </div>
    </div>

    <Transition name="np">
      <NowPlaying v-if="ui.nowPlayingOpen" />
    </Transition>
    <!-- Mode baladeur : téléphone seulement, l'écran entier devient un lecteur de poche. -->
    <Transition name="fade">
      <Baladeur v-if="ui.isMobile && baladeur.enabled && library.root" />
    </Transition>
    <MobileBar v-if="ui.isMobile" />
    <SelectionBar />
    <AddToPlaylists />
    <UpdateDialog />
    <WhatsNew />
    <ShareDialog />
    <FeedbackDialog />
    <FriendChat />
    <DevicesNotice />
    <ShareActivity />
    <TrackMenu />
    <TrackPicker />
    <LyricsSearch />
    <LyricsShare />
    <PlaylistDialog />
    <Transition name="fade">
      <div v-if="ui.toast" class="toast" role="status">{{ ui.toast }}</div>
    </Transition>
  </div>
</template>

<style scoped>
.app {
  height: 100%;
  display: grid;
  grid-template-columns: 252px minmax(0, 1fr);
  background: var(--bg-content);
  /* L'arrière-plan choisi (AppBackdrop, z-index -1) passe sous l'interface, au-dessus de ce fond. */
  isolation: isolate;
}
.app.mobile {
  grid-template-columns: 1fr;
  /* Encoche ou caméra sur le côté (paysage, pliables) */
  padding-left: var(--safe-left);
  padding-right: var(--safe-right);
}
/* Espace réservé sous le contenu pour les onglets (+ le mini-lecteur s'il y a un morceau) */
.app.mobile .content {
  padding-bottom: calc(76px + var(--safe-bottom));
}
/* La rangée « Bibliothèque » est hors .page : elle garde la même gouttière que les pages
   sur téléphone (expression reprise de style.css, media query « téléphone »). */
.lib-nav-slot {
  padding: 0 max(16px, var(--safe-right)) 0 max(16px, var(--safe-left));
}
.app.mobile.has-track .content {
  padding-bottom: calc(140px + var(--safe-bottom));
}
.app.mobile .toast {
  bottom: calc(84px + var(--safe-bottom));
}
.app.mobile.has-track .toast {
  bottom: calc(150px + var(--safe-bottom));
}
.main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.body {
  flex: 1;
  display: flex;
  min-height: 0;
}
.content {
  position: relative;
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  /* Jamais de défilement horizontal : sans cela, un seul élément un peu trop large (titre
     sans espace, décor de pochette) laissait le doigt faire glisser toute la page de côté
     sur téléphone, barre du haut comprise. */
  overflow-x: hidden;
  overscroll-behavior-x: none;
}
/* Hors accueil : un halo discret aux couleurs de la pochette en cours. */
.content.ambient {
  background: linear-gradient(180deg, color-mix(in srgb, var(--amb-primary) 10%, transparent), transparent 280px);
}
/* Accueil : palette de Persona 3 Reload (bleu nuit, bleu électrique, cyan), couleurs seulement. */
/* Thème d'origine : palette de Persona 3 Reload. Thème personnalisé : son propre fond. */
:root[data-themed] .content.home {
  background: var(--home-bg);
}
/* Arrière-plan ou motif choisi : l'accueil le laisse voir au lieu de le couvrir de son dégradé. */
:root[data-backdrop="image"] .content.home,
:root[data-backdrop="artwork"] .content.home,
:root[data-pattern]:not([data-pattern="none"]) .content.home {
  background: transparent !important;
}
:root:not([data-themed]) .content.home {
  --accent: #3fb8ff;
  --accent-soft: rgba(63, 184, 255, 0.16);
  --bg-hover: rgba(63, 184, 255, 0.08);
  --bg-active: rgba(63, 184, 255, 0.16);
  --text-2: rgba(205, 225, 255, 0.68);
  --text-3: rgba(170, 200, 245, 0.42);
  --separator: rgba(120, 170, 255, 0.12);
  background:
    radial-gradient(ellipse 70% 50% at 90% -5%, rgba(31, 107, 255, 0.42), transparent 70%),
    radial-gradient(ellipse 55% 45% at 0% 105%, rgba(63, 224, 255, 0.14), transparent 70%),
    linear-gradient(165deg, #0a2361 0%, #061640 40%, #030b24 100%);
}
.content.flush {
  overflow: hidden;
}
.back {
  position: absolute;
  top: 14px;
  left: 10px;
  z-index: 3;
}
.banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: 7px 16px;
  font-size: 12.5px;
}
.demo {
  background: rgba(31, 107, 255, 0.22);
  color: #cfe6ff;
}
.update {
  background: color-mix(in srgb, var(--accent) 22%, transparent);
  color: #e6f1ff;
}
.banner-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.update .pill {
  padding: 5px 14px;
  font-size: 12px;
}
/* Téléphone : cartes au-dessus du mini-lecteur (et des onglets), larges et lisibles. */
.app.mobile .notices {
  position: fixed;
  left: calc(12px + var(--safe-left));
  right: calc(12px + var(--safe-right));
  bottom: calc(84px + var(--safe-bottom));
  z-index: 45;
  display: grid;
  gap: var(--space-2);
  pointer-events: none;
}
.app.mobile.has-track .notices {
  bottom: calc(150px + var(--safe-bottom));
}
.app.mobile .notices .banner {
  pointer-events: auto;
  padding: 14px 16px;
  border-radius: 16px;
  font-size: 14px;
  line-height: 1.45;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.5);
}
.app.mobile .notices .error {
  background: #4a1230;
}
.app.mobile .demo {
  padding-top: calc(var(--safe-top) + 7px);
}
.error {
  background: #3a0f24;
  color: #ffd1d8;
}
.welcome {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 40px;
  text-align: center;
}
.welcome-error {
  max-width: 420px;
  color: var(--danger-text);
  font-size: 13px;
}
.welcome h1 {
  margin: 12px 0 0;
  font-family: var(--font-display);
  font-size: 28px;
}
.welcome p {
  max-width: 420px;
  margin: 0 0 12px;
  color: var(--text-2);
  line-height: 1.55;
}
.welcome-art {
  width: 112px;
  height: 112px;
  border-radius: 26px;
  object-fit: cover;
  box-shadow: 0 16px 40px rgba(0, 10, 40, 0.5);
}
.big-spinner {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 3px solid rgba(var(--fg-rgb), 0.12);
  border-top-color: var(--accent);
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.toast {
  position: fixed;
  left: 50%;
  bottom: 28px;
  z-index: 70;
  transform: translateX(-50%);
  width: max-content;
  max-width: min(520px, calc(100vw - 32px));
  padding: 9px 16px;
  border-radius: var(--radius);
  background: rgba(var(--surface-rgb), 0.95);
  backdrop-filter: blur(20px);
  box-shadow: var(--shadow);
  font-size: 13px;
  line-height: 1.45;
  text-align: center;
  overflow-wrap: anywhere;
}
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
.page-slot {
  min-height: 100%;
}
/* Page « Artistes » (ordinateur) : liste et fiche défilent chacune de leur côté, dans la
   hauteur de la fenêtre ; sans hauteur fixée ici, la fiche restait tout en haut d'une page
   de plusieurs milliers de pixels, hors de vue quand on cliquait un artiste plus bas. */
.content.flush > .page-slot {
  height: 100%;
}
.page-enter-active {
  transition: opacity 0.22s ease, transform 0.26s var(--ease);
}
.page-leave-active {
  transition: opacity 0.12s ease;
}
.page-enter-from {
  opacity: 0;
  transform: translateY(8px);
}
.page-leave-to {
  opacity: 0;
}
:root[data-perf="lite"] .page-enter-active,
:root[data-perf="lite"] .page-leave-active {
  transition: none;
}
.np-leave-active {
  transition: opacity 0.3s, transform 0.3s var(--ease);
}
.np-leave-to {
  opacity: 0;
  transform: translateY(40px);
}
</style>
