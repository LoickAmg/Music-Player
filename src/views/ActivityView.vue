<script setup lang="ts">
import PageHeading from "@/components/PageHeading.vue";
import EmptyState from "@/components/EmptyState.vue";
import { computed, onMounted, ref, watch } from "vue";
import Artwork from "@/components/Artwork.vue";
import { useLibraryStore } from "@/stores/library";
import type { CoverSearchStatus } from "@/lib/coverSearch";
import FetchJobs from "@/components/FetchJobs.vue";
import TransferRow from "@/components/TransferRow.vue";
import Icon from "@/components/Icon.vue";
import { useActivityStore } from "@/stores/activity";
import { useCoversStore } from "@/stores/covers";
import { useFetchStore } from "@/stores/fetch";
import { isRunning, useShareStore } from "@/stores/share";
import { useUiStore } from "@/stores/ui";
import { useUpdaterStore } from "@/stores/updater";

// « Activité » : tout ce qui tourne ou vient de tourner dans l'appli, au même endroit.
// Chaque tâche est tenue par son store : quitter cette page (ou l'appli) ne l'arrête pas.
const activity = useActivityStore();
const share = useShareStore();
const fetchStore = useFetchStore();
const covers = useCoversStore();
const updater = useUpdaterStore();
const ui = useUiStore();
const library = useLibraryStore();
const coverFilter = ref<"all" | "found" | "not_found">("all");
const visibleCovers = ref(50);
const filteredCovers = computed(() => covers.results.filter((item) => coverFilter.value === "all" || item.status === coverFilter.value));
const foundCovers = computed(() => covers.results.filter((item) => item.status === "found").length);
watch(coverFilter, () => { visibleCovers.value = 50; });
const coverStatus: Record<CoverSearchStatus, string> = {
  pending: "En attente", searching: "Recherche en cours", found: "Pochette ajoutée", not_found: "Aucune pochette ajoutée", interrupted: "Recherche interrompue",
};
const retryableCovers = computed(() => covers.results
  .filter((item) => (item.status === "not_found" || item.status === "interrupted") && library.byId(item.id) && !library.byId(item.id)?.has_cover)
  .map((item) => item.id));
function previewCover(id: string) {
  const track = library.byId(id);
  // Le résultat arrive avant la mise à jour globale de la bibliothèque.
  return track && (track.has_cover || covers.running) ? { ...track, has_cover: true } : null;
}

onMounted(() => {
  void fetchStore.initialize();
  void share.loadInterrupted();
});
async function resume(id: string) {
  const code = await share.resumeInterrupted(id);
  if (code) ui.notify(`Envoi repris avec le même code (${code}) : la personne le saisit de nouveau si sa réception s'est arrêtée.`);
}

const chats = computed(() => activity.tasks.filter((t) => t.kind === "discussion"));
const finishedTransfers = computed(() => share.transfers.filter((t) => !isRunning(t)).length);
function clearTransfers() {
  share.transfers = share.transfers.filter(isRunning);
}
</script>

