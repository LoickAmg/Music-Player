<script setup lang="ts">
import { computed } from "vue";
import { formatDuration } from "@/lib/format";
import { useLibraryStore } from "@/stores/library";
import { usePlayerStore } from "@/stores/player";
import { useUiStore } from "@/stores/ui";
import Artwork from "./Artwork.vue";
import EndOfQueue from "./EndOfQueue.vue";
import Icon from "./Icon.vue";

// File d'attente : le morceau en cours et les suivants (panneau sur ordinateur, « À l'écoute »).
const player = usePlayerStore();
const library = useLibraryStore();
const ui = useUiStore();

const upNext = computed(() => {
  const start = player.queuePosition === null ? 0 : player.queuePosition + 1;
  return player.queueIds
    .slice(start, start + 300)
    .map((id, i) => ({ index: start + i, track: library.byId(id) }))
    .filter((e) => e.track !== null);
});
const remaining = computed(() => {
  const start = player.queuePosition === null ? 0 : player.queuePosition + 1;
  return Math.max(0, player.queueIds.length - start);
});
</script>

<template>
  <div class="queue" :class="{ touch: ui.isTouch }">
    <template v-if="player.currentTrack">
      <p class="q-title">En cours de lecture</p>
      <div class="q-item current">
        <Artwork :track="player.currentTrack" />
        <div class="q-text">
          <span class="q-t">{{ player.currentTrack.title }}</span>
          <span class="q-s">{{ player.currentTrack.artist }}</span>
        </div>
      </div>
    </template>
    <p class="q-title">
      À suivre <span class="count">{{ remaining }}</span>
    </p>
    <template v-if="!upNext.length">
      <p class="q-empty">Rien d'autre dans la file.</p>
      <!-- Pendant le dernier morceau : ajouter à la suite ; file finie : lancer directement. -->
      <EndOfQueue v-if="library.tracks.length" class="q-next" compact :mode="player.currentTrack ? 'enqueue' : 'play'" />
    </template>
    <div
      v-for="entry in upNext"
      :key="`${entry.index}-${entry.track!.id}`"
      class="q-item"
      @dblclick="player.playTrackNow(entry.track!.id)"
      @click="ui.isTouch && player.playTrackNow(entry.track!.id)"
    >
      <Artwork :track="entry.track" />
      <div class="q-text">
        <span class="q-t">{{ entry.track!.title }}</span>
        <span class="q-s">{{ entry.track!.artist }} · {{ formatDuration(entry.track!.duration_secs) }}</span>
      </div>
      <button type="button" class="icon-btn q-remove" aria-label="Retirer de la file" @click.stop="player.removeFromQueue(entry.index)">
        <Icon name="close" :size="13" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.queue {
  flex: 1;
  overflow-y: auto;
  padding: 6px 10px 20px;
}
.q-title {
  margin: 14px 8px 8px;
  font-size: 13px;
  font-weight: 700;
}
.count {
  margin-left: 4px;
  color: var(--text-3);
  font-weight: 500;
}
.q-next {
  margin-top: var(--space-3);
}
.q-empty {
  margin: 0 8px;
  color: var(--text-3);
  font-size: 12px;
}
.q-item {
  display: grid;
  grid-template-columns: 38px 1fr 28px;
  align-items: center;
  gap: 10px;
  padding: 5px 8px;
  border-radius: 7px;
}
.q-item:hover {
  background: var(--bg-hover);
}
.q-item.current .q-t {
  color: var(--accent);
}
.q-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.q-t,
.q-s {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.q-t {
  font-size: 13px;
}
.q-s {
  font-size: 11.5px;
  color: var(--text-2);
}
.q-remove {
  width: 26px;
  height: 26px;
  opacity: 0;
}
.q-item:hover .q-remove,
.touch .q-remove {
  opacity: 1;
}
</style>
