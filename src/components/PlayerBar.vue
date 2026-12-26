<script setup lang="ts">
import { computed, ref } from "vue";
import { useNow } from "@/lib/clock";
import { formatDuration } from "@/lib/format";
import { useActivityStore } from "@/stores/activity";
import { usePlayerStore } from "@/stores/player";
import { useAppearanceStore } from "@/stores/appearance";
import { useUiStore } from "@/stores/ui";
import { albumKey } from "@/stores/library";
import Artwork from "./Artwork.vue";
import Icon from "./Icon.vue";
import SeekBar from "./SeekBar.vue";
import SkipButton from "./SkipButton.vue";

const player = usePlayerStore();
const ui = useUiStore();
const appearance = useAppearanceStore();
const activity = useActivityStore();
const now = useNow();

const track = computed(() => player.currentTrack);
const duration = computed(() => track.value?.duration_secs ?? 0);
// Position visée pendant qu'on fait glisser la barre (affichée à la place de la position).
const dragging = ref<number | null>(null);
// À la seconde près : le texte ne change qu'une fois par seconde (pas de rendu à chaque image).
const position = computed(() => Math.floor(dragging.value ?? player.positionAt(now.value)));

const lastVolume = ref(1);
function toggleMute() {
  if (player.volume > 0) {
    lastVolume.value = player.volume;
    void player.setVolume(0);
  } else {
    void player.setVolume(lastVolume.value || 1);
  }
}
</script>

<template>
  <header class="player-bar">
    <div class="transport">
      <button type="button" class="icon-btn" :class="{ on: player.shuffle }" title="Aléatoire" aria-label="Aléatoire" :aria-pressed="player.shuffle" @click="player.setShuffle(!player.shuffle)">
        <Icon name="shuffle" :size="17" />
      </button>
      <SkipButton :seconds="-10" :size="18" />
      <button type="button" class="icon-btn big" title="Précédent" aria-label="Précédent" :disabled="!track" @click="player.previous()">
        <Icon name="prev" :size="20" />
      </button>
      <button type="button" class="icon-btn play" :title="player.isPaused ? 'Lire' : 'Pause'" :aria-label="player.isPaused ? 'Lire' : 'Pause'" :disabled="!track" @click="player.togglePlayPause()">
        <Icon :name="player.isPaused ? 'play' : 'pause'" :size="26" />
      </button>
      <button type="button" class="icon-btn big" title="Suivant" aria-label="Suivant" :disabled="!track" @click="player.next()">
        <Icon name="next" :size="20" />
      </button>
      <SkipButton :seconds="10" :size="18" />
      <button type="button" class="icon-btn repeat" :class="{ on: player.repeat !== 'off' }" :title="`Répéter : ${player.repeat === 'off' ? 'non' : player.repeat === 'all' ? 'tout' : 'ce morceau'}`" :aria-label="`Répéter : ${player.repeat === 'off' ? 'non' : player.repeat === 'all' ? 'tout' : 'ce morceau'}`" @click="player.cycleRepeat()">
        <Icon name="repeat" :size="17" />
        <span v-if="player.repeat === 'one'" class="one">1</span>
      </button>
    </div>

    <div class="lcd" :class="{ empty: !track }">
      <template v-if="track">
        <button type="button" class="lcd-art" title="Afficher « À l'écoute »" aria-label="Afficher « À l'écoute »" @click="ui.openNowPlaying()">
          <Artwork :track="track" :radius="4" eager />
          <span class="expand"><Icon name="expand" :size="16" /></span>
        </button>
        <div class="lcd-body">
          <div class="lcd-text">
            <span class="lcd-title">{{ track.title }}</span>
            <span class="lcd-sub">
              <button type="button" class="lcd-link" @click="ui.go({ name: 'artists', artist: track.artist })">{{ track.artist }}</button>
              <template v-if="track.album !== 'Album inconnu'">
                <span class="dash"> — </span>
                <button type="button" class="lcd-link" @click="ui.go({ name: 'album', key: albumKey(track) })">{{ track.album }}</button>
              </template>
            </span>
          </div>
          <div class="times">
            <span>{{ formatDuration(position) }}</span>
            <span>-{{ formatDuration(Math.max(0, duration - position)) }}</span>
          </div>
          <SeekBar variant="lcd" @dragging="dragging = $event" />
        </div>
        <button type="button" class="lcd-close" title="Fermer ce morceau" aria-label="Fermer ce morceau" @click="player.close()">
          <Icon name="close" :size="13" />
        </button>
      </template>
      <div v-else class="lcd-idle"><Icon name="note" :size="22" /></div>
    </div>

    <div class="right">
      <div class="volume">
        <button type="button" class="icon-btn" :aria-label="player.volume > 0 ? 'Couper le son' : 'Rétablir le son'" @click="toggleMute">
          <Icon :name="player.volume > 0 ? 'volume' : 'mute'" :size="17" />
        </button>
        <input
          type="range"
          min="0"
          max="1"
          step="0.01"
          :value="player.volume"
          :style="{ '--v': `${player.volume * 100}%` }"
          aria-label="Volume"
          @input="player.setVolume(Number(($event.target as HTMLInputElement).value))"
        />
      </div>
      <button
        type="button"
        class="icon-btn"
        :title="appearance.light ? 'Mode sombre' : 'Mode clair'"
        :aria-label="appearance.light ? 'Passer en mode sombre' : 'Passer en mode clair'"
        @click="appearance.toggleScheme()"
      >
        <Icon :name="appearance.light ? 'moon' : 'sun'" :size="17" />
      </button>
      <button
        v-if="player.currentTrack"
        type="button"
        class="icon-btn"
        title="Ajouter à des playlists"
        aria-label="Ajouter à des playlists"
        @click="ui.addToPlaylists = [player.currentTrack.id]"
      >
        <Icon name="playlist" :size="18" />
      </button>
      <button type="button" class="icon-btn" :class="{ on: ui.panel === 'lyrics' }" title="Paroles" aria-label="Paroles" :aria-pressed="ui.panel === 'lyrics'" @click="ui.togglePanel('lyrics')">
        <Icon name="lyrics" :size="18" />
      </button>
      <button
        v-if="activity.hasHistory"
        type="button"
        class="icon-btn activity"
        :class="{ on: ui.route.name === 'activity', busy: activity.count > 0 }"
        :title="activity.count ? `Activité : ${activity.count} en cours` : 'Activité'"
        :aria-label="activity.count ? `Activité : ${activity.count} en cours` : 'Activité'"
        @click="ui.go({ name: 'activity' })"
      >
        <Icon name="activity" :size="18" />
        <span v-if="activity.count" class="count" aria-hidden="true">{{ activity.count }}</span>
      </button>
      <button type="button" class="icon-btn" :class="{ on: ui.panel === 'queue' }" title="À suivre" aria-label="À suivre" :aria-pressed="ui.panel === 'queue'" @click="ui.togglePanel('queue')">
        <Icon name="queue" :size="18" />
      </button>
    </div>
  </header>
