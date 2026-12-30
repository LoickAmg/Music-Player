<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { formatCollection, hueFor } from "@/lib/format";
import type { Track } from "@/lib/types";
import { useLibraryStore } from "@/stores/library";
import { usePlayerStore } from "@/stores/player";
import { usePlaylistsStore } from "@/stores/playlists";
import { useAppearanceStore } from "@/stores/appearance";
import { useShareStore } from "@/stores/share";
import { useUiStore } from "@/stores/ui";
import Icon from "@/components/Icon.vue";
import ImmersiveDialog from "@/components/ImmersiveDialog.vue";
import { describeImmersive, useImmersiveStore } from "@/stores/immersive";
import PlaylistCover from "@/components/PlaylistCover.vue";
import TrackRow from "@/components/TrackRow.vue";
import VirtualList from "@/components/VirtualList.vue";
import { remembered } from "@/lib/remember";
import { useSelectionPool } from "@/lib/selection";
import { SORTS, sortTracks } from "@/lib/trackSort";

const props = defineProps<{ id: string }>();
const library = useLibraryStore();
const player = usePlayerStore();
const playlists = usePlaylistsStore();
const ui = useUiStore();
const immersive = useImmersiveStore();
const showAmbience = ref(false);
const appearance = useAppearanceStore();
const shareStore = useShareStore();

const playlist = computed(() => playlists.byId(props.id));
/** Morceaux dans l'ordre enregistré de la playlist. */
const ordered = computed(
  () => (playlist.value?.track_ids.map((id) => library.byId(id)).filter(Boolean) as Track[]) ?? [],
);
// Tri à l'affichage (l'ordre enregistré ne change pas), gardé d'une visite à l'autre.
const SORT_IDS = ["perso", ...SORTS.map((s) => s.id)];
const sortId = remembered<string>("mp:tri-playlist", "perso", SORT_IDS);
const tracks = computed(() => {
  const s = SORTS.find((x) => x.id === sortId.value);
  return s ? sortTracks(ordered.value, s.key, s.ascending) : ordered.value;
});
const ids = computed(() => tracks.value.map((t) => t.id));
useSelectionPool(() => ids.value);
// Morceaux de la playlist dont le fichier n'est plus dans la bibliothèque (déplacé, supprimé).
const missing = computed(() =>
  library.scanning ? [] : (playlist.value?.track_ids.filter((id) => !library.byId(id)) ?? []),
);
async function removeMissing() {
  if (!playlist.value) return;
  const n = missing.value.length;
  await playlists.removeTracks(playlist.value.id, missing.value);
  ui.notify(`${n} morceau${n > 1 ? "x" : ""} introuvable${n > 1 ? "s" : ""} retiré${n > 1 ? "s" : ""}`);
}
// Titre de la page dans la police de la jaquette, si demandé dans la personnalisation.
const titleFont = computed(() => {
  const st = playlist.value?.style;
  return st?.titleFont === "cover" && st.font ? appearance.fontStackFor(st.font) : undefined;
});
const duration = computed(() => tracks.value.reduce((s, t) => s + t.duration_secs, 0));
// Teinte d'ambiance tirée du nom : le hero respire aux couleurs de la playlist sans
// attendre le décodage d'une image.
const hue = computed(() => hueFor(playlist.value?.name ?? ""));

const editing = ref(false);
const draft = ref("");
const input = ref<HTMLInputElement | null>(null);
async function startEdit() {
  draft.value = playlist.value?.name ?? "";
  editing.value = true;
  await nextTick();
  input.value?.select();
}
async function commitEdit() {
  if (!editing.value) return;
  editing.value = false;
  const name = draft.value.trim();
  if (name && name !== playlist.value?.name) await playlists.rename(props.id, name);
}
async function remove() {
  if (!playlist.value) return;
  if (!window.confirm(`Supprimer la playlist « ${playlist.value.name} » ? Les morceaux restent dans la bibliothèque.`)) return;
  await playlists.remove(props.id);
  ui.go({ name: "recent" });
}

/** « Lire ensuite » pour tout le lot : juste après le morceau en cours. */
async function playPlaylistNext() {
  const started = await player.playNext(ids.value);
  if (!started) ui.notify("La playlist sera lue juste après");
}

function share() {
  if (playlist.value) shareStore.open({ kind: "playlist", id: playlist.value.id }, playlist.value.name);
}
</script>

