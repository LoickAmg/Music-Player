<script setup lang="ts">
import PageHeading from "@/components/PageHeading.vue";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { getVersion } from "@tauri-apps/api/app";
import { RELEASES } from "@/lib/whatsNew";
import { api } from "@/lib/api";
import { openDefaultApps } from "@/lib/androidMedia";
import { formatCollection } from "@/lib/format";
import Equalizer from "@/components/Equalizer.vue";
import Immersive from "@/components/Immersive.vue";
import OutputDevices from "@/components/OutputDevices.vue";
import { useCoversStore } from "@/stores/covers";
import { useAppearanceStore } from "@/stores/appearance";
import { useLibraryStore } from "@/stores/library";
import { useLyricsStore } from "@/stores/lyrics";
import { usePlaylistsStore } from "@/stores/playlists";
import { useShareStore } from "@/stores/share";
import { useUiStore } from "@/stores/ui";
import { useUpdaterStore } from "@/stores/updater";
import { autoReason, lite, perfSetting, resetDetection, setPerfSetting, type PerfSetting } from "@/lib/perf";
import DamagedFiles from "@/components/DamagedFiles.vue";
import BackupSection from "@/components/BackupSection.vue";
import DevicesSection from "@/components/DevicesSection.vue";
import NotificationsSection from "@/components/NotificationsSection.vue";
import LockScreenSection from "@/components/LockScreenSection.vue";
import AdminAccess from "@/components/AdminAccess.vue";
import Icon from "@/components/Icon.vue";
import LegalDialog from "@/components/LegalDialog.vue";

const library = useLibraryStore();
const lyrics = useLyricsStore();
const updater = useUpdaterStore();
const playlists = usePlaylistsStore();
const share = useShareStore();
const ui = useUiStore();
const appearance = useAppearanceStore();
const signatureThemes = computed(() => ["studio", "maree", "soleil", "scene"].flatMap((id) => {
  const theme = appearance.themes.find((item) => item.id === id);
  return theme ? [theme] : [];
}));
const settingsRoot = ref<HTMLElement | null>(null);
const activeGroup = ref("personnalisation");
const groups = [
  { id: "personnalisation", label: "Personnalisation", icon: "brush" },
  { id: "bibliotheque", label: "Bibliothèque", icon: "folder" },
  { id: "partage", label: "Partage", icon: "share" },
  { id: "mises-a-jour", label: "Application", icon: "refresh" },
  { id: "affichage", label: "Affichage", icon: "brush" },
  { id: "sortie-audio", label: "Audio", icon: "volume" },
  { id: "paroles", label: "Paroles", icon: "lyrics" },
  { id: "raccourcis", label: "Raccourcis", icon: "settings" },
  { id: "a-propos", label: "À propos", icon: "note" },
];
let settingsScroller: HTMLElement | null = null;
let scrollFrame = 0;
function updateGroup() {
  if (!settingsScroller) return;
  const touchLayout = window.matchMedia("(max-width: 760px), (pointer: coarse) and (max-width: 1100px)").matches;
  const top = settingsScroller.getBoundingClientRect().top + (touchLayout ? 150 : 90);
  let current = groups[0].id;
  for (const group of groups) {
    const section = document.getElementById(group.id);
    if (section && section.getBoundingClientRect().top <= top) current = group.id;
  }
  if (settingsScroller.scrollTop > 0 && settingsScroller.scrollTop + settingsScroller.clientHeight >= settingsScroller.scrollHeight - 2) {
    current = groups[groups.length - 1].id;
  }
  activeGroup.value = current;
}
function onSettingsScroll() {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    updateGroup();
  });
}
function jumpTo(id: string) {
  const section = document.getElementById(id);
  if (!section) return;
  section.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
}
onMounted(() => {
  settingsScroller = settingsRoot.value?.closest(".content") as HTMLElement | null;
  settingsScroller?.addEventListener("scroll", onSettingsScroll, { passive: true });
  updateGroup();
});
onBeforeUnmount(() => {
  settingsScroller?.removeEventListener("scroll", onSettingsScroll);
  if (scrollFrame) cancelAnimationFrame(scrollFrame);
});

