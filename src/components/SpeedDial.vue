<script setup lang="ts">
import { computed } from "vue";
import { useLibraryStore } from "@/stores/library";
import { usePlaylistsStore } from "@/stores/playlists";
import { usePlayerStore } from "@/stores/player";
import { useUiStore } from "@/stores/ui";
import { buildSpeedItems } from "@/lib/speedDial";
import Artwork from "./Artwork.vue";
import PlaylistCover from "./PlaylistCover.vue";
import Icon from "./Icon.vue";

const library = useLibraryStore();
const playlists = usePlaylistsStore();
const player = usePlayerStore();
const ui = useUiStore();

/**
 * Raccourcis visuels : les playlists de l'utilisateur, puis les albums les plus
 * récents, pour ouvrir ou lire en un appui sans passer par une liste.
 */
const items = computed(() => buildSpeedItems(playlists.items, library.albums));

function open(item: { id: string; type: "album" | "playlist" }) {
  if (item.type === "playlist") ui.go({ name: "playlist", id: item.id });
  else ui.go({ name: "album", key: item.id });
}

function play(item: { trackIds: string[]; type: "album" | "playlist"; id: string }) {
  if (!item.trackIds.length) return;
  void player.playQueue(item.trackIds, item.trackIds[0], item.type === "playlist" ? item.id : undefined);
}
</script>

<template>
  <section v-if="items.length" class="speed-dial" aria-label="Raccourcis">
    <div class="speed-head">
      <h2>Raccourcis</h2>
      <button type="button" class="speed-more" aria-label="Voir toutes les playlists" @click="ui.go({ name: 'playlists' })">
        <Icon name="next" :size="16" />
      </button>
    </div>
    <div class="speed-grid">
      <div v-for="item in items" :key="`${item.type}-${item.id}`" class="speed-cell" :class="item.type">
        <div class="speed-art" @click="open(item)">
          <Artwork v-if="item.coverTrack" :track="item.coverTrack" eager />
          <PlaylistCover v-else-if="item.type === 'playlist'" :name="item.title" :track-ids="item.trackIds" mini />
          <span v-else class="speed-fallback"><Icon name="album" :size="22" /></span>
          <button type="button" class="speed-play" :aria-label="`Lire ${item.title}`" @click.stop="play(item)">
            <Icon name="play" :size="14" />
          </button>
        </div>
        <button type="button" class="speed-open" @click="open(item)">
          <span class="speed-title">{{ item.title }}</span>
          <span v-if="item.subtitle" class="speed-sub">{{ item.subtitle }}</span>
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.speed-dial {
  margin-bottom: var(--space-5);
}
.speed-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--space-3);
}
.speed-head h2 {
  margin: 0;
  font-family: var(--font-display);
  font-size: 19px;
  font-weight: 700;
  color: var(--text);
}
.speed-more {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border: 0;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--accent);
}
.speed-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: var(--space-3) var(--space-2);
}
.speed-cell {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}
.speed-art {
  position: relative;
  aspect-ratio: 1;
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: var(--bg-elevated);
  box-shadow: inset 0 0 0 1px var(--separator);
  cursor: pointer;
}
.speed-art :deep(.art) {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.speed-fallback {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  color: var(--text-3);
}
/* Le bouton de lecture est toujours visible au doigt : sur écran tactile il n'y a pas
   de survol, et un bouton caché revient à ne pas pouvoir lancer depuis la grille.
   Masqué, il ne reçoit pas non plus les clics (un appui accidentel en bas-droite
   lancerait la lecture) ; il redevient actif au survol, au focus et au doigt. */
.speed-play {
  position: absolute;
  right: var(--space-1);
  bottom: var(--space-1);
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border: 0;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
  opacity: 0;
  pointer-events: none;
  transform: scale(0.85);
  transition: opacity 150ms var(--ease), transform 150ms var(--ease);
}
.speed-art:hover .speed-play,
.speed-play:focus-visible {
  opacity: 1;
  pointer-events: auto;
  transform: scale(1);
}
@media (pointer: coarse) {
  .speed-play {
    opacity: 1;
    pointer-events: auto;
    transform: scale(1);
  }
}
.speed-open {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  text-align: left;
}
.speed-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.speed-sub {
  font-size: 11.5px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.speed-play:focus-visible,
.speed-open:focus-visible,
.speed-more:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
@media (max-width: 320px) {
  .speed-grid {
    gap: var(--space-3) var(--space-1);
  }
  .speed-title {
    font-size: 11.5px;
  }
}
</style>