<template>
  <div v-if="playlist" class="page">
    <header class="hero" :style="{ '--pl-h': hue }">
      <button type="button" class="cover" title="Personnaliser la jaquette" @click="ui.playlistDialog = { mode: 'edit', id: playlist.id }">
        <PlaylistCover :name="playlist.name" :theme="playlist.theme" :styling="playlist.style" :track-ids="playlist.track_ids" />
        <span class="cover-edit">Personnaliser</span>
      </button>
      <div class="info">
        <p class="kicker">Playlist</p>
        <input v-if="editing" ref="input" v-model="draft" class="title-input" aria-label="Nom de la playlist" @keydown.enter="commitEdit" @keydown.esc="editing = false" @blur="commitEdit" />
        <h1 v-else title="Cliquer pour renommer" :style="{ fontFamily: titleFont }" @click="startEdit">{{ playlist.name }}</h1>
        <p class="muted">
          {{ formatCollection(tracks.length, duration) }}
          <template v-if="missing.length">
            ·
            <span class="warn" title="Fichiers déplacés ou supprimés depuis leur ajout à la playlist">
              {{ missing.length }} introuvable{{ missing.length > 1 ? "s" : "" }}
            </span>
            <button type="button" class="link" @click="removeMissing">Retirer</button>
          </template>
        </p>
        <div class="actions">
          <button type="button" class="pill pill-accent" :disabled="!ids.length" @click="player.playQueue(ids, ids[0], playlist.id)"><Icon name="play" :size="14" /> Lire</button>
          <button type="button" class="pill pill-ghost" :disabled="!ids.length" @click="player.playShuffled(ids, playlist.id)"><Icon name="shuffle" :size="15" /> Aléatoire</button>
          <button
            v-if="player.currentTrack"
            type="button"
            class="pill pill-ghost"
            :disabled="!ids.length"
            title="Ajouter toute la playlist juste après le morceau en cours"
            @click="playPlaylistNext"
          >
            <Icon name="queue" :size="15" /> Lire ensuite
          </button>
          <button type="button" class="pill pill-ghost" @click="ui.trackPicker = playlist.id"><Icon name="plus" :size="15" /> Ajouter</button>
          <button v-if="ids.length" type="button" class="pill pill-ghost" :class="{ on: ui.selecting }" @click="ui.selecting ? ui.clearSelection() : ui.startSelection()">
            <Icon name="check" :size="15" /> {{ ui.selecting ? "Terminer" : "Sélectionner" }}
          </button>
          <div class="action-tools" role="group" aria-label="Autres actions de la playlist">
            <button type="button" class="icon-btn" title="Personnaliser (nom, jaquette)" aria-label="Personnaliser la playlist" @click="ui.playlistDialog = { mode: 'edit', id: playlist.id }"><Icon name="brush" :size="17" /></button>
            <button
              type="button"
              class="icon-btn"
              :class="{ on: immersive.hasOwn(playlist.id) }"
              :title="immersive.hasOwn(playlist.id) ? `Ambiance de la playlist : ${describeImmersive(immersive.settingsFor(playlist.id))}` : 'Donner une ambiance à cette playlist (mode immersif)'"
              aria-label="Ambiance de la playlist"
              @click="showAmbience = true"
            >
              <Icon name="orbit" :size="17" />
            </button>
            <button type="button" class="icon-btn" title="Partager cette playlist" aria-label="Partager cette playlist" :disabled="!ids.length" @click="share"><Icon name="share" :size="17" /></button>
            <button type="button" class="icon-btn" title="Supprimer la playlist" aria-label="Supprimer la playlist" @click="remove"><Icon name="trash" :size="17" /></button>
          </div>
        </div>
      </div>
    </header>

    <label v-if="tracks.length > 1" class="sort">
      <span class="muted">Trier</span>
      <select v-model="sortId" class="fieldbox" aria-label="Trier la playlist">
        <option value="perso">Ordre de la playlist</option>
        <option v-for="s in SORTS" :key="s.id" :value="s.id">{{ s.label }}</option>
      </select>
    </label>
    <div v-if="!tracks.length" class="empty">
      <p>Cette playlist est vide.</p>
      <p class="muted">Cherchez et cochez autant de morceaux, d'albums ou d'artistes que vous voulez.</p>
      <button type="button" class="pill pill-accent add-first" @click="ui.trackPicker = playlist.id"><Icon name="plus" :size="15" /> Ajouter des morceaux</button>
    </div>
    <!-- Liste virtualisée : seules les lignes à l'écran sont dessinées. Une grosse playlist
         (des centaines de morceaux) mettait sinon de longues secondes à s'ouvrir sur
         téléphone, et le toucher semblait sans effet. -->
    <VirtualList v-else :items="tracks" :row-height="52">
      <template #default="{ item, index }">
        <TrackRow :track="item" :index="index" variant="playlist" :playlist-id="playlist.id" striped @play="player.playQueue(ids, item.id, playlist.id)" />
      </template>
    </VirtualList>
    <ImmersiveDialog v-if="showAmbience" :playlist-id="playlist.id" @close="showAmbience = false" />
  </div>
