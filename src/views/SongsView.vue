<script setup lang="ts">
import PageHeading from "@/components/PageHeading.vue";
import { computed } from "vue";
import { formatCollection, formatDuration } from "@/lib/format";
import { SORT_KEYS, SORTS, sortTracks, type SortKey } from "@/lib/trackSort";
import { remembered } from "@/lib/remember";
import { useLibraryStore } from "@/stores/library";
import { usePlayerStore } from "@/stores/player";
import FastScroll from "@/components/FastScroll.vue";
import Icon from "@/components/Icon.vue";
import TrackRow from "@/components/TrackRow.vue";
import VirtualList from "@/components/VirtualList.vue";
import { useSelectionPool } from "@/lib/selection";
import { useUiStore } from "@/stores/ui";

const library = useLibraryStore();
const player = usePlayerStore();

type Key = SortKey;
// Le tri choisi reste d'une visite à l'autre.
const sortKey = remembered<Key>("mp:tri-morceaux", "title", SORT_KEYS);
const order = remembered<"asc" | "desc">("mp:tri-morceaux-sens", "asc", ["asc", "desc"]);
const ascending = computed({
  get: () => order.value === "asc",
  set: (on: boolean) => {
    order.value = on ? "asc" : "desc";
  },
});

const sortId = computed({
  get: () => SORTS.find((s) => s.key === sortKey.value && s.ascending === ascending.value)?.id ?? "",
  set: (id: string) => {
    const s = SORTS.find((x) => x.id === id);
    if (!s) return;
    sortKey.value = s.key;
    ascending.value = s.ascending;
  },
});

const tracks = computed(() => sortTracks(library.tracks, sortKey.value, ascending.value));
const ui = useUiStore();
useSelectionPool(() => tracks.value.map((t) => t.id));

function sortBy(key: Key) {
  if (sortKey.value === key) ascending.value = !ascending.value;
  else {
    sortKey.value = key;
    ascending.value = true;
  }
}

// Défilement rapide : repère affiché selon le tri choisi.
function fastLabel(index: number): string {
  const t = tracks.value[index];
  if (!t) return "";
  if (sortKey.value === "duration") return formatDuration(t.duration_secs);
  if (sortKey.value === "added") return new Date(t.added_secs * 1000).toLocaleDateString("fr-FR", { month: "short", year: "numeric" });
  const text = sortKey.value === "artist" ? t.artist : sortKey.value === "album" ? t.album : t.title;
  return text.trim().charAt(0).toUpperCase();
}

function play(index: number) {
  const ids = tracks.value.map((t) => t.id);
  void player.playQueue(ids, ids[index]);
}
</script>

<template>
  <div class="page">
    <PageHeading eyebrow="Bibliothèque" title="Morceaux" :description="formatCollection(library.tracks.length, library.totalDuration)">
      <div class="top-actions">
        <label class="sort">
          <span class="muted">Trier</span>
          <select v-model="sortId" class="fieldbox" aria-label="Trier les morceaux">
            <option v-if="!sortId" value="" disabled>Personnalisé</option>
            <option v-for="s in SORTS" :key="s.id" :value="s.id">{{ s.label }}</option>
          </select>
        </label>
        <button type="button" class="pill pill-ghost" :class="{ on: ui.selecting }" @click="ui.selecting ? ui.clearSelection() : ui.startSelection()">
          <Icon name="check" :size="15" /> {{ ui.selecting ? "Terminer" : "Sélectionner" }}
        </button>
        <button type="button" class="pill pill-ghost" @click="player.playShuffled(tracks.map((t) => t.id))">
          <Icon name="shuffle" :size="15" /> Tout en aléatoire
        </button>
      </div>
    </PageHeading>
    <div class="header" role="row">
      <span />
      <button v-for="col in (['title', 'artist', 'album', 'duration'] as const)" :key="col" type="button" :class="[col, { on: sortKey === col }]" @click="sortBy(col)">
        {{ { title: "Titre", artist: "Artiste", album: "Album", duration: "Durée" }[col] }}
        <span v-if="sortKey === col" class="arrow">{{ ascending ? "▲" : "▼" }}</span>
      </button>
      <span />
    </div>
    <VirtualList :items="tracks" :row-height="52">
      <template #default="{ item, index }">
        <TrackRow :track="item" :index="index" striped @play="play(index)" />
      </template>
    </VirtualList>
    <FastScroll :count="tracks.length" :label="fastLabel" />
  </div>
</template>

<style scoped>
.top-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
}
.sort {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: 13px;
}
.sort select {
  height: 34px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: var(--bg-active);
  color: var(--text);
  font-size: 13px;
}
.top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
}
.header {
  position: sticky;
  top: -1px;
  z-index: 2;
  display: grid;
  grid-template-columns: 44px minmax(0, 2.2fr) minmax(0, 1.4fr) minmax(0, 1.4fr) 56px 32px;
  gap: var(--space-3);
  padding: 8px 10px;
  background: var(--bg-content);
  border-bottom: 1px solid var(--separator);
}
.header button {
  padding: 0;
  border: 0;
  background: none;
  text-align: left;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}
.header button.on {
  color: var(--text);
}
.header .duration {
  text-align: right;
}
.arrow {
  font-size: 8px;
  margin-left: 3px;
}
@media (max-width: 760px), (pointer: coarse) and (max-width: 1100px) {
  .top {
    flex-direction: column;
    gap: var(--space-2);
    margin-bottom: var(--space-3);
  }
  .top-actions {
    justify-content: flex-start;
  }
  .header {
    display: none;
  }
}
</style>
