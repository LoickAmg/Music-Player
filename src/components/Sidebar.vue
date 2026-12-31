<script setup lang="ts">
import { computed, ref } from "vue";
import { remembered } from "@/lib/remember";
import { useAppearanceStore } from "@/stores/appearance";
import { useLibraryStore } from "@/stores/library";
import { usePlaylistsStore } from "@/stores/playlists";
import { useShareStore } from "@/stores/share";
import { useUiStore } from "@/stores/ui";
import Icon from "./Icon.vue";
import PlaylistCover from "./PlaylistCover.vue";
import FriendAvatar from "./FriendAvatar.vue";
import { useFriendsStore } from "@/stores/friends";
import { useAvisStore } from "@/stores/avis";

const ui = useUiStore();
const library = useLibraryStore();
const playlists = usePlaylistsStore();
const appearance = useAppearanceStore();
const share = useShareStore();
const friends = useFriendsStore();
const avis = useAvisStore();
const searchInput = ref<HTMLInputElement | null>(null);

defineExpose({ focusSearch: () => searchInput.value?.focus() });

const nav = [
  { name: "recent", label: "Ajouts récents", icon: "clock" },
  { name: "artists", label: "Artistes", icon: "artist" },
  { name: "albums", label: "Albums", icon: "album" },
  { name: "songs", label: "Morceaux", icon: "songs" },
  { name: "favorites", label: "Titres aimés", icon: "heart" },
  { name: "stats", label: "Mon écoute", icon: "stats" },
  { name: "download", label: "Télécharger", icon: "import" },
] as const;

const progress = computed(() => {
  const p = library.progress;
  if (!p || !p.total) return null;
  return Math.round((p.done / p.total) * 100);
});

function newPlaylist() {
  ui.playlistDialog = { mode: "create" };
}

// Sections repliables pour économiser de la place — l'état est gardé d'un lancement
// à l'autre (remembered ne stocke que des chaînes : "1" ouvert, "0" replié).
const sectionFlags = {
  library: remembered("mp:sidebar-biblio", "1", ["0", "1"]),
  friends: remembered("mp:sidebar-proches", "1", ["0", "1"]),
  playlists: remembered("mp:sidebar-playlists", "1", ["0", "1"]),
} as const;
type SectionKey = keyof typeof sectionFlags;
const sections = computed(() => ({
  library: sectionFlags.library.value === "1",
  friends: sectionFlags.friends.value === "1",
  playlists: sectionFlags.playlists.value === "1",
}));
function toggleSection(key: SectionKey) {
  sectionFlags[key].value = sectionFlags[key].value === "1" ? "0" : "1";
}
</script>