<template>
  <div class="page">
    <PageHeading eyebrow="Suivi" title="Activité" description="Suivez vos envois, téléchargements et recherches de pochettes au même endroit." />

    <EmptyState v-if="!activity.hasHistory && !covers.progress && !share.interrupted.length" icon="activity" title="Aucune activité pour le moment" description="Les opérations en cours et leurs bilans apparaîtront ici." />

    <section v-if="share.interrupted.length" class="block" aria-labelledby="act-stopped">
      <header><h2 id="act-stopped">Envois interrompus</h2></header>
      <div v-for="s in share.interrupted" :key="s.id" class="row">
        <strong>« {{ s.name }} »<template v-if="s.who"> pour {{ s.who }}</template></strong>
        <span class="muted"
          >{{ s.next ? `Arrêté après la partie ${s.next} sur ${s.parts}` : "Arrêté avant le premier envoi" }} · {{ s.tracks }} morceau{{ s.tracks > 1 ? "x" : "" }} · code
          {{ s.code }}</span
        >
        <div class="row-actions">
          <button type="button" class="pill pill-accent" @click="resume(s.id)">Reprendre</button>
          <button type="button" class="pill pill-ghost" @click="share.forgetInterrupted(s.id)">Abandonner</button>
        </div>
      </div>
    </section>

    <section v-if="share.transfers.length" class="block" aria-labelledby="act-share">
      <header>
        <h2 id="act-share">Partages</h2>
        <button v-if="finishedTransfers" type="button" class="link" @click="clearTransfers">Effacer les terminés</button>
      </header>
      <div class="rows">
        <TransferRow v-for="t in share.transfers" :key="t.id" :transfer="t" />
      </div>
    </section>

    <section v-if="chats.length" class="block" aria-labelledby="act-chat">
      <header><h2 id="act-chat">Discussions</h2></header>
      <div v-for="(c, i) in chats" :key="i" class="row">
        <strong>{{ c.title }}</strong>
        <span class="muted">{{ c.text }}</span>
        <span class="bar" :class="{ indeterminate: c.percent < 0 }"><i :style="c.percent >= 0 ? { width: `${c.percent}%` } : undefined" /></span>
      </div>
    </section>

    <section v-if="fetchStore.jobs.length" class="block" aria-labelledby="act-fetch">
      <header>
        <h2 id="act-fetch">Téléchargements</h2>
        <button type="button" class="link" @click="ui.go({ name: 'download' })">Ouvrir Télécharger</button>
      </header>
      <FetchJobs />
    </section>

    <section v-if="covers.running || covers.progress || covers.results.length" class="block" aria-labelledby="act-covers">
      <header><h2 id="act-covers">Pochettes</h2></header>
      <div class="row">
        <strong>{{ covers.running ? "Recherche en cours" : "Recherche terminée" }}</strong>
        <span v-if="covers.progress?.total" class="muted"
          >{{ covers.progress.done }} sur {{ covers.progress.total }} · {{ covers.progress.found }} trouvée{{ covers.progress.found > 1 ? "s" : "" }}</span
        >
        <span v-if="!covers.running && covers.results.length" class="muted">
          Bilan du détail · {{ foundCovers }} sur {{ covers.results.length }} pochettes ajoutées
        </span>
        <span v-if="covers.running" class="bar" :class="{ indeterminate: !covers.progress?.total }"
          ><i :style="covers.progress?.total ? { width: `${(covers.progress.done / covers.progress.total) * 100}%` } : undefined"
        /></span>
      </div>
      <details v-if="covers.results.length" class="cover-details" open>
        <summary>Détail par morceau · {{ covers.results.length }}</summary>
        <div class="cover-filters">
          <label>Afficher
            <select v-model="coverFilter">
              <option value="all">Tous les morceaux</option>
              <option value="found">Pochettes ajoutées</option>
              <option value="not_found">Sans pochette ajoutée</option>
            </select>
          </label>
          <button v-if="!covers.running && retryableCovers.length" type="button" class="link" @click="covers.start(retryableCovers, true)">
            Réessayer les échecs ({{ retryableCovers.length }})
          </button>
        </div>
        <p v-if="!filteredCovers.length" class="muted">Aucun morceau dans cette catégorie.</p>
        <div class="rows">
          <div v-for="item in filteredCovers.slice(0, visibleCovers)" :key="item.id" class="cover-item">
            <Artwork v-if="item.status === 'found' && previewCover(item.id)" :track="previewCover(item.id)" :radius="5" />
            <span v-else class="cover-placeholder"><Icon name="image" :size="20" /></span>
            <div class="cover-info">
              <strong>{{ item.title }}</strong>
              <span class="muted">{{ [item.artist, item.album].filter(Boolean).join(" · ") }}</span>
              <span class="muted">{{ coverStatus[item.status] }}</span>
              <span v-if="item.detail" class="muted">{{ item.detail }}</span>
            </div>
          </div>
        </div>
        <button v-if="visibleCovers < filteredCovers.length" type="button" class="link" @click="visibleCovers += 50">Afficher la suite</button>
      </details>
    </section>

    <section v-if="updater.installing" class="block" aria-labelledby="act-update">
      <header><h2 id="act-update">Mise à jour</h2></header>
      <div class="row">
        <strong>Version {{ updater.available?.version }}</strong>
        <span class="muted">{{ updater.detail ?? "Téléchargement…" }}</span>
        <span class="bar" :class="{ indeterminate: updater.progress === null }"><i :style="updater.progress !== null ? { width: `${updater.progress * 100}%` } : undefined" /></span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.activity-kicker {
  margin: 0 0 8px;
  color: var(--accent);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}
.lead {
  margin: 0 0 var(--space-4);
  color: var(--text-2);
  max-width: 60ch;
}
.empty {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--text-3);
}
.block {
  margin-bottom: var(--space-5, 28px);
  padding: clamp(14px, 2vw, 24px);
  border: 1px solid var(--separator);
  border-radius: var(--radius-lg);
  background: color-mix(in srgb, var(--bg-elevated) 45%, transparent);
}
.block header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}
.block h2 {
  margin: 0;
  font-size: 19px;
  letter-spacing: -0.025em;
}
.rows {
  display: grid;
  gap: 8px;
}
.cover-details { margin-top: 12px; }
.cover-details summary { cursor: pointer; }
.cover-filters { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin: 10px 0; }
.cover-filters select { margin-left: 6px; }
.cover-item { display: flex; align-items: center; gap: 12px; padding: 8px; background: var(--bg-active); border-radius: 8px; }
.cover-item > :first-child, .cover-placeholder { width: 48px; height: 48px; flex: none; }
.cover-placeholder { display: grid; place-items: center; background: var(--bg-active); border-radius: 5px; }
.cover-info { display: grid; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
.row {
  display: grid;
  gap: 4px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--bg-hover);
}
.row-actions {
  display: flex;
  gap: var(--space-2);
  margin-top: 6px;
}
.muted {
  color: var(--text-2);
  font-size: 13px;
}
.link {
  background: none;
  border: 0;
  padding: 0;
  color: var(--accent);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.bar {
  position: relative;
  height: 4px;
  border-radius: 2px;
  overflow: hidden;
  background: rgba(var(--fg-rgb), 0.12);
}
.bar i {
  position: absolute;
  inset: 0 auto 0 0;
  background: var(--accent);
  transition: width 0.3s ease;
}
.bar.indeterminate i {
  width: 30%;
  animation: slide 1.2s ease-in-out infinite;
}
@keyframes slide {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(340%);
  }
}
@media (prefers-reduced-motion: reduce) {
  .bar.indeterminate i {
    animation: none;
    width: 100%;
    opacity: 0.4;
  }
}
</style>
