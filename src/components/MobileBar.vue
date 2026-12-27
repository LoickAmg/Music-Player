<script setup lang="ts">
import { computed, ref } from "vue";
import { useFrame } from "@/lib/clock";
import { useFriendsStore } from "@/stores/friends";
import { usePlayerStore } from "@/stores/player";
import { useUiStore, type Route } from "@/stores/ui";
import Artwork from "./Artwork.vue";
import Icon from "./Icon.vue";

// Téléphone : mini-lecteur (touche pour ouvrir « À l'écoute ») et onglets en bas d'écran.
const player = usePlayerStore();
const ui = useUiStore();
const track = computed(() => player.currentTrack);
// Barre de progression mise à jour directement à chaque image (sans redessiner le composant).
const progress = ref<HTMLElement | null>(null);
useFrame((t) => {
  if (ui.nowPlayingOpen) return; // caché sous « À l'écoute »
  const d = track.value?.duration_secs ?? 0;
  if (progress.value) progress.value.style.transform = `scaleX(${d ? Math.min(1, player.positionAt(t) / d) : 0})`;
});

const TABS: { route: Route; label: string; icon: string }[] = [
  { route: { name: "recent" }, label: "Accueil", icon: "clock" },
  { route: { name: "albums" }, label: "Albums", icon: "album" },
  { route: { name: "artists" }, label: "Artistes", icon: "artist" },
  { route: { name: "songs" }, label: "Morceaux", icon: "songs" },
  { route: { name: "playlists" }, label: "Playlists", icon: "playlist" },
  { route: { name: "friends" }, label: "Proches", icon: "user" },
];
const friends = useFriendsStore();
/** Messages non lus et demandes reçues, sur l'onglet Proches. */
const pending = computed(() => friends.unreadTotal + friends.incoming.length);

function active(route: Route) {
  const name = ui.route.name;
  if (route.name === "albums") return name === "albums" || name === "album";
  if (route.name === "playlists") return name === "playlists" || name === "playlist";
  return name === route.name;
}
</script>

<template>
  <div class="mobile-bar">
    <div v-if="track" class="mini">
      <button type="button" class="mini-open" aria-label="Afficher « À l'écoute »" @click="ui.openNowPlaying()">
        <Artwork :track="track" eager class="mini-art" />
        <span class="mini-text">
          <span class="t">{{ track.title }}</span>
          <span class="a">{{ track.artist }}</span>
        </span>
      </button>
      <button type="button" class="mini-btn" :aria-label="player.isPaused ? 'Lire' : 'Pause'" @click.stop="player.togglePlayPause()">
        <Icon :name="player.isPaused ? 'play' : 'pause'" :size="24" />
      </button>
      <button type="button" class="mini-btn" aria-label="Suivant" @click.stop="player.next()">
        <Icon name="next" :size="22" />
      </button>
      <button type="button" class="mini-btn mini-close" aria-label="Fermer ce morceau" @click.stop="player.close()">
        <Icon name="close" :size="16" />
      </button>
      <span ref="progress" class="mini-progress" />
    </div>
    <nav class="tabs" aria-label="Navigation">
      <button v-for="t in TABS" :key="t.route.name" type="button" class="tab" :class="{ on: active(t.route) }" :aria-current="active(t.route) ? 'page' : undefined" @click="ui.go(t.route)">
        <Icon :name="t.icon" :size="21" />
        <span>{{ t.label }}</span>
        <b v-if="t.route.name === 'friends' && pending" class="tab-badge">{{ pending }}</b>
      </button>
    </nav>
  </div>
</template>

<style scoped>
.mobile-bar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 30;
  padding: 0 var(--safe-right) var(--safe-bottom) var(--safe-left);
  background: rgba(var(--bar-rgb), 0.94);
  backdrop-filter: blur(24px) saturate(1.4);
  border-top: 1px solid var(--separator);
}
.mini {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 8px 8px 0;
  padding: 7px 8px;
  border-radius: 12px;
  background: var(--bg-elevated);
  box-shadow: inset 0 0 0 1px var(--separator);
  overflow: hidden;
}
.mini-art {
  width: 42px;
  flex: none;
}
.mini-open {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1;
  min-width: 0;
  min-height: 42px;
  padding: 0;
  border: 0;
  background: transparent;
  text-align: left;
}
.mini-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.mini-text span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.t {
  font-weight: 600;
  font-size: 14px;
}
.a {
  font-size: 12.5px;
  color: var(--text-2);
}
.mini-btn {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  border: 0;
  border-radius: 50%;
  background: none;
  color: var(--text);
}
.mini-close {
  width: 32px;
  color: var(--text-2);
}
.mini-btn:active {
  background: var(--bg-active);
}
.mini-progress {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  background: var(--accent);
  transform-origin: left;
}
.tabs {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  padding: 4px 4px 6px;
}
.tab {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  min-height: 48px;
  padding: 5px 0 4px;
  border: 0;
  background: none;
  color: var(--text-3);
  font-size: 11px;
  font-weight: 600;
  transition: color 150ms var(--ease), transform 150ms var(--ease);
}
.tab:active { transform: scale(0.94); }
.tab {
  position: relative;
}
.tab.on {
  color: var(--accent);
}
.tab-badge {
  position: absolute;
  top: 2px;
  left: calc(50% + 6px);
  min-width: 16px;
  padding: 0 4px;
  border-radius: 8px;
  background: var(--danger-strong);
  color: #fff;
  font-size: 10px;
  line-height: 16px;
  text-align: center;
}
</style>