<template>
  <aside class="sidebar">
    <label class="search fieldbox">
      <Icon name="search" :size="15" />
      <input
        ref="searchInput"
        :value="ui.search"
        type="search"
        placeholder="Rechercher"
        aria-label="Rechercher dans la bibliothèque"
        @input="ui.setSearch(($event.target as HTMLInputElement).value)"
        @click="ui.reopenSearch()"
        @keydown.enter="ui.reopenSearch()"
        @keydown.esc="ui.setSearch(''); ($event.target as HTMLInputElement).blur()"
      />
    </label>

    <div class="sidebar-main">
    <nav class="section" aria-label="Bibliothèque">
      <div class="section-title">
        <button
          type="button"
          class="section-toggle"
          :aria-expanded="sections.library"
          aria-controls="sec-biblio"
          @click="toggleSection('library')"
        >
          <span>Bibliothèque</span>
          <span class="chevron" :class="{ open: sections.library }" aria-hidden="true">▾</span>
        </button>
      </div>
      <div v-show="sections.library" id="sec-biblio" class="section-content">
        <button
          v-for="item in nav"
          :key="item.name"
          type="button"
          class="nav-item"
          :class="{ active: ui.route.name === item.name }"
          :aria-current="ui.route.name === item.name ? 'page' : undefined"
          @click="ui.go({ name: item.name })"
        >
          <Icon :name="item.icon" :size="16" class="ico" />
          {{ item.label }}
        </button>
      </div>
    </nav>
    </div>

    <!-- Proches est hors de la zone qui défile : la section reste toujours visible,
         la bibliothèque scrolle à sa place. -->
    <nav class="section friends" aria-label="Proches">
      <div class="section-title">
        <button
          type="button"
          class="section-toggle"
          :aria-expanded="sections.friends"
          aria-controls="sec-proches"
          @click="toggleSection('friends')"
        >
          <span>
            Proches
            <span
              v-if="friends.incoming.length + friends.unreadTotal"
              class="badge"
              :title="`${friends.incoming.length} demande(s), ${friends.unreadTotal} message(s) non lu(s)`"
              >{{ friends.incoming.length + friends.unreadTotal }}</span
            >
          </span>
          <span class="chevron" :class="{ open: sections.friends }" aria-hidden="true">▾</span>
        </button>
      </div>
      <div v-show="sections.friends" id="sec-proches" class="section-content">
        <button
          v-for="x in friends.listening.slice(0, 4)"
          :key="x.friend.code"
          type="button"
          class="nav-item friend"
          :title="`${x.friend.name} : ${x.status.title} · ${x.status.artist}`"
          @click="ui.go({ name: 'friends' })"
        >
          <FriendAvatar :name="x.friend.name" :src="x.friend.avatar" :size="20" :live="x.status.playing" />
          <span class="friend-text">
            <span class="friend-name">{{ x.friend.name }}</span>
            <span class="friend-track">{{ x.status.playing ? "♪ " : "❚❚ " }}{{ x.status.title }}</span>
          </span>
        </button>
        <button type="button" class="nav-item" :class="{ active: ui.route.name === 'friends' }" :aria-current="ui.route.name === 'friends' ? 'page' : undefined" @click="ui.go({ name: 'friends' })">
          <Icon name="user" :size="16" class="ico" />
          {{ friends.enabled ? (friends.friends.length ? "Tous mes proches" : "Ajouter des proches") : "Voir ce qu'écoutent mes proches" }}
        </button>
      </div>
    </nav>

    <nav class="section playlists" aria-label="Playlists">
      <div class="section-title">
        <button
          type="button"
          class="section-toggle"
          :aria-expanded="sections.playlists"
          aria-controls="sec-playlists"
          @click="toggleSection('playlists')"
        >
          <span>Playlists</span>
          <span class="chevron" :class="{ open: sections.playlists }" aria-hidden="true">▾</span>
        </button>
        <span class="title-actions">
          <button type="button" class="add" title="Recevoir un partage (code)" aria-label="Recevoir un partage avec un code" @click.stop="share.receiving = true">
            <Icon name="import" :size="13" />
          </button>
          <button type="button" class="add" title="Nouvelle playlist" aria-label="Nouvelle playlist" @click.stop="newPlaylist">
            <Icon name="plus" :size="14" />
          </button>
        </span>
      </div>
      <div v-show="sections.playlists" id="sec-playlists" class="section-content">
        <button
          v-for="p in playlists.items"
          :key="p.id"
          type="button"
          class="nav-item"
          :class="{ active: ui.route.name === 'playlist' && ui.route.id === p.id }"
          :aria-current="ui.route.name === 'playlist' && ui.route.id === p.id ? 'page' : undefined"
          @click="ui.go({ name: 'playlist', id: p.id })"
        >
          <PlaylistCover :name="p.name" :theme="p.theme" :styling="p.style" :track-ids="p.track_ids" mini class="pl-thumb" />
          <span class="ellipsis">{{ p.name }}</span>
        </button>
        <p v-if="!playlists.items.length" class="empty">Aucune playlist pour l'instant.</p>
      </div>
    </nav>

    <div class="foot">
      <div v-if="library.scanning" class="scan" role="status">
        <span class="spinner" />
        <span>
          Analyse de la bibliothèque<span v-if="progress !== null"> · {{ progress }} %</span>
        </span>
      </div>
      <div class="foot-actions">
        <button v-if="avis.isAdmin" type="button" class="nav-item icon-only" :class="{ active: ui.route.name === 'avis' }" :aria-current="ui.route.name === 'avis' ? 'page' : undefined" aria-label="Avis reçus" :title="`Avis reçus${avis.fresh ? ` (${avis.fresh})` : ''}`" @click="ui.go({ name: 'avis' })">
          <Icon name="check" :size="16" class="ico" />
          <span v-if="avis.fresh" class="badge badge-float" aria-hidden="true">{{ avis.fresh }}</span>
        </button>
        <button type="button" class="nav-item icon-only" aria-label="Un avis ?" title="Un avis ?" @click="ui.feedback = true">
          <Icon name="lyrics" :size="16" class="ico" />
        </button>
        <button type="button" class="nav-item icon-only" :class="{ active: ui.route.name === 'settings' || ui.route.name === 'appearance' }" :aria-current="ui.route.name === 'settings' || ui.route.name === 'appearance' ? 'page' : undefined" aria-label="Réglages" title="Réglages" @click="ui.go({ name: 'settings' })">
          <Icon name="settings" :size="16" class="ico" />
        </button>
      </div>
      <div class="foot-row">
        <button type="button" class="nav-item" :class="{ active: ui.route.name === 'profile' }" :aria-current="ui.route.name === 'profile' ? 'page' : undefined" @click="ui.go({ name: 'profile' })">
          <span v-if="appearance.settings.profile.avatar" class="me"><img :src="appearance.assetUrl(appearance.settings.profile.avatar)" alt="" /></span>
          <Icon v-else name="user" :size="16" class="ico" />
          <span class="me-name">{{ appearance.settings.profile.name || "Mon profil" }}</span>
        </button>
        <button
          type="button"
          class="icon-btn"
          :title="appearance.light ? 'Passer en mode sombre' : 'Passer en mode clair'"
          :aria-label="appearance.light ? 'Passer en mode sombre' : 'Passer en mode clair'"
          @click="appearance.toggleScheme()"
        >
          <Icon :name="appearance.light ? 'moon' : 'sun'" :size="16" />
        </button>
      </div>
    </div>
  </aside>