const modelMo = computed(() => Math.round((lyrics.model?.bytes ?? 80_500_000) / 1_000_000));
onMounted(() => void lyrics.refreshModel());
// Ouvert sur une section précise (« Essayer » d'une nouveauté) : on y descend.
onMounted(() => {
  const section = ui.route.name === "settings" ? ui.route.section : undefined;
  if (section) requestAnimationFrame(() => document.getElementById(section)?.scrollIntoView({ behavior: "smooth", block: "start" }));
});
async function toggleAlign(on: boolean) {
  if (on) await lyrics.enableAlign();
  else lyrics.disableAlign();
}

// Pochettes manquantes (#25) : morceaux importés avant le correctif, ou dont la recherche
// n'avait rien trouvé à l'époque. `library.tracks` n'écarte les vocaux/enregistrements que si
// le réglage « séparer les vocaux » est actif (voir `sortKinds`) : on filtre donc aussi
// explicitement par genre ici, pour ne jamais lancer de recherche YouTube sur un vocal WhatsApp,
// que ce réglage soit activé ou non.
const missingCoverIds = computed(() =>
  library.tracks.filter((t) => !t.has_cover && !t.damage && library.kindOf(t) === "musique").map((t) => t.id),
);
const missingCovers = computed(() => missingCoverIds.value.length);
// Suivie par le store (et non par cette page) : l'avancement reste visible après être sorti
// des Réglages et revenu, et la recherche continue appli en arrière-plan (retour du 05/12).
const covers = useCoversStore();
const backfilling = computed(() => covers.running);
const backfillProgress = computed(() => covers.progress);
function backfillCovers() {
  const ids = missingCoverIds.value;
  if (!window.confirm(`Chercher la pochette de ${ids.length} morceau${ids.length > 1 ? "x" : ""} ? D'abord celle d'un autre morceau du même album, sinon la pochette officielle en ligne (iTunes, puis Deezer : le morceau, puis son album), sinon la vignette YouTube la plus proche (titre, artiste, durée). Rien n'est retéléchargé : seule l'image est ajoutée. La recherche continue si vous quittez l'appli.`)) {
    return;
  }
  void covers.start(ids);
}

const importing = ref(false);
async function importShare() {
  importing.value = true;
  try {
    const path = await api.pickShareFile();
    if (!path) return;
    const result = await api.importShareBundle(path);
    share.noteShared(result.track_ids, "recu");
    await playlists.fetchAll();
    const what = result.kind === "playlist" ? `la playlist « ${result.name} »` : `« ${result.name} »`;
    ui.notify(`${what} importée (${result.added_tracks} morceau${result.added_tracks > 1 ? "x" : ""}).`);
  } catch (e) {
    ui.notify(`Import impossible : ${e}`);
  } finally {
    importing.value = false;
  }
}
const PERF_CHOICES: { value: PerfSetting; label: string }[] = [
  { value: "auto", label: "Automatique" },
  { value: "full", label: "Complet" },
  { value: "lite", label: "Léger" },
];
const showLegal = ref(false);
function showDamaged() {
  document.getElementById("fichiers-illisibles")?.scrollIntoView({ behavior: "smooth", block: "start" });
}
const onAndroid = /Android/i.test(navigator.userAgent);
const onWindows = /Windows/i.test(navigator.userAgent);

async function makeDefault() {
  if (onAndroid) {
    if (!openDefaultApps()) ui.notify("Réglages introuvables : ouvrez Paramètres → Applications → Applis par défaut.");
    return;
  }
  try {
    await api.makeDefaultPlayer();
    ui.notify("Dans la fenêtre de Windows, choisissez Music Player pour les formats audio.");
  } catch (e) {
    ui.notify(String(e));
  }
}

