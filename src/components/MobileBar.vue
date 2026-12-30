<script setup lang="ts">
import { computed } from "vue";
import { useFriendsStore } from "@/stores/friends";
import { useUiStore, type Route } from "@/stores/ui";
import MiniPlayer from "./MiniPlayer.vue";
import Icon from "./Icon.vue";

// Téléphone : mini-lecteur interactif et onglets en bas d'écran.
const ui = useUiStore();

// Navigation simplifiée à 5 onglets (inspiré des grandes plateformes).
const TABS: { route: Route; label: string; icon: string }[] = [
  { route: { name: "recent" }, label: "Accueil", icon: "clock" },
  { route: { name: "search", query: "" }, label: "Recherche", icon: "search" },
  { route: { name: "songs" }, label: "Bibliothèque", icon: "album" },
  { route: { name: "playlists" }, label: "Playlists", icon: "playlist" },
  { route: { name: "profile" }, label: "Profil", icon: "user" },
];
const friends = useFriendsStore();
/** Messages non lus et demandes reçues. */
const pending = computed(() => friends.unreadTotal + friends.incoming.length);

function active(route: Route) {
  const name = ui.route.name;
  // « Bibliothèque » est actif pour Albums, Artistes, Morceaux, Favoris, Stats, Télécharger
  if (route.name === "songs") {
    return ["songs", "albums", "album", "artists", "favorites", "stats", "download"].includes(name);
  }
  if (route.name === "playlists") return name === "playlists" || name === "playlist";
  // « Profil » regroupe aussi les pages atteintes depuis le profil ou les réglages :
  // sinon aucun onglet n'est marqué actif (perte de aria-current).
  if (route.name === "profile") {
    return ["profile", "settings", "appearance", "friends", "shared", "activity", "avis", "devices", "duplicates", "voices", "spotify"].includes(name);
  }
  if (route.name === "search") return name === "search";
  return name === route.name;
}
</script>

<template>
  <div class="mobile-bar">
    <!-- Mini-player interactif avec gestes tactiles -->
    <MiniPlayer />
    <nav class="tabs" aria-label="Navigation">
      <button v-for="t in TABS" :key="t.route.name" type="button" class="tab" :class="{ on: active(t.route) }" :aria-current="active(t.route) ? 'page' : undefined" @click="ui.go(t.route)">
        <Icon :name="t.icon" :size="21" />
        <span>{{ t.label }}</span>
        <b v-if="t.route.name === 'profile' && pending" class="tab-badge" :aria-label="`${pending} message(s) ou demande(s)`">{{ pending }}</b>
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
.tabs {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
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