</template>

<style scoped>
/* Mise en page en colonne : recherche et pied fixes, la bibliothèque scrolle,
   Proches reste ancré (jamais sous le pli) et les playlists ont leur propre
   défilement borné — plus de zone « 3fr » à moitié vide. */
.sidebar {
  display: flex;
  flex-direction: column;
  gap: 0;
  min-height: 0;
  overflow: hidden;
  padding: 12px 8px 8px;
  background: var(--bg-sidebar);
  border-right: 1px solid var(--separator);
}
.sidebar-main {
  flex: 1 1 auto;
  min-height: 96px;
  overflow-y: auto;
  scrollbar-width: thin;
  overscroll-behavior: contain;
}
/* Proches : hauteur naturelle, jamais coupée ; plafond de secours (avec
   défilement interne) seulement si la fenêtre devient minuscule. */
.friends {
  flex: 0 0 auto;
  max-height: 42%;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.search {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  padding: 0 8px;
  margin: 0 0 10px;
  border-radius: 7px;
  background: rgba(var(--fg-rgb), 0.07);
  color: var(--text-2);
  box-shadow: inset 0 0 0 0.5px rgba(var(--fg-rgb), 0.06);
}
.search:focus-within {
  box-shadow: 0 0 0 2px var(--accent);
}
.search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: none;
  font-size: 13px;
}
.search input::-webkit-search-cancel-button {
  filter: invert(1) opacity(0.5);
}
.section {
  display: flex;
  flex-direction: column;
  gap: 1px;
  flex-shrink: 0;
  margin-bottom: 12px;
}
.section-content {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.chevron {
  font-size: 10px;
  color: var(--text-3);
  transition: transform 150ms var(--ease);
  cursor: pointer;
}
.chevron.open {
  transform: rotate(0deg);
}
.chevron:not(.open) {
  transform: rotate(-90deg);
}
.badge {
  min-width: 16px;
  padding: 0 5px;
  border-radius: 8px;
  background: var(--accent);
  color: #fff;
  font-size: 10.5px;
  line-height: 16px;
  text-align: center;
}
.badge-float {
  position: absolute;
  top: 4px;
  right: 4px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  font-size: 9px;
  line-height: 14px;
}
.friend {
  gap: 8px;
}
.friend-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.2;
}
.friend-name {
  font-size: 12px;
}
.friend-track {
  font-size: 10.5px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* Playlists : hauteur naturelle (plus de moitié de colonne gaspillée), bornée
   à 34 % de la sidebar avec défilement interne au-delà. */
.playlists {
  flex: 0 1 auto;
  min-height: 120px;
  max-height: 34%;
  margin: 0 0 8px;
  padding: 6px 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  border-top: 1px solid var(--separator);
}
.section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-1);
  margin: 0 8px 4px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-2);
}
/* Le titre de section est un vrai bouton : focusable, annoncé avec son état replié. */
.section-toggle {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding: 3px 0;
  border: 0;
  background: none;
  font: inherit;
  letter-spacing: inherit;
  text-transform: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.section-toggle:hover {
  color: var(--text);
}
.section-toggle:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: 4px;
}
.title-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}
.add {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-2);
}
.add:hover {
  color: var(--text);
  background: var(--bg-hover);
}
.nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 9px;
  height: 34px;
  padding: 0 8px;
  border: 0;
  border-radius: 7px;
  background: none;
  text-align: left;
  font-size: 13px;
  min-width: 0;
  transition: background-color 150ms var(--ease), color 150ms var(--ease), transform 150ms var(--ease);
}
.nav-item:active { transform: scale(0.985); }
.nav-item:hover {
  background: var(--bg-hover);
}
.nav-item.active {
  background: var(--bg-active);
  color: var(--text);
  font-weight: 650;
}
.nav-item.active::before {
  content: "";
  position: absolute;
  left: 0;
  top: 6px;
  bottom: 6px;
  width: 3px;
  background: var(--accent);
  clip-path: polygon(0 0, 100% 0, 65% 100%, 0 100%);
}
.ico {
  flex: none;
  color: var(--text-2);
}
.nav-item.active .ico { color: var(--accent); }
.pl-thumb {
  flex: none;
  width: 18px;
}
.ellipsis {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.empty {
  margin: 2px 8px;
  font-size: 12px;
  color: var(--text-3);
}
.foot {
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  gap: 4px;
  padding-top: 6px;
  padding-bottom: var(--safe-bottom);
  border-top: 1px solid var(--separator);
}
.foot-actions {
  display: flex;
  gap: 2px;
}
.foot-actions .nav-item.icon-only {
  flex: 1;
  justify-content: center;
  padding: 0;
}
.foot-row {
  display: flex;
  align-items: center;
  gap: var(--space-1);
}
.foot-row .nav-item {
  flex: 1;
  min-width: 0;
}
.me {
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  overflow: hidden;
}
.me img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.me-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scan {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 4px 8px;
  font-size: 12px;
  color: var(--text-2);
}
.spinner {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 2px solid rgba(var(--fg-rgb), 0.15);
  border-top-color: var(--accent);
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

/* ---------------------------------------------------------------- scrollbars */
/* Fines et invisibles au repos : le pouce n'apparaît qu'au survol de la zone
   (pas de flèches, pas de 17 px qui bouffent la largeur). scrollbar-color
   couvre Firefox, les pseudo-elements WebKit le navigateur Chromium/WebView2. */
.sidebar-main,
.friends,
.playlists {
  scrollbar-width: thin;
  scrollbar-color: rgba(var(--fg-rgb), 0.3) transparent;
}
.sidebar-main::-webkit-scrollbar,
.friends::-webkit-scrollbar,
.playlists::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}
.sidebar-main::-webkit-scrollbar-track,
.friends::-webkit-scrollbar-track,
.playlists::-webkit-scrollbar-track {
  background: transparent;
}
.sidebar-main::-webkit-scrollbar-thumb,
.friends::-webkit-scrollbar-thumb,
.playlists::-webkit-scrollbar-thumb {
  background: rgba(var(--fg-rgb), 0.3);
  border: 2px solid transparent;
  border-radius: 99px;
  background-clip: padding-box;
}
/* Au repos : pouce effacé (il revient dès qu'on entre dans la zone). */
.sidebar-main:not(:hover)::-webkit-scrollbar-thumb,
.friends:not(:hover)::-webkit-scrollbar-thumb,
.playlists:not(:hover)::-webkit-scrollbar-thumb {
  background: transparent;
  background-clip: padding-box;
}
</style>
