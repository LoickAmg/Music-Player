<script setup lang="ts">
import type { Album } from "@/lib/types";
import { usePlayerStore } from "@/stores/player";
import { useUiStore } from "@/stores/ui";
import Artwork from "./Artwork.vue";
import Icon from "./Icon.vue";

const props = defineProps<{ album: Album }>();
const player = usePlayerStore();
const ui = useUiStore();

function play() {
  const ids = props.album.tracks.map((t) => t.id);
  void player.playQueue(ids, ids[0]);
}
</script>

<template>
  <div class="album-card">
    <div class="cover-wrap">
      <button type="button" class="cover" :aria-label="`Ouvrir ${album.title}`" @click="ui.go({ name: 'album', key: album.key })">
        <Artwork :track="album.coverTrack" :label="album.title" />
      </button>
      <button type="button" class="play" :aria-label="`Lire ${album.title}`" @click="play">
        <Icon name="play" :size="16" />
      </button>
    </div>
    <button type="button" class="title" @click="ui.go({ name: 'album', key: album.key })">{{ album.title }}</button>
    <button type="button" class="artist" @click="ui.go({ name: 'artists', artist: album.artist })">{{ album.artist }}</button>
  </div>
</template>

<style scoped>
.album-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.cover-wrap { position: relative; }
.cover {
  position: relative;
  width: 100%;
  padding: 0;
  border: 0;
  background: none;
  transition: transform 0.18s var(--ease);
}
@media (hover: hover) {
  .cover:hover { transform: translateY(-2px); }
  .cover:hover :deep(.art) { box-shadow: 0 12px 28px rgba(0, 0, 0, 0.35); }
}
.cover:active { transform: scale(0.985); }
.play {
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: 0;
  background: var(--accent);
  color: var(--on-accent);
  opacity: 0;
  transform: scale(0.9);
  transition: opacity 0.16s var(--ease), transform 0.16s var(--ease), background 0.16s;
}
.cover-wrap:hover .play, .cover-wrap:focus-within .play {
  opacity: 1;
  transform: none;
}
.play:hover {
  background: var(--accent);
}
.title,
.artist {
  padding: 0;
  border: 0;
  background: none;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.title {
  margin-top: 12px;
  font-size: 14px;
  font-weight: 650;
  color: var(--text);
}
.artist {
  font-size: 12.5px;
  color: var(--text-2);
}
.artist:hover {
  text-decoration: underline;
}
@media (hover: none) {
  .play { opacity: 1; transform: none; }
}
</style>
