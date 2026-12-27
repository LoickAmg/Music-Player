<script setup lang="ts">
import { computed, ref } from "vue";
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
      <p class="section-title">Bibliothèque</p>
      <button
        v-for="item in nav"
        :key="item.name"
        type="button"
        class="nav-item"
        :class="{ active: ui.route.name === item.name }"
        :aria-current="ui.route.name === item.name ? 'page' : undefined"
        @click="ui.go({ name: item.name })"
      >
        <Icon :name="item.icon" :size="17" class="ico" />
        {{ item.label }}
      </button>
    </nav>

    <nav class="section" aria-label="Proches">
      <p class="section-title">
        Proches
        <span
          v-if="friends.incoming.length + friends.unreadTotal"
          class="badge"
          :title="`${friends.incoming.length} demande(s), ${friends.unreadTotal} message(s) non lu(s)`"
          >{{ friends.incoming.length + friends.unreadTotal }}</span
        >
      </p>
      <button
        v-for="x in friends.listening.slice(0, 4)"
        :key="x.friend.code"
        type="button"
        class="nav-item friend"
        :title="`${x.friend.name} : ${x.status.title} · ${x.status.artist}`"
        @click="ui.go({ name: 'friends' })"
      >
        <FriendAvatar :name="x.friend.name" :src="x.friend.avatar" :size="22" :live="x.status.playing" />
        <span class="friend-text">
          <span class="friend-name">{{ x.friend.name }}</span>
          <span class="friend-track">{{ x.status.playing ? "♪ " : "❚❚ " }}{{ x.status.title }}</span>
        </span>
      </button>
      <button type="button" class="nav-item" :class="{ active: ui.route.name === 'friends' }" :aria-current="ui.route.name === 'friends' ? 'page' : undefined" @click="ui.go({ name: 'friends' })">
        <Icon name="user" :size="17" class="ico" />
        {{ friends.enabled ? (friends.friends.length ? "Tous mes proches" : "Ajouter des proches") : "Voir ce qu'écoutent mes proches" }}
      </button>
    </nav>
    </div>

    <nav class="section playlists" aria-label="Playlists">
      <p class="section-title">
        Playlists
        <span class="title-actions">
          <button type="button" class="add" title="Recevoir un partage (code)" aria-label="Recevoir un partage avec un code" @click="share.receiving = true">
            <Icon name="import" :size="14" />
          </button>
          <button type="button" class="add" title="Nouvelle playlist" aria-label="Nouvelle playlist" @click="newPlaylist">
            <Icon name="plus" :size="15" />
          </button>
        </span>
      </p>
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
    </nav>

    <div class="foot">
      <div v-if="library.scanning" class="scan" role="status">
        <span class="spinner" />
        <span>
          Analyse de la bibliothèque<span v-if="progress !== null"> · {{ progress }} %</span>
        </span>
      </div>
      <button v-if="avis.isAdmin" type="button" class="nav-item" :class="{ active: ui.route.name === 'avis' }" :aria-current="ui.route.name === 'avis' ? 'page' : undefined" @click="ui.go({ name: 'avis' })">
        <Icon name="check" :size="17" class="ico" />
        Avis reçus
        <span v-if="avis.fresh" class="badge">{{ avis.fresh }}</span>
      </button>
      <button type="button" class="nav-item feedback" @click="ui.feedback = true">
        <Icon name="lyrics" :size="17" class="ico" />
        Un avis ?
      </button>
      <button type="button" class="nav-item" :class="{ active: ui.route.name === 'settings' || ui.route.name === 'appearance' }" :aria-current="ui.route.name === 'settings' || ui.route.name === 'appearance' ? 'page' : undefined" @click="ui.go({ name: 'settings' })">
        <Icon name="settings" :size="17" class="ico" />
        Réglages
      </button>
      <div class="foot-row">
        <button type="button" class="nav-item" :class="{ active: ui.route.name === 'profile' }" :aria-current="ui.route.name === 'profile' ? 'page' : undefined" @click="ui.go({ name: 'profile' })">
          <span v-if="appearance.settings.profile.avatar" class="me"><img :src="appearance.assetUrl(appearance.settings.profile.avatar)" alt="" /></span>
          <Icon v-else name="user" :size="17" class="ico" />
          <span class="me-name">{{ appearance.settings.profile.name || "Mon profil" }}</span>
        </button>
        <button
          type="button"
          class="icon-btn"
          :title="appearance.light ? 'Passer en mode sombre' : 'Passer en mode clair'"
          :aria-label="appearance.light ? 'Passer en mode sombre' : 'Passer en mode clair'"
          @click="appearance.toggleScheme()"
        >
          <Icon :name="appearance.light ? 'moon' : 'sun'" :size="17" />
        </button>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.sidebar {
  display: grid;
  grid-template-rows: auto minmax(0, 3fr) minmax(72px, 2fr) auto;
  gap: 0;
  min-height: 0;
  overflow: hidden;
  padding: 16px 10px 10px;
  background: var(--bg-sidebar);
  border-right: 1px solid var(--separator);
}
.sidebar-main {
  min-height: 0;
  overflow-y: auto;
  padding-top: 2px;
  scrollbar-width: thin;
  overscroll-behavior: contain;
}
.search {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 36px;
  padding: 0 9px;
  margin: 0 4px 18px;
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
  margin-bottom: 18px;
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
.friend {
  gap: 9px;
}
.friend-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.2;
}
.friend-name {
  font-size: 12.5px;
}
.friend-track {
  font-size: 11px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.playlists {
  min-height: 72px;
  margin: 0 0 10px;
  padding: 9px 0 8px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  border-top: 1px solid var(--separator);
}
.section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 0 10px 6px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-2);
}
.title-actions {
  display: flex;
  gap: 2px;
}
.add {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 8px;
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
  gap: 10px;
  height: 40px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: none;
  text-align: left;
  font-size: 13.5px;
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
  width: 4px;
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
  width: 20px;
}
.ellipsis {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.empty {
  margin: 2px 10px;
  font-size: 12px;
  color: var(--text-3);
}
.foot {
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
  padding-bottom: var(--safe-bottom);
  border-top: 1px solid var(--separator);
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
  width: 22px;
  height: 22px;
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
  padding: 4px 10px;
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
</style>