</template>

<style scoped>
.activity {
  position: relative;
}
.activity.busy {
  color: var(--accent);
}
.activity .count {
  position: absolute;
  top: 0;
  right: 0;
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: 8px;
  background: var(--accent);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  line-height: 15px;
  text-align: center;
}
.player-bar {
  display: grid;
  grid-template-columns: minmax(170px, 1fr) minmax(240px, 560px) minmax(170px, 1fr);
  align-items: center;
  gap: 18px;
  height: 64px;
  padding: 0 18px;
  background: rgb(var(--bar-rgb));
  border-bottom: 1px solid var(--separator);
  position: relative;
  z-index: 5;
}
.transport {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.icon-btn.big {
  width: 36px;
  height: 36px;
  color: var(--text);
}
.icon-btn.play {
  width: 42px;
  height: 42px;
  color: var(--on-accent);
  background: var(--accent);
}
.icon-btn.play:active,
.icon-btn.big:active {
  transform: scale(0.9);
}
.repeat {
  position: relative;
}
.one {
  position: absolute;
  top: 4px;
  right: 4px;
  font-size: 8px;
  font-weight: 800;
}
.lcd {
  display: flex;
  align-items: stretch;
  height: 48px;
  border-radius: var(--radius);
  background: rgba(var(--fg-rgb), 0.06);
  box-shadow: inset 0 0 0 0.5px rgba(var(--fg-rgb), 0.08);
  overflow: hidden;
}
.lcd-close {
  flex: none;
  width: 26px;
  border: 0;
  background: none;
  color: var(--text-3);
}
.lcd-close:hover {
  color: var(--text);
  background: rgba(var(--fg-rgb), 0.08);
}
.lcd-idle {
  flex: 1;
  display: grid;
  place-items: center;
  color: var(--text-3);
}
.lcd-art {
  position: relative;
  flex: none;
  width: 48px;
  padding: 0;
  border: 0;
  background: none;
}
.lcd-art :deep(.art) {
  border-radius: 0 !important;
  height: 100%;
}
.expand {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.5);
  opacity: 0;
  transition: opacity 0.15s;
}
.lcd-art:hover .expand {
  opacity: 1;
}
.lcd-body {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 0 14px 4px;
  text-align: center;
}
.lcd-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.lcd-title,
.lcd-sub {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lcd-title {
  font-size: 13px;
  font-weight: 600;
}
.lcd-sub {
  font-size: 12px;
  color: var(--text-2);
}
.lcd-link {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
}
.lcd-link:hover {
  color: var(--text);
  text-decoration: underline;
}
.times {
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: 5px;
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.2s;
}
.lcd:hover .times {
  opacity: 1;
}
.right {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-1);
}
.volume {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-right: 10px;
}
.volume input {
  appearance: none;
  width: 96px;
  height: 4px;
  border-radius: 2px;
  background: linear-gradient(to right, var(--text-2) var(--v), rgba(var(--fg-rgb), 0.15) var(--v));
}
.volume input::-webkit-slider-thumb {
  appearance: none;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.5);
}
</style>
