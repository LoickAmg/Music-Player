<script setup lang="ts">
import PageHeading from "@/components/PageHeading.vue";
import EmptyState from "@/components/EmptyState.vue";
import { computed } from "vue";
import { collator } from "@/lib/format";
import { remembered } from "@/lib/remember";
import { useLibraryStore } from "@/stores/library";
import AlbumCard from "@/components/AlbumCard.vue";
import VirtualGrid from "@/components/VirtualGrid.vue";
import { useUiStore } from "@/stores/ui";

const library = useLibraryStore();
type Sort = "artist" | "title" | "recent" | "year";
const sort = remembered<Sort>("mp:tri-albums", "artist", ["artist", "title", "recent", "year"]);
const sorts: { id: Sort; label: string }[] = [
  { id: "artist", label: "Artiste" },
  { id: "title", label: "Titre" },
  { id: "recent", label: "Ajout récent" },
  { id: "year", label: "Année" },
];

const albums = computed(() => {
  const list = [...library.albums];
  switch (sort.value) {
    case "title":
      return list.sort((a, b) => collator.compare(a.title, b.title));
    case "recent":
      return list.sort((a, b) => b.addedSecs - a.addedSecs);
    case "year":
      return list.sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || collator.compare(a.artist, b.artist));
    default:
      return list;
  }
});
const ui = useUiStore();
</script>

<template>
  <div class="page">
    <PageHeading eyebrow="Bibliothèque" title="Albums" :description="`${albums.length} album${albums.length > 1 ? 's' : ''} dans votre bibliothèque`">
      <div class="sorts" role="group" aria-label="Trier par">
        <button v-for="s in sorts" :key="s.id" type="button" :aria-pressed="sort === s.id" :class="{ on: sort === s.id }" @click="sort = s.id">{{ s.label }}</button>
      </div>
    </PageHeading>
    <EmptyState v-if="!albums.length" icon="album" title="Aucun album pour le moment" description="Les morceaux sans album restent accessibles dans Morceaux.">
      <button type="button" class="pill pill-ghost" @click="ui.go({ name: 'songs' })">Voir les morceaux</button>
    </EmptyState>
    <VirtualGrid v-else :items="albums" :min-width="ui.isMobile ? 130 : 170" :gap="ui.isMobile ? 14 : 24" :extra="46">
      <template #default="{ item }">
        <AlbumCard :album="item" />
      </template>
    </VirtualGrid>
  </div>
</template>

<style scoped>
.top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
}
.sorts {
  display: flex;
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  background: rgba(var(--fg-rgb), 0.06);
}
.sorts button {
  height: 26px;
  padding: 0 11px;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-2);
  font-size: 12.5px;
}
.sorts button.on {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 700;
}
@media (max-width: 760px), (pointer: coarse) and (max-width: 1100px) {
  .top {
    flex-direction: column;
    align-items: stretch;
    gap: 0;
  }
  .sorts button {
    flex: 1;
    white-space: nowrap;
    font-size: 12px;
  }
}
</style>
