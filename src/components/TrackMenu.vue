<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { albumKey, useLibraryStore } from "@/stores/library";
import { useFavoritesStore } from "@/stores/favorites";
import { usePlaylistsStore } from "@/stores/playlists";
import { useShareStore } from "@/stores/share";
import { useUiStore } from "@/stores/ui";
import { usePlayerStore } from "@/stores/player";
import { api } from "@/lib/api";
import { forgetCover } from "@/lib/covers";

const ui = useUiStore();
const library = useLibraryStore();
const playlists = usePlaylistsStore();
const favorites = useFavoritesStore();
const player = usePlayerStore();
const shareStore = useShareStore();

const box = ref<HTMLElement | null>(null);
const pos = ref({ x: 0, y: 0 });
const showPlaylists = ref(false);

const track = computed(() => (ui.menu ? library.byId(ui.menu.trackId) : null));

// Le menu reste entièrement dans la fenêtre, y compris quand la liste des playlists se déplie
// (avant, elle débordait sous le bas de l'écran quand on ouvrait le menu près du bord).
async function place() {
  const menu = ui.menu;
  if (!menu) return;
  await nextTick();
  const rect = box.value?.getBoundingClientRect();
  if (!rect) return;
  pos.value = {
    x: Math.max(8, Math.min(menu.x, window.innerWidth - rect.width - 8)),
    y: Math.max(8, Math.min(menu.y, window.innerHeight - rect.height - 8)),
  };
}

watch(
  () => ui.menu,
  (menu) => {
    showPlaylists.value = false;
    if (!menu) return;
    pos.value = { x: menu.x, y: menu.y };
    void place();
  },
);
watch(showPlaylists, () => void place());

function close() {
  ui.menu = null;
}
function onKey(e: KeyboardEvent) {
  if (e.key === "Escape") close();
}
onMounted(() => window.addEventListener("keydown", onKey));
onBeforeUnmount(() => window.removeEventListener("keydown", onKey));

/** Fenêtre à cases à cocher : ce morceau dans plusieurs playlists d'un coup. */
function addToSeveral() {
  if (!track.value) return;
  ui.addToPlaylists = [track.value.id];
  ui.menu = null;
}
async function addTo(playlistId: string, name: string) {
  if (!track.value) return;
  await playlists.addTrack(playlistId, track.value.id);
  ui.notify(`Ajouté à « ${name} »`);
  close();
}
function addToNew() {
  if (!track.value) return;
  ui.playlistDialog = { mode: "create", addTrackId: track.value.id };
  close();
}
async function queue(where: "next" | "end") {
  if (!track.value) return;
  const { id, title } = track.value;
  close();
  const started = where === "next" ? await player.playNext([id]) : await player.enqueue([id]);
  if (started) ui.notify(`Lecture de « ${title} »`);
  else ui.notify(where === "next" ? `« ${title} » sera lu juste après` : `« ${title} » ajouté à la file d'attente`);
}
async function removeFromPlaylist() {
  if (!track.value || !ui.menu?.playlistId) return;
  await playlists.removeTrack(ui.menu.playlistId, track.value.id);
  close();
}
async function toggleFavorite() {
  if (!track.value) return;
  const now = await favorites.toggle(track.value.id);
  ui.notify(now ? `« ${track.value.title} » ajouté aux titres aimés` : `« ${track.value.title} » retiré des titres aimés`);
}
const isVoice = computed(() => !!track.value && library.separateVoices && library.kindOf(track.value) !== "musique");
function reclassify() {
  if (!track.value) return;
  const { id, title } = track.value;
  const toMusic = isVoice.value;
  close();
  library.setKind([id], toMusic ? "musique" : "vocal");
  ui.notify(toMusic ? `« ${title} » rangé avec la musique` : `« ${title} » rangé dans les vocaux`);
}
/** Mauvaise image (compilation, autre album…) ou aucune : nouvelle recherche en ligne. Le
 *  menu se ferme tout de suite ; la recherche continue et prévient à la fin. */
async function refetchCover() {
  if (!track.value) return;
  const { id, title } = track.value;
  close();
  ui.notify(`Recherche d'une pochette pour « ${title} »…`);
  try {
    // La bibliothèque relue arrive aussi par l'événement « library-updated ».
    await api.refetchCover(id);
    forgetCover(id);
    ui.notify(`Nouvelle pochette pour « ${title} ».`);
  } catch (e) {
    ui.notify(String(e).replace(/^Error: /, ""));
  }
}
function share() {
  if (!track.value) return;
  const { id, title } = track.value;
  close();
  shareStore.open({ kind: "track", id }, title);
}
</script>

