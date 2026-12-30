<script setup lang="ts">
import { useUiStore, type Route } from "@/stores/ui";

/**
 * Téléphone : la barre du bas ne porte plus d'onglets Albums et Artistes. Cette rangée
 * de puces relie toutes les vues de la bibliothèque (Morceaux, Albums, Artistes, Favoris,
 * Mon écoute, Télécharger) quel que l'écran où l'on se trouve.
 */
const ui = useUiStore();

const TABS: { route: Route; label: string }[] = [
  { route: { name: "songs" }, label: "Morceaux" },
  { route: { name: "albums" }, label: "Albums" },
  { route: { name: "artists" }, label: "Artistes" },
  { route: { name: "favorites" }, label: "Titres aimés" },
  { route: { name: "stats" }, label: "Mon écoute" },
  { route: { name: "download" }, label: "Télécharger" },
];
</script>

<template>
  <nav class="lib-nav" aria-label="Sections de la bibliothèque">
    <button
      v-for="tab in TABS"
      :key="tab.route.name"
      type="button"
      class="lib-chip"
      :class="{ on: ui.route.name === tab.route.name }"
      :aria-current="ui.route.name === tab.route.name ? 'page' : undefined"
      @click="ui.go(tab.route)"
    >
      {{ tab.label }}
    </button>
  </nav>
</template>

<style scoped>
/* Rangée défilante sous le titre, comme les filtres de l'accueil. */
.lib-nav {
  display: flex;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
  overflow-x: auto;
  scrollbar-width: none;
  overscroll-behavior-x: contain;
}
.lib-nav::-webkit-scrollbar {
  display: none;
}
.lib-chip {
  flex: none;
  height: 30px;
  padding: 0 13px;
  border: 1px solid var(--separator);
  border-radius: var(--radius-pill);
  background: rgba(var(--fg-rgb), 0.05);
  color: var(--text-2);
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
}
.lib-chip.on {
  border-color: transparent;
  background: var(--accent);
  color: var(--on-accent, #fff);
}
.lib-chip:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
</style>