</template>

<style scoped>
.sort {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
  font-size: 13px;
}
.warn {
  color: var(--warning);
}
.link {
  border: 0;
  background: none;
  padding: 0 0 0 4px;
  color: var(--accent);
  font-size: inherit;
}
.hero {
  display: flex;
  align-items: flex-end;
  gap: clamp(20px, 3vw, 40px);
  margin-bottom: 28px;
  padding: clamp(18px, 2.5vw, 32px);
  border: 1px solid var(--separator);
  border-radius: var(--radius-lg);
  /* Halo aux couleurs de la playlist, posé derrière la jaquette. */
  background:
    radial-gradient(120% 130% at 8% 115%, hsl(var(--pl-h, 220) 62% 52% / 0.22), transparent 62%),
    linear-gradient(115deg, var(--bg-elevated), color-mix(in srgb, var(--accent) 9%, var(--bg-content)));
}
.cover {
  position: relative;
  width: 230px;
  flex: none;
  padding: 0;
  border: 0;
  border-radius: 0;
  overflow: hidden;
  background: none;
  box-shadow: 0 18px 40px rgba(0, 0, 0, 0.45);
}
.cover-edit {
  position: absolute;
  inset: auto 0 0;
  padding: 10px;
  background: linear-gradient(transparent, rgba(0, 0, 0, 0.55));
  font-size: 12px;
  font-weight: 600;
  color: #fff;
  opacity: 0;
  transition: opacity 0.2s;
}
.cover:hover .cover-edit {
  opacity: 1;
}
.kicker {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--accent);
}
h1,
.title-input {
  margin: 4px 0 4px;
  font-family: var(--font-display);
  font-size: clamp(30px, 4vw, 56px);
  font-weight: 700;
  letter-spacing: -0.045em;
}
h1 {
  cursor: text;
}
.title-input {
  width: 100%;
  padding: 0 6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: var(--bg-active);
  outline: 2px solid var(--accent);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 16px;
}
.action-tools {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 2px;
  margin-left: 4px;
  padding-left: 8px;
  border-left: 1px solid var(--separator);
}
.pill:disabled {
  opacity: 0.4;
}
.row {
  height: 52px;
}
.empty {
  padding: 40px 0;
  text-align: center;
}
.empty p {
  margin: 4px;
}
.add-first {
  margin-top: 18px;
}
@media (max-width: 760px), (pointer: coarse) and (max-width: 1100px) {
  /* Téléphone : héros centré façon pochette d'album — jaquette grande, halo aux
     couleurs de la playlist au-dessus, titre et actions alignés au milieu. */
  .hero {
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 16px;
    padding: 22px 14px 18px;
    background:
      radial-gradient(130% 70% at 50% -10%, hsl(var(--pl-h, 220) 62% 52% / 0.3), transparent 70%),
      linear-gradient(180deg, color-mix(in srgb, var(--bg-elevated) 70%, var(--bg-content)), var(--bg-elevated));
  }
  .hero .actions {
    justify-content: center;
    flex-wrap: wrap;
  }
  .action-tools {
    margin-left: 0;
    padding-left: 0;
    border-left: 0;
    justify-content: center;
  }
  .info {
    flex: none;
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  .cover {
    width: min(58vw, 220px);
    box-shadow: 0 20px 44px rgba(0, 0, 0, 0.5);
  }
  h1,
  .title-input {
    font-size: clamp(23px, 6vw, 34px);
  }
  /* Le bouton principal porte l'écran : les autres restent en rangée discrète. */
  .hero .pill-accent {
    height: 44px;
    padding: 0 30px;
    font-size: 15px;
  }
  .sort {
    justify-content: center;
    width: 100%;
  }
}
</style>