<template>
  <div v-if="ui.menu && track" class="scrim" @mousedown.self="close" @contextmenu.prevent="close">
    <div ref="box" class="menu" role="menu" :style="{ left: `${pos.x}px`, top: `${pos.y}px` }">
      <p class="head">{{ track.title }}</p>
      <button type="button" role="menuitem" @click="player.playTrackNow(track.id); close()">Lire maintenant</button>
      <button type="button" role="menuitem" @click="queue('next')">Lire ensuite</button>
      <button type="button" role="menuitem" @click="queue('end')">Ajouter à la file d'attente</button>
      <button type="button" role="menuitem" @click="toggleFavorite">
        {{ favorites.isFavorite(track.id) ? "Retirer des titres aimés" : "Ajouter aux titres aimés" }}
      </button>
      <button type="button" role="menuitem" @click="showPlaylists = !showPlaylists">
        Ajouter à une playlist <span class="chev">›</span>
      </button>
      <div v-if="showPlaylists" class="sub">
        <button type="button" role="menuitem" @click="addToNew">＋ Nouvelle playlist</button>
        <button type="button" role="menuitem" @click="addToSeveral">Plusieurs playlists…</button>
        <button
          v-for="p in playlists.items"
          :key="p.id"
          type="button"
          role="menuitem"
          :disabled="p.track_ids.includes(track.id)"
          :title="p.track_ids.includes(track.id) ? 'Déjà dans cette playlist' : undefined"
          @click="addTo(p.id, p.name)"
        >
          <span class="name">{{ p.name }}</span>
          <span v-if="p.track_ids.includes(track.id)" class="tick" aria-label="déjà ajouté">✓</span>
        </button>
      </div>
      <hr />
      <button
        v-if="track.album !== 'Album inconnu'"
        type="button"
        role="menuitem"
        @click="ui.go({ name: 'album', key: albumKey(track)}); close()"
      >
        Afficher l'album
      </button>
      <button type="button" role="menuitem" @click="ui.go({ name: 'artists', artist: track.artist }); close()">
        Afficher l'artiste
      </button>
      <hr />
      <button type="button" role="menuitem" @click="share">Partager ce morceau</button>
      <button type="button" role="menuitem" @click="refetchCover">{{ track.has_cover ? "Rechercher une autre pochette" : "Rechercher une pochette" }}</button>
      <button v-if="library.separateVoices" type="button" role="menuitem" @click="reclassify">
        {{ isVoice ? "C'est de la musique" : "Ranger dans les vocaux" }}
      </button>
      <template v-if="ui.menu.playlistId">
        <hr />
        <button type="button" role="menuitem" class="danger" @click="removeFromPlaylist">Retirer de la playlist</button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.scrim {
  position: fixed;
  inset: 0;
  z-index: 60;
}
.menu {
  position: fixed;
  min-width: 220px;
  max-width: 300px;
  max-height: calc(100vh - 16px);
  overflow: auto;
  padding: 5px;
  border-radius: var(--radius);
  background: rgba(var(--surface-rgb), 0.95);
  backdrop-filter: blur(24px) saturate(1.6);
  box-shadow: var(--shadow), inset 0 0 0 0.5px rgba(var(--fg-rgb), 0.12);
  animation: pop 0.14s var(--ease);
}
@keyframes pop {
  from {
    opacity: 0;
    transform: scale(0.96);
  }
}
.head {
  margin: 4px 10px 6px;
  font-size: 12px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
button {
  display: flex;
  justify-content: space-between;
  width: 100%;
  padding: 6px 10px;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  text-align: left;
  font-size: 13px;
}
button:hover:not(:disabled) {
  background: var(--accent);
  color: #fff;
}
button:disabled {
  color: var(--text-3);
  cursor: default;
}
.name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tick {
  color: var(--accent);
}
.sub {
  max-height: 45vh;
  overflow-y: auto;
  margin: 2px 0 2px 10px;
  border-left: 1px solid var(--separator);
  padding-left: 4px;
}
.chev {
  color: var(--text-2);
}
.danger {
  color: var(--danger);
}
hr {
  border: 0;
  border-top: 1px solid var(--separator);
  margin: 5px 6px;
}
</style>
