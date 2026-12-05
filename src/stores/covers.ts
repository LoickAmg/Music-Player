import { defineStore } from "pinia";
import { api, onCoverBackfillProgress } from "@/lib/api";
import { backgroundTask } from "@/lib/androidMedia";
import { useUiStore } from "./ui";

export interface CoverProgress {
  done: number;
  total: number;
  found: number;
}

let listening = false;

/**
 * Recherche des pochettes manquantes, suivie hors de l'écran Réglages (retour du 05/12 : en
 * quittant les Réglages puis en revenant, l'avancement avait disparu et un nouvel appui disait
 * « déjà en cours » sans plus rien montrer). L'état vit ici, l'avancement arrive par
 * l'événement de Rust même si la page qui a lancé la recherche n'est plus affichée, et la
 * notification Android garde la recherche en vie quand on quitte l'appli.
 */
export const useCoversStore = defineStore("covers", {
  state: () => ({
    running: false,
    progress: null as CoverProgress | null,
  }),
  actions: {
    /** Écoute l'avancement (une fois, au démarrage de l'appli). */
    async listen() {
      if (listening) return;
      listening = true;
      await onCoverBackfillProgress((p) => this.onProgress(p));
    },
    onProgress(p: CoverProgress) {
      this.progress = p;
      // Recherche lancée avant que la page soit rechargée : elle reste suivie.
      this.running = p.done < p.total;
      this.notice();
    },
    notice() {
      const p = this.progress;
      if (!this.running) return backgroundTask("pochettes", null);
      const text = p && p.total ? `${p.done} sur ${p.total} · ${p.found} trouvée${p.found > 1 ? "s" : ""}` : "Préparation…";
      backgroundTask("pochettes", { title: "Recherche de pochettes", text, percent: p && p.total ? Math.round((p.done / p.total) * 100) : -1 });
    },
    async start(ids: string[]) {
      if (this.running || !ids.length) return;
      const ui = useUiStore();
      this.running = true;
      this.progress = null;
      this.notice();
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
        ui.notify(`Recherche de pochettes impossible : ${message}`);
      } finally {
        if (!alreadyRunning) {
          this.running = false;
          this.notice();
        }
      }
    },
  },
});
