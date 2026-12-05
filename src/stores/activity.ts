import { defineStore } from "pinia";
import { computed, watch } from "vue";
import { backgroundTask } from "@/lib/androidMedia";
import { formatBytes } from "@/lib/format";
import { useCoversStore } from "./covers";
import { useFetchStore } from "./fetch";
import { useFriendsStore } from "./friends";
import { isRunning, useShareStore } from "./share";
import { useUpdaterStore } from "./updater";

/** Une tâche en cours, résumée pour la notification et le badge « Activité ». */
export interface ActivityTask {
  kind: "partage" | "telechargement" | "discussion" | "pochettes" | "miseajour";
  title: string;
  text: string;
  /** 0 à 100, ou -1 si inconnu. */
  percent: number;
}

const pct = (done: number, total: number) => (total > 0 ? Math.min(100, Math.round((done / total) * 100)) : -1);

/**
 * Tout ce qui tourne dans l'appli, au même endroit (demande du 05/12 : « un regard, un suivi
 * sur tout ce qui se fait, sans être obligé d'être dans l'appli ») : partages (proximité, code),
 * envois et réceptions dans les discussions, téléchargements, recherche de pochettes, mise à
 * jour. Chaque tâche reste tenue par son propre store (rien ne s'arrête en changeant d'écran) ;
 * celui-ci les résume pour la vue « Activité », le badge de la barre du haut, et la
 * notification Android qui garde l'appli en vie quand on la quitte.
 */
export const useActivityStore = defineStore("activity", () => {
  const share = useShareStore();
  const fetch = useFetchStore();
  const friends = useFriendsStore();
  const covers = useCoversStore();
  const updater = useUpdaterStore();

  const nameOf = (code: string) => friends.friends.find((f) => f.code === code)?.name ?? "un proche";

  const tasks = computed<ActivityTask[]>(() => {
    const list: ActivityTask[] = [];
    for (const t of share.transfers.filter(isRunning)) {
      const p = t.progress;
      const moving = p.stage === "envoi" || p.stage === "reception";
      const part = p.part && p.parts ? ` · partie ${p.part} sur ${p.parts}` : "";
      const what = `${t.direction === "envoi" ? "Envoi" : "Réception"} de « ${t.label || "partage"} »${t.meta?.who ? ` (${t.meta.who})` : ""}`;
      const state =
        p.stage === "reprise"
          ? " : reprise après une coupure…"
          : p.stage === "attente"
            ? t.direction === "envoi"
              ? " : en attente du destinataire…"
              : " : en attente de l'expéditeur…"
            : moving && p.total
              ? ` · ${pct(p.done, p.total)} % · ${formatBytes(p.done)} sur ${formatBytes(p.total)}`
              : "";
      list.push({ kind: "partage", title: t.direction === "envoi" ? "Envoi en cours" : "Réception en cours", text: `${what}${part}${state}`, percent: moving ? pct(p.done, p.total) : -1 });
    }
    // Discussions : sons et playlists envoyés ou reçus (« out:<proche> », « in:… »).
    for (const [key, p] of Object.entries(friends.parcels)) {
      if (p.error) continue;
      const out = key.startsWith("out:");
      const code = out ? key.slice(4) : "";
      const batch = out ? friends.batches[code] : undefined;
      const count = batch && batch.total > 1 ? ` · ${batch.kind === "son" ? "son" : "playlist"} ${Math.min(batch.done + 1, batch.total)} sur ${batch.total}` : "";
      const size = p.total ? ` · ${pct(p.done, p.total)} % · ${formatBytes(p.done)} sur ${formatBytes(p.total)}` : " · préparation…";
      list.push({
        kind: "discussion",
        title: out ? "Envoi dans une discussion" : "Réception dans une discussion",
        text: `${out ? `À ${nameOf(code)}` : key.startsWith("in:playlist:") ? "Sons d'une playlist reçue" : "Son reçu"}${count}${size}`,
        percent: pct(p.done, p.total),
      });
    }
    const running = fetch.jobs.find((j) => j.state === "running");
    if (fetch.active.length) {
      const part = running ? fetch.progress[running.id] : null;
      const label = running ? `${running.wanted.artist ? `${running.wanted.artist} — ` : ""}${running.wanted.title || running.wanted.url || ""}` : "En attente";
      const rest = fetch.active.length - (running ? 1 : 0);
      list.push({
        kind: "telechargement",
        title: `Téléchargement${fetch.active.length > 1 ? "s" : ""}`,
        text: `${label}${typeof part === "number" ? ` · ${Math.round(part * 100)} %` : ""}${rest > 0 ? ` (+ ${rest} en attente)` : ""}`,
        percent: typeof part === "number" ? Math.round(part * 100) : -1,
      });
    }
    if (covers.running) {
      const p = covers.progress;
      list.push({
        kind: "pochettes",
        title: "Recherche de pochettes",
        text: p && p.total ? `${p.done} sur ${p.total} · ${p.found} trouvée${p.found > 1 ? "s" : ""}` : "Préparation…",
        percent: p && p.total ? pct(p.done, p.total) : -1,
      });
    }
    if (updater.installing) {
      list.push({ kind: "miseajour", title: "Mise à jour", text: updater.detail ?? "Téléchargement de la nouvelle version…", percent: updater.progress === null ? -1 : Math.round(updater.progress * 100) });
    }
    return list;
  });

  const count = computed(() => tasks.value.length);
  /** Il y a quelque chose à montrer dans « Activité » (en cours ou terminé dans la session). */
  const hasHistory = computed(() => count.value > 0 || share.transfers.length > 0 || fetch.jobs.length > 0 || share.interrupted.length > 0);

  // Une seule notification Android pour tout. La mise à jour a la sienne (téléchargée par
  // Android lui-même, même service) : on ne la retire pas pendant qu'elle tourne.
  watch(
    tasks,
    (list) => {
      const shown = list.filter((t) => t.kind !== "miseajour");
      const [first] = shown;
      if (!first) {
        if (!updater.installing) backgroundTask("activite", null);
        return;
      }
      const more = shown.length > 1 ? ` (+ ${shown.length - 1} autre${shown.length > 2 ? "s" : ""})` : "";
      backgroundTask("activite", { title: first.title, text: `${first.text}${more}`, percent: first.percent });
    },
    { deep: true },
  );

  return { tasks, count, hasHistory };
});