// Android : l'économiseur de batterie (très strict sur Huawei, Xiaomi…) peut retarder la
// vérification des mises à jour en arrière-plan. Relu au retour des réglages d'Android.
const backgroundAllowed = ref(true);
const AndroidUpdate = window.AndroidUpdate;
function readBackground() {
  try {
    backgroundAllowed.value = window.AndroidUpdate?.backgroundAllowed?.() ?? true;
  } catch {
    backgroundAllowed.value = true;
  }
}
function onVisible() {
  if (!document.hidden) readBackground();
}
onMounted(() => {
  readBackground();
  document.addEventListener("visibilitychange", onVisible);
});
onBeforeUnmount(() => document.removeEventListener("visibilitychange", onVisible));
const version = ref<string | null>(null);
onMounted(async () => {
  try {
    version.value = await getVersion();
  } catch {
    // mode démo du navigateur
  }
});

const shortcuts = [
  ["Espace", "Lecture / pause"],
  ["Ctrl + →  /  Ctrl + ←", "Morceau suivant / précédent"],
  ["→  /  ←", "Avancer / reculer de 5 s"],
  ["Ctrl + F", "Rechercher"],
  ["Ctrl + L", "Afficher les paroles"],
  ["Échap", "Fermer « À l'écoute »"],
];
</script>

