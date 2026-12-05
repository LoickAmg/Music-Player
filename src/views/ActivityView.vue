<script setup lang="ts">
import { computed, onMounted } from "vue";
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

onMounted(() => void fetchStore.initialize());

const chats = computed(() => activity.tasks.filter((t) => t.kind === "discussion"));
const finishedTransfers = computed(() => share.transfers.filter((t) => !isRunning(t)).length);
function clearTransfers() {
  share.transfers = share.transfers.filter(isRunning);
}
</script>

<template>
  <div class="page">
    <h1 class="page-title">Activité</h1>
    <p class="lead">
      Envois, réceptions, téléchargements, recherches : tout continue si vous changez d'écran ou quittez l'appli. Sur téléphone,
      la notification « en cours » montre l'avancement hors de l'appli.
    </p>

    <p v-if="!activity.hasHistory && !covers.progress" class="empty">
      <Icon name="activity" :size="28" />
      <span>Rien en cours pour l'instant.</span>
    </p>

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

    <section v-if="covers.running || covers.progress" class="block" aria-labelledby="act-covers">
      <header><h2 id="act-covers">Pochettes</h2></header>
      <div class="row">
        <strong>{{ covers.running ? "Recherche en cours" : "Recherche terminée" }}</strong>
        <span v-if="covers.progress?.total" class="muted"
          >{{ covers.progress.done }} sur {{ covers.progress.total }} · {{ covers.progress.found }} trouvée{{ covers.progress.found > 1 ? "s" : "" }}</span
        >
        <span v-if="covers.running" class="bar" :class="{ indeterminate: !covers.progress?.total }"
          ><i :style="covers.progress?.total ? { width: `${(covers.progress.done / covers.progress.total) * 100}%` } : undefined"
        /></span>
      </div>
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
  font-size: 15px;
}
.rows {
  display: grid;
  gap: 8px;
}
.row {
  display: grid;
  gap: 4px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--bg-active);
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
