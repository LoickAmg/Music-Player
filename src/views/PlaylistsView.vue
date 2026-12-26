<script setup lang="ts">
import PageHeading from "@/components/PageHeading.vue";
import EmptyState from "@/components/EmptyState.vue";
import { computed, ref } from "vue";
import type { Playlist } from "@/lib/types";
import { useFavoritesStore } from "@/stores/favorites";
import { useLibraryStore } from "@/stores/library";
import { usePlaylistsStore } from "@/stores/playlists";
import { useShareStore } from "@/stores/share";
import { useUiStore } from "@/stores/ui";
import Icon from "@/components/Icon.vue";
import PlaylistCover from "@/components/PlaylistCover.vue";

// Liste des playlists (onglet « Playlists » sur téléphone).
const playlists = usePlaylistsStore();
const share = useShareStore();
const ui = useUiStore();
const library = useLibraryStore();
const favorites = useFavoritesStore();
// Titres aimés, présentés comme une playlist (mêmes morceaux que la page « Titres aimés »).
const liked = computed(() => library.tracks.filter((t) => favorites.isFavorite(t.id)).length);

/** « Envoyer » : la prochaine playlist touchée s'ouvre dans la fenêtre de partage au lieu de s'afficher. */
const picking = ref(false);
function openPlaylist(p: Playlist) {
  if (!picking.value) return ui.go({ name: "playlist", id: p.id });
  picking.value = false;
  if (!present(p)) return ui.notify("Cette playlist est vide : rien à envoyer.");
  share.open({ kind: "playlist", id: p.id }, p.name);
}

/** Morceaux réellement présents (sans les fichiers déplacés ou supprimés). */
function present(p: Playlist): number {
  return p.track_ids.filter((id) => library.byId(id)).length;
}
</script>

<template>
  <div class="page">
    <PageHeading eyebrow="Collection" title="Playlists" />
    <!-- Créer, envoyer, recevoir, importer : quatre actions de même poids, rangées en tuiles
         égales sur téléphone (la rangée débordait de l'écran, avis du 05/12). -->
    <div class="actions" role="toolbar" aria-label="Actions sur les playlists">
      <button type="button" class="pill pill-accent action" @click="ui.playlistDialog = { mode: 'create' }">
        <Icon name="plus" :size="18" /><span>Nouvelle</span>
      </button>
      <button type="button" class="pill pill-ghost action" :class="{ on: picking }" :aria-pressed="picking" title="Choisir une playlist à envoyer (appareil voisin, code ou proche)" :disabled="!playlists.items.length" @click="picking = !picking">
        <Icon name="share" :size="18" /><span>Envoyer</span>
      </button>
      <button type="button" class="pill pill-ghost action" title="Recevoir une playlist ou un son avec le code de la personne qui partage" @click="share.receiving = true">
        <Icon name="import" :size="18" /><span>Recevoir</span>
      </button>
      <button type="button" class="pill pill-ghost action" title="Recréer ses playlists Spotify avec sa musique, et télécharger les morceaux manquants" @click="ui.go({ name: 'spotify' })">
        <Icon name="playlist" :size="18" /><span>Spotify</span>
      </button>
    </div>
    <p v-if="picking" class="picking" role="status">
      Touchez la playlist à envoyer.
      <button type="button" class="link" @click="picking = false">Annuler</button>
    </p>
    <div class="grid">
      <button v-if="!picking" type="button" class="card" @click="ui.go({ name: 'favorites' })">
        <span class="liked-cover">
          <PlaylistCover name="Titres aimés" theme="aurora" :styling="{ showName: false, pattern: 'none' }" :radius="10" />
          <Icon name="heart" :size="44" class="heart" style="--icon-fill: currentColor" />
        </span>
        <span class="name">Titres aimés</span>
        <span class="count">{{ liked }} morceau{{ liked > 1 ? "x" : "" }}</span>
      </button>
      <button v-for="p in playlists.items" :key="p.id" type="button" class="card" :class="{ pickable: picking }" @click="openPlaylist(p)">
        <PlaylistCover :name="p.name" :theme="p.theme" :styling="p.style" :track-ids="p.track_ids" :radius="10" />
        <span class="name">{{ p.name }}</span>
        <span class="count">{{ present(p) }} morceau{{ present(p) > 1 ? "x" : "" }}</span>
      </button>
    </div>
    <EmptyState v-if="!playlists.items.length" icon="playlist" title="Créez votre première playlist" description="Regroupez vos morceaux ici ou depuis le menu d’un titre.">
      <button type="button" class="pill pill-accent" @click="ui.playlistDialog = { mode: 'create' }">Créer une playlist</button>
    </EmptyState>
  </div>
</template>

<style scoped>
.page-title {
  margin-bottom: var(--space-3);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-bottom: var(--space-4);
}
.action.on {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.picking {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: calc(-1 * var(--space-2)) 0 var(--space-3);
  color: var(--accent);
  font-weight: 600;
}
.link {
  background: none;
  border: 0;
  padding: 0;
  color: var(--text-2);
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}
.card.pickable {
  outline: 2px dashed var(--accent);
  outline-offset: 4px;
  border-radius: 12px;
}
/* Téléphone : quatre tuiles égales sur une ligne, icône au-dessus du mot, rien ne déborde. */
@media (max-width: 640px) {
  .actions {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .action {
    flex-direction: column;
    justify-content: center;
    gap: 4px;
    height: auto;
    min-height: 62px;
    padding: 8px 4px;
    border-radius: 12px;
    font-size: 12px;
  }
  .action span {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 18px;
}
/* Largeurs explicites : les vues web anciennes (Chrome < 116, avis de Méryl) n'étiraient pas
   toujours un bouton dans sa case de grille ; la jaquette, sans largeur propre (container-type),
   tombait alors à zéro et seul le nom restait. */
.card {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  width: 100%;
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  text-align: left;
}
.card :deep(.pl-cover),
.liked-cover {
  width: 100%;
}
.card :deep(.pl-cover) {
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.35);
}
.liked-cover {
  position: relative;
  display: block;
  color: #fff;
}
.liked-cover .heart {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
}
.name {
  margin-top: 6px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.count {
  font-size: 12.5px;
  color: var(--text-2);
}
.empty {
  padding: 40px 0;
  text-align: center;
}
</style>