<template>
  <div ref="settingsRoot" class="page settings">
    <div class="settings-heading">
      <PageHeading eyebrow="Préférences" title="Réglages" description="Configurez votre bibliothèque et votre expérience d’écoute." />
    </div>
    <div class="settings-layout">
      <nav class="settings-nav" aria-label="Sections des réglages">
        <button v-for="group in groups" :key="group.id" type="button" :class="{ active: activeGroup === group.id }"
          :aria-current="activeGroup === group.id ? 'location' : undefined" @click="jumpTo(group.id)">
          <Icon :name="group.icon" :size="17" /> {{ group.label }}
        </button>
      </nav>
      <label class="settings-select">
        <span>Section</span>
        <select aria-label="Section des réglages" :value="activeGroup" @change="jumpTo(($event.target as HTMLSelectElement).value)">
          <option v-for="group in groups" :key="group.id" :value="group.id">{{ group.label }}</option>
        </select>
      </label>
      <div class="settings-content">

    <section id="personnalisation" class="section-card custom-card">
      <h2><Icon name="brush" :size="17" /> Personnalisation</h2>
      <p class="muted">Choisissez une palette pour l’interface. Les autres thèmes, polices et réglages sont disponibles dans la personnalisation.</p>
      <div class="theme-choices" role="group" aria-label="Palettes de l’interface">
        <button v-for="theme in signatureThemes" :key="theme.id" type="button" class="theme-choice"
          :class="{ selected: appearance.settings.themeId === theme.id }" :aria-pressed="appearance.settings.themeId === theme.id"
          @click="appearance.selectTheme(theme.id)">
          <span class="theme-swatch" aria-hidden="true" :style="{ '--swatch-bg': theme.colors.bg, '--swatch-surface': theme.colors.surface, '--swatch-accent': theme.colors.accent }" />
          <span>{{ theme.name }}</span>
          <Icon v-if="appearance.settings.themeId === theme.id" name="check" :size="15" />
        </button>
      </div>
      <p class="theme-current">Thème actuel · {{ appearance.theme.name }}</p>
      <div class="actions">
        <button type="button" class="pill pill-accent" @click="ui.go({ name: 'appearance' })">Ouvrir la personnalisation</button>
      </div>
    </section>

    <section id="bibliotheque" class="section-card">
      <h2><Icon name="folder" :size="17" /> Bibliothèque</h2>
      <p class="path">{{ library.root ?? "Aucun dossier choisi" }}</p>
      <p class="muted">
        {{ formatCollection(library.tracks.length, library.totalDuration) }} · {{ library.albums.length.toLocaleString("fr-FR") }} albums
        <template v-if="library.damaged.length">
          · <a href="#fichiers-illisibles" class="warn" @click.prevent="showDamaged">{{ library.damaged.length }} fichier{{ library.damaged.length > 1 ? "s" : "" }} illisible{{ library.damaged.length > 1 ? "s" : "" }}</a>
        </template>
      </p>
      <div class="actions">
        <button type="button" class="pill pill-accent" @click="library.chooseFolderAndScan()">Choisir un dossier…</button>
        <button type="button" class="pill pill-ghost" :disabled="!library.root || library.scanning" @click="library.root && library.scan(library.root)">
          <Icon name="refresh" :size="15" /> {{ library.scanning ? "Analyse en cours…" : "Rescanner" }}
        </button>
        <button type="button" class="pill pill-ghost" :disabled="!library.tracks.length" @click="ui.go({ name: 'duplicates' })">
          <Icon name="songs" :size="15" /> Doublons…
        </button>
        <button type="button" class="pill pill-ghost" @click="ui.go({ name: 'download' })">
          <Icon name="import" :size="15" /> Télécharger…
        </button>
        <button type="button" class="pill pill-ghost" @click="ui.go({ name: 'spotify' })">
          <Icon name="import" :size="15" /> Importer de Spotify…
        </button>
        <button v-if="missingCovers > 0" type="button" class="pill pill-ghost" :disabled="backfilling" @click="backfillCovers">
          <Icon name="image" :size="15" />
          {{ backfilling ? (backfillProgress?.total ? `Recherche… ${backfillProgress.done}/${backfillProgress.total} · ${backfillProgress.found} trouvée${backfillProgress.found > 1 ? "s" : ""}` : "Recherche…") : `Retrouver ${missingCovers} pochette${missingCovers > 1 ? "s" : ""} manquante${missingCovers > 1 ? "s" : ""}` }}
        </button>
        <button v-if="covers.running || covers.results.length" type="button" class="pill pill-ghost" @click="ui.go({ name: 'activity' })">
          <Icon name="activity" :size="15" /> Détail des pochettes
        </button>
      </div>
      <p v-if="library.error" class="error">{{ library.error }}</p>
      <label class="toggle">
        <input type="checkbox" :checked="library.separateVoices" @change="library.setSeparateVoices(($event.target as HTMLInputElement).checked)" />
        <span>
          Ranger à part les notes vocales et les enregistrements
          <template v-if="library.voices.length">({{ library.voices.length }}, page « Vocaux »)</template>
        </span>
      </label>
      <p class="muted small">Notes vocales WhatsApp, Telegram, dictaphone, appels enregistrés. Un fichier mal rangé se corrige depuis son menu (« ⋯ »).</p>
    </section>

    <section v-if="onAndroid || onWindows" class="section-card">
      <h2><Icon name="play" :size="17" /> Lecteur par défaut</h2>
      <p v-if="onWindows" class="muted">
        Ouvrez vos fichiers audio avec Music Player d'un double-clic. Windows vous laisse choisir l'application par
        défaut : le bouton ouvre la bonne page des Paramètres, il ne reste qu'à confirmer.
      </p>
      <p v-else class="muted">
        Music Player apparaît quand une autre appli ouvre un fichier audio (gestionnaire de fichiers, WhatsApp,
        téléchargements) : choisissez-le puis « Toujours ». Pour changer ce choix plus tard, ouvrez les applis par
        défaut du téléphone.
      </p>
      <div class="actions">
        <button type="button" class="pill pill-accent" @click="makeDefault">
          {{ onWindows ? "Définir comme lecteur par défaut…" : "Ouvrir les applis par défaut" }}
        </button>
      </div>
    </section>

    <section id="partage" class="section-card">
      <h2><Icon name="share" :size="17" /> Partage</h2>
      <p class="muted">
        Un morceau ou une playlist se partage depuis son menu (« Partager ») : à un appareil voisin sur le même Wi-Fi, à distance
        avec un code, ou par une autre application. Les fichiers audio voyagent avec : la personne qui reçoit n'a pas besoin de
        les avoir.
      </p>
      <div class="actions">
        <button type="button" class="pill pill-accent" @click="share.receiving = true">
          <Icon name="import" :size="15" /> Recevoir avec un code
        </button>
        <button v-if="!onAndroid" type="button" class="pill pill-ghost" :disabled="importing" @click="importShare">
          {{ importing ? "Import…" : "Importer un fichier .mpshare…" }}
        </button>
      </div>
      <p v-if="onAndroid" class="muted small">Un fichier .mpshare reçu par messagerie s'ouvre avec « Ouvrir avec Music Player ».</p>
      <label class="toggle">
        <input type="checkbox" :checked="share.visible" @change="share.setVisible(($event.target as HTMLInputElement).checked)" />
        <span>Visible des appareils à proximité (même Wi-Fi), sous le nom « {{ share.deviceName }} »</span>
      </label>
      <p class="muted small">
        Le nom vient de votre profil (Personnalisation). Rien n'est reçu sans votre accord.
        <template v-if="onAndroid">Sur téléphone, l'appareil n'est visible que pendant que Music Player est à l'écran.</template>
      </p>
      <label class="field-label" for="relay">Relais pour le partage à distance</label>
      <input
        id="relay"
        class="relay fieldbox"
        type="url"
        :value="share.relay"
        :placeholder="share.defaultRelay ?? 'https://…workers.dev'"
        spellcheck="false"
        autocomplete="off"
        @change="share.setRelay(($event.target as HTMLInputElement).value)"
      />
      <p class="muted small">
        Il ne fait que mettre les deux appareils en relation : le contenu est chiffré de bout en bout avec les mots du code, qu'il ne
        reçoit jamais. <template v-if="share.defaultRelay">Laissez vide pour utiliser celui de l'application.</template>
        <template v-else>Aucun relais n'est fourni avec cette version : voir relay/README.md dans le dépôt pour en mettre un en ligne gratuitement.</template>
      </p>
    </section>

    <DamagedFiles />
    <DevicesSection />
    <NotificationsSection />
    <LockScreenSection />
    <BackupSection />

    <section id="mises-a-jour" class="section-card">
      <h2><Icon name="refresh" :size="17" /> Mises à jour</h2>
      <p>
        <button type="button" class="pill pill-ghost" @click="ui.whatsNew = { title: 'Nouveautés', releases: RELEASES }">
          <Icon name="sparkle" :size="15" /> Nouveautés de chaque version
        </button>
      </p>
      <p v-if="onAndroid" class="muted">
        Version installée : {{ version ?? "—" }}. L'application vérifie au démarrage, et en arrière-plan quelques fois par
        jour même fermée, si une nouvelle version est publiée : une notification « Mettre à jour » vous prévient. Android
        télécharge alors l'APK (même sur une connexion lente, avec reprise), puis ouvre l'installation, par-dessus la
        version actuelle (rien n'est perdu).
      </p>
      <p v-if="onAndroid && !backgroundAllowed" class="muted small">
        Sur certains téléphones (Huawei, Xiaomi…), l'économiseur de batterie retarde cette vérification en arrière-plan.
        <button type="button" class="link-btn" @click="AndroidUpdate?.openBatterySettings?.()">Autoriser Music Player en arrière-plan</button>
      </p>
      <p v-else class="muted">
        Version installée : {{ version ?? "—" }}. Au démarrage, l'application vérifie si une nouvelle version est publiée
        et propose de l'installer en un clic (elle redémarre ensuite toute seule, sans rien perdre).
      </p>
      <div class="actions">
        <button type="button" class="pill pill-ghost" :disabled="updater.checking || updater.installing" @click="updater.check(true)">
          {{ updater.checking ? "Vérification…" : "Rechercher une mise à jour" }}
        </button>
        <button v-if="updater.available" type="button" class="pill pill-accent" :disabled="updater.installing" @click="updater.install()">
          {{ updater.installing ? (updater.progress !== null ? `Téléchargement… ${Math.round(updater.progress * 100)} %` : "Téléchargement…") : `Installer la version ${updater.available.version}` }}
        </button>
      </div>
      <p v-if="updater.message" class="muted small">{{ updater.message }}</p>
      <div v-if="updater.failed" class="actions">
        <button type="button" class="pill pill-ghost" @click="updater.openInBrowser()">Télécharger avec le navigateur</button>
      </div>
    </section>

    <section id="affichage" class="section-card">
      <h2><Icon name="brush" :size="17" /> Affichage</h2>
      <div class="presets">
        <button
          v-for="c in PERF_CHOICES"
          :key="c.value"
          type="button"
          class="chip"
          :class="{ on: perfSetting === c.value }"
          @click="setPerfSetting(c.value)"
        >
          {{ c.label }}
        </button>
      </div>
      <p class="muted small">
        « Léger » garde la même musique et les mêmes paroles synchronisées, avec moins d'effets : fond fixe aux couleurs
        de la pochette, ligne chantée surlignée en entier. Il ménage la batterie et évite que les téléphones modestes ne
        chauffent ou ne saccadent.
        <template v-if="perfSetting === 'auto'">
          <br />Actuellement : <strong>{{ lite ? "léger" : "complet" }}</strong><template v-if="lite && autoReason"> ({{ autoReason }})</template>.
          <button v-if="lite && autoReason.startsWith('saccades')" type="button" class="link-btn" @click="resetDetection()">Réessayer le mode complet</button>
        </template>
      </p>
    </section>

    <section v-if="!onAndroid" id="sortie-audio" class="section-card">
      <h2><Icon name="volume" :size="17" /> Sortie audio</h2>
      <OutputDevices />
    </section>

    <section :id="onAndroid ? 'sortie-audio' : 'egaliseur'" class="section-card">
      <h2><Icon name="eq" :size="17" /> Égaliseur</h2>
      <Equalizer />
    </section>

    <section id="mode-immersif" class="section-card">
      <h2><Icon name="orbit" :size="17" /> Mode immersif</h2>
      <Immersive />
    </section>

    <section id="paroles" class="section-card">
      <h2><Icon name="lyrics" :size="17" /> Paroles</h2>
      <label class="toggle">
        <input type="checkbox" :checked="lyrics.allowOnline" @change="lyrics.setAllowOnline(($event.target as HTMLInputElement).checked)" />
        <span>Trouver automatiquement les paroles en ligne (LRCLIB, et lyrics.ovh en secours)</span>
      </label>
      <p class="muted small">
        Utilisé seulement si le morceau n'a pas de paroles intégrées ni de fichier <code>.lrc</code> à côté de lui.
        Seuls le titre, l'artiste, l'album et la durée sont envoyés ; les résultats sont gardés en cache sur cet appareil.
        Si seule une version sans minutage existe, une version synchronisée est recherchée de nouveau toute seule pendant l'écoute.
      </p>
      <label class="toggle">
        <input type="checkbox" :checked="lyrics.alignEnabled" :disabled="lyrics.installing !== null" @change="toggleAlign(($event.target as HTMLInputElement).checked)" />
        <span>Synchroniser automatiquement les paroles sans minutage</span>
      </label>
      <p class="muted small">
        Reconnaissance vocale faite sur cet appareil (aucun son n'est envoyé) avec un modèle à télécharger une fois
        ({{ modelMo }} Mo). Le calcul prend de quelques secondes à quelques minutes par morceau.
        <template v-if="lyrics.installing !== null"><br />Téléchargement… {{ Math.round(lyrics.installing * 100) }} %</template>
        <template v-else-if="lyrics.model?.installed">
          <br />Modèle installé.
          <button type="button" class="link-btn" @click="lyrics.removeModel()">Supprimer le modèle</button>
        </template>
      </p>
      <p v-if="lyrics.installError" class="error">{{ lyrics.installError }}</p>
    </section>

    <section id="raccourcis" class="section-card">
      <h2>Raccourcis clavier</h2>
      <dl class="keys">
        <template v-for="[k, v] in shortcuts" :key="k">
          <dt><kbd>{{ k }}</kbd></dt>
          <dd>{{ v }}</dd>
        </template>
      </dl>
    </section>

    <section id="a-propos" class="section-card">
      <h2>À propos</h2>
      <p class="muted small">
        Music Player — lecteur de musique local : la plupart des formats audio (ffmpeg en appoint), paroles
        synchronisées, égaliseur. Vos fichiers ne quittent votre appareil que si vous les partagez.
      </p>
      <button type="button" class="pill pill-ghost" @click="showLegal = true">Mentions légales et confidentialité</button>
    </section>

    <button type="button" class="feedback-card" @click="ui.feedback = true">
      <Icon name="lyrics" :size="20" />
      <span><strong>Un avis ?</strong><small>Envoyez une idée ou signalez un problème.</small></span>
      <span class="chev" aria-hidden="true">›</span>
    </button>
      </div>
    </div>
    <LegalDialog v-if="showLegal" @close="showLegal = false" />
    <AdminAccess />
  </div>
</template>

<style scoped>
.feedback-card {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  margin: 0 0 var(--space-4);
  padding: 12px 14px;
  border: 0;
  border-radius: var(--radius-lg);
  background: var(--accent-soft);
  color: var(--text);
  text-align: left;
}
.feedback-card > :first-child {
  color: var(--accent);
}
.feedback-card span:not(.chev) {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.feedback-card small {
  font-size: 12px;
  color: var(--text-2);
}
.feedback-card .chev {
  font-size: 20px;
  color: var(--text-2);
}
.settings {
  max-width: 1360px;
  margin: 0 auto;
}
.settings-heading {
  position: relative;
  display: flex;
  align-items: end;
  min-height: clamp(130px, 17vh, 190px);
  margin: -12px 0 30px;
  padding: 24px clamp(20px, 3vw, 42px);
  border: 1px solid var(--separator);
  border-radius: 4px;
  background:
    linear-gradient(100deg, color-mix(in srgb, var(--bg-elevated) 88%, transparent), color-mix(in srgb, var(--bg-elevated) 36%, transparent)),
    repeating-linear-gradient(135deg, transparent 0 44px, rgba(var(--fg-rgb), 0.035) 44px 45px),
    var(--bg-content);
}
.settings-heading :deep(.page-heading) { margin-bottom: 0; }
.settings-heading::after {
  content: "";
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 4px;
  background: var(--accent);
  clip-path: polygon(0 0, 100% 0, 92% 100%, 0 100%);
}
.settings-kicker {
  margin: 0 0 8px;
  color: var(--accent);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}
.settings-heading .page-title { margin: 0 0 8px; }
.settings-heading .page-title::after { display: none; }
.settings-description { margin: 0; color: var(--text-2); font-size: 15px; }
.settings-layout {
  display: grid;
  grid-template-columns: 218px minmax(0, 1fr);
  align-items: start;
  gap: clamp(28px, 4vw, 64px);
}
.settings-nav {
  position: sticky;
  top: 20px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 12px 0;
  border-top: 1px solid var(--separator);
}
.settings-nav button {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 46px;
  padding: 0 14px;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--text-2);
  text-align: left;
  font-size: 13px;
  font-weight: 550;
}
.settings-nav button:hover { background: var(--bg-hover); color: var(--text); }
.settings-nav button.active {
  background: var(--accent);
  color: var(--on-accent);
  box-shadow: none;
  font-weight: 650;
}
.settings-nav button.active svg { color: var(--on-accent); }
.settings-content { width: min(100%, 880px); min-width: 0; }
.settings-select { display: none; }
.settings-content .section-card {
  scroll-margin-top: 24px;
  margin-bottom: 18px;
  padding: clamp(22px, 2.5vw, 36px);
  background: color-mix(in srgb, var(--bg-elevated) 74%, var(--bg-content));
  box-shadow: none;
  border: 1px solid var(--separator);
  border-radius: 4px;
  border-top: 2px solid color-mix(in srgb, var(--accent) 56%, var(--separator));
}
.settings-content .section-card > h2 {
  margin: 0 0 14px;
  font-size: 20px;
  letter-spacing: -0.035em;
}
.settings-content .section-card > p.muted {
  max-width: 76ch;
  line-height: 1.6;
}
.settings-content .section-card > h2 svg {
  box-sizing: content-box;
  padding: 7px;
  border-radius: 3px;
  background: var(--accent-soft);
}
.custom-card { border-left: 3px solid var(--accent) !important; }
.theme-choices {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  margin: 16px 0 8px;
}
.theme-choice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 8px;
  border: 1px solid var(--separator);
  border-radius: var(--radius);
  background: transparent;
  color: var(--text);
  text-align: left;
  font-size: 12px;
  font-weight: 600;
}
.theme-choice.selected { border-color: var(--accent); background: var(--accent-soft); }
.theme-choice > svg { color: var(--accent); }
.theme-swatch {
  display: block;
  width: 100%;
  height: 32px;
  border-radius: var(--radius-sm);
  background: linear-gradient(115deg, var(--swatch-bg) 0 52%, var(--swatch-surface) 52% 78%, var(--swatch-accent) 78%);
}
.theme-current { margin: 6px 0 0; color: var(--text-2); font-size: 12px; }
@media (max-width: 1080px), (pointer: coarse) and (max-width: 1100px) {
  .settings-layout { display: block; }
  .settings-heading { min-height: 112px; margin: -8px 0 20px; padding: 18px; }
  .settings-nav { display: none; }
  .settings-select {
    position: sticky;
    top: 12px;
    z-index: 10;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 0;
    background: var(--bg-content);
    color: var(--text-2);
    font-size: 13px;
    font-weight: 600;
  }
  .settings-select select {
    flex: 1;
    min-width: 0;
    min-height: 40px;
    padding: 0 12px;
    border: 1px solid var(--separator);
    border-radius: 3px;
    background: var(--bg-elevated);
    color: var(--text);
  }
  .settings-content { max-width: none; }
  .theme-choices { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .settings-content .section-card { scroll-margin-top: calc(var(--safe-top) + 120px); }
}
@media (max-width: 760px), (pointer: coarse) and (max-width: 1100px) {
  .settings-select { top: calc(var(--safe-top) + 60px); }
}
.path {
  margin: 0 0 2px;
  font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
  font-size: 12.5px;
  word-break: break-all;
  user-select: text;
}
.pill:disabled {
  opacity: 0.45;
}
.error {
  color: var(--danger);
}
.warn {
  color: var(--warning);
  text-decoration: none;
}
.warn:hover {
  text-decoration: underline;
}
.presets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 18px;
}
.chip {
  height: 28px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--radius-lg);
  background: var(--bg-active);
  font-size: 12.5px;
}
.chip.on {
  background: var(--accent);
  color: #fff;
}
.small {
  font-size: 12.5px;
  line-height: 1.55;
}
.keys {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 8px 18px;
  margin: 0;
  font-size: 13px;
}
.keys dd {
  margin: 0;
  color: var(--text-2);
}
kbd {
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--bg-active);
  font-family: inherit;
  font-size: 12px;
}
.field-label {
  display: block;
  margin-top: 14px;
  font-size: 13px;
  font-weight: 600;
}
.relay {
  width: 100%;
  height: 36px;
  margin-top: 6px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: rgba(var(--fg-rgb), 0.07);
  font-size: 13px;
}
.link-btn {
  margin-left: 6px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font: inherit;
  text-decoration: underline;
}
</style>
