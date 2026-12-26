import { defineStore } from "pinia";
import { api, onCoverBackfillProgress } from "@/lib/api";
import { useUiStore } from "./ui";
import { useLibraryStore } from "./library";
import type { CoverProgress, CoverSearchItem } from "@/lib/coverSearch";

export type { CoverProgress } from "@/lib/coverSearch";

const HISTORY_KEY = "mp:cover-search-history";
function readHistory(): CoverSearchItem[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is CoverSearchItem =>
      item && typeof item.id === "string" && typeof item.title === "string" &&
      typeof item.artist === "string" && typeof item.album === "string" &&
      ["pending", "searching", "found", "not_found", "interrupted"].includes(item.status)) : [];
  } catch {
    return [];
  }
}
function saveHistory(items: CoverSearchItem[]) {
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(items)); } catch { /* stockage indisponible */ }
}

let listening = false;

/**
 * Recherche des pochettes manquantes, suivie hors de l'écran Réglages (retour du 05/12 : en
 * quittant les Réglages puis en revenant, l'avancement avait disparu et un nouvel appui disait
 * « déjà en cours » sans plus rien montrer). L'état vit ici, l'avancement arrive par
 * l'événement de Rust même si la page qui a lancé la recherche n'est plus affichée, et la
 * notification Android (store « activité ») garde la recherche en vie quand on quitte l'appli.
 */
export const useCoversStore = defineStore("covers", {
  state: () => ({
    running: false,
    progress: null as CoverProgress | null,
    results: readHistory(),
  }),
  actions: {
    /** Écoute l'avancement (une fois, au démarrage de l'appli). */
    async listen() {
      if (listening) return;
      listening = true;
      await onCoverBackfillProgress((p) => this.onProgress(p));
    },
    onProgress(p: CoverProgress) {
      this.progress = { done: p.done, total: p.total, found: p.found, ...(p.complete === undefined ? {} : { complete: p.complete }) };
      if (p.item) {
        const index = this.results.findIndex((item) => item.id === p.item!.id);
        if (index < 0) this.results.push(p.item);
        else this.results[index] = p.item;
      }
      // Recherche lancée avant que la page soit rechargée : elle reste suivie.
      this.running = p.complete === undefined ? p.done < p.total : !p.complete;
      if (!this.running) saveHistory(this.results);
    },
    async start(ids: string[], keepResults = false) {
      if (this.running || !ids.length) return;
      const ui = useUiStore();
      this.running = true;
      this.progress = null;
      const library = useLibraryStore();
      const next = ids.map((id): CoverSearchItem => {
        const track = library.byId(id);
        return { id, title: track?.title ?? id, artist: track?.artist ?? "", album: track?.album ?? "", status: "pending", detail: null };
      });
      if (keepResults) {
        const replacements = new Map(next.map((item) => [item.id, item]));
        this.results = this.results.map((item) => replacements.get(item.id) ?? item);
      } else {
        this.results = next;
      }
      let alreadyRunning = false;
      try {
        // La bibliothèque se met à jour toute seule (événement « library-updated », App.vue).
        const found = await api.backfillMissingCovers(ids);
        ui.notify(found > 0 ? `${found} pochette${found > 1 ? "s" : ""} retrouvée${found > 1 ? "s" : ""}.` : "Aucune pochette trouvée pour ces morceaux.");
      } catch (e) {
        const message = String(e);
        // Recherche déjà lancée (page rechargée entre-temps) : on la suit au lieu d'échouer.
        if (message.includes("déjà en cours")) {
          alreadyRunning = true;
          ui.notify("La recherche de pochettes est déjà en cours : son avancement s'affiche ici.");
          return;
        }
        for (const item of this.results) {
          if (item.status === "pending" || item.status === "searching") {
            item.status = "interrupted";
            item.detail = message;
          }
        }
        ui.notify(`Recherche de pochettes impossible : ${message}`);
      } finally {
        if (!alreadyRunning) {
          this.running = false;
          saveHistory(this.results);
        }
      }
    },
  },
});
