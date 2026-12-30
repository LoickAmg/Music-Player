<script setup lang="ts">
import { computed, ref } from "vue";
import { useFrame } from "@/lib/clock";
import { usePlayerStore } from "@/stores/player";
import { useUiStore } from "@/stores/ui";
import Artwork from "./Artwork.vue";
import Icon from "./Icon.vue";

/**
 * Mini-player mobile interactif.
 * - Swipe up : ouvrir « À l'écoute »
 * - Swipe left/right : changer de morceau
 * - Tap sur la barre de progression : seek
 */
const player = usePlayerStore();
const ui = useUiStore();
const track = computed(() => player.currentTrack);

// Barre de progression
const progressEl = ref<HTMLElement | null>(null);
useFrame((t) => {
  if (ui.nowPlayingOpen) return;
  const d = track.value?.duration_secs ?? 0;
  const at = d ? Math.min(1, player.positionAt(t) / d) : 0;
  if (progressEl.value) {
    progressEl.value.style.transform = `scaleX(${at})`;
    // Position lue par les lecteurs d'écran, mise à jour sans redessiner le composant.
    progressEl.value.setAttribute("aria-valuenow", String(Math.round(at * d)));
  }
});

// Gestes tactiles
const touchStartX = ref(0);
const touchStartY = ref(0);
const touchDeltaX = ref(0);
const touchDeltaY = ref(0);
const isDragging = ref(false);

function onTouchStart(e: TouchEvent) {
  const touch = e.touches[0];
  touchStartX.value = touch.clientX;
  touchStartY.value = touch.clientY;
  touchDeltaX.value = 0;
  touchDeltaY.value = 0;
  isDragging.value = true;
}

function onTouchMove(e: TouchEvent) {
  if (!isDragging.value) return;
  const touch = e.touches[0];
  touchDeltaX.value = touch.clientX - touchStartX.value;
  touchDeltaY.value = touch.clientY - touchStartY.value;
}

function onTouchEnd(e: TouchEvent) {
  if (!isDragging.value) return;
  isDragging.value = false;

  // Swipe interrompu (doigt qui glisse, main qui prend la main) : on n'agit pas, on remet
  // simplement les compteurs à zéro — sinon l'indicateur ↑ resterait affiché.
  if (e.type === "touchcancel") {
    touchDeltaX.value = 0;
    touchDeltaY.value = 0;
    return;
  }

  // Swipe up : ouvrir Now Playing
  if (touchDeltaY.value < -60 && Math.abs(touchDeltaX.value) < 40) {
    ui.openNowPlaying();
    return;
  }

  // Swipe left/right : changer de morceau
  if (Math.abs(touchDeltaX.value) > 60 && Math.abs(touchDeltaY.value) < 40) {
    if (touchDeltaX.value > 0) {
      void player.previous();
    } else {
      void player.next();
    }
  }
}

// Seek au tap sur la barre de progression
function onProgressClick(e: MouseEvent) {
  if (!track.value || !progressEl.value) return;
  const rect = progressEl.value.getBoundingClientRect();
  const fraction = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const newTime = fraction * (track.value.duration_secs ?? 0);
  void player.seek(newTime);
}

// Même action au clavier : la barre est un vrai curseur.
function onProgressKey(e: KeyboardEvent) {
  const d = track.value?.duration_secs ?? 0;
  if (!d) return;
  const current = player.positionAt(performance.now());
  let next: number | null = null;
  if (e.key === "ArrowRight" || e.key === "ArrowUp") next = current + 5;
  else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = current - 5;
  else if (e.key === "Home") next = 0;
  else if (e.key === "End") next = d;
  if (next === null) return;
  e.preventDefault();
  void player.seek(Math.max(0, Math.min(d, next)));
}
</script>

<template>
  <div
    v-if="track"
    class="mini-player"
    @touchstart="onTouchStart"
    @touchmove.passive="onTouchMove"
    @touchend="onTouchEnd"
    @touchcancel="onTouchEnd"
  >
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
    <span
      ref="progressEl"
      class="mini-progress"
      role="slider"
      tabindex="0"
      aria-label="Position dans le morceau"
      aria-valuemin="0"
      :aria-valuemax="Math.round(track.duration_secs)"
      aria-valuenow="0"
      @click="onProgressClick"
      @keydown="onProgressKey"
    />
    <!-- Indicateur de swipe vers le haut (visible pendant le geste vertical seulement) -->
    <span class="mini-hint" :class="{ visible: isDragging && touchDeltaY < -8 && Math.abs(touchDeltaY) > Math.abs(touchDeltaX) }">↑</span>
  </div>
</template>

<style scoped>
.mini-player {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 8px 8px 0;
  /* Le bas de la carte est une bande vide réservée au seek : 16 px de doigt sous le
     contenu, la barre visible ne faisant que 3 px. */
  padding: 7px 8px 16px;
  border-radius: 12px;
  background: var(--bg-elevated);
  box-shadow: inset 0 0 0 1px var(--separator);
  overflow: hidden;
  /* Les gestes du mini-lecteur sont traités nous-mêmes : sans cela, un swipe vers le
     haut ferait défiler la page et ouvrirait « À l'écoute » en même temps. */
  touch-action: none;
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
  position: relative;
  /* Au-dessus de la zone de seek : un appui sur un bouton ne doit jamais déplacer la lecture. */
  z-index: 1;
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  border: 0;
  border-radius: 50%;
  background: none;
  color: var(--text);
}
.mini-btn:active {
  background: var(--bg-active);
  transform: scale(0.95);
}
.mini-close {
  width: 34px;
  height: 34px;
  color: var(--text-3);
}
/* La bande de seek occupe exactement le padding vide sous le contenu (16 px) : elle ne
   recouvre ni la pochette ni le nom, et les boutons — en position — restent au-dessus. */
.mini-progress {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 16px;
  background: linear-gradient(to bottom, transparent calc(100% - 3px), var(--accent) calc(100% - 3px));
  transform-origin: left;
  cursor: pointer;
}
.mini-progress:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.mini-hint {
  position: absolute;
  top: 4px;
  right: 8px;
  font-size: 12px;
  color: var(--text-3);
  opacity: 0;
  transition: opacity 200ms var(--ease);
  pointer-events: none;
}
.mini-hint.visible {
  opacity: 1;
}
</style>
