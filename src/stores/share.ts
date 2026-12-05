import { defineStore } from "pinia";
import { api } from "@/lib/api";
import { alert } from "@/lib/alerts";
import { updateRate } from "@/lib/pace";
import { taskbarProgress } from "@/lib/taskbar";
import { useDevicesStore } from "./devices";
import { useLibraryStore } from "./library";
import { usePlaylistsStore } from "./playlists";
import type { NearbyPeer, SavedSend, ShareImportResult, ShareItem, ShareOffer, TransferProgress } from "@/lib/types";

// Réglages du partage (par appareil).
const VISIBLE_KEY = "mp:share-visible";
const RELAY_KEY = "mp:share-relay";
/** Morceaux reçus et envoyés récemment, à retrouver sans les chercher (page d'accueil). */
const SHARED_KEY = "mp:partages-recents";
const MAX_SHARED = 500;

export interface SharedTrack {
  id: string;
  direction: "recu" | "envoye";
  at: number;
  /** Avec qui (nom du proche, de l'appareil voisin…), quand on le sait. */
  who?: string;
  /** Par où : discussion avec un proche, partage (Wi-Fi, code, fichier) ou copie entre mes appareils. */
  via?: "discussion" | "partage" | "appareils";
  /** Titre et artiste au moment du partage (le morceau peut avoir quitté la bibliothèque). */
  title?: string;
  artist?: string;
}

function readShared(): SharedTrack[] {
  try {
    const list = JSON.parse(localStorage.getItem(SHARED_KEY) ?? "[]") as SharedTrack[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // réglage valable pour la session
  }
}

let counter = 0;
function newId(): string {
  counter += 1;
  return `t${Date.now().toString(36)}${counter}`;
}

/** Envoi ou réception suivi dans l'interface. */
export interface Transfer {
  id: string;
  direction: "envoi" | "reception";
  /** Ce qui est partagé (nom du morceau ou de la playlist), quand on le sait. */
  label: string;
  /** Appareil voisin, ou code de partage. */
  peer: string | null;
  code: string | null;
  progress: TransferProgress;
  result: ShareImportResult | null;
  /** Débit mesuré (octets/s, lissé), ou null tant qu'il n'est pas connu. */
  rate: number | null;
  /** Dernière mesure : instant (ms) et octets transférés. */
  sampleAt: number;
  sampleDone: number;
  /** Morceaux concernés, notés comme envoyés une fois l'envoi fini. */
  trackIds?: string[];
  /** Pour l'historique : avec qui, par où. */
  meta?: Pick<SharedTrack, "who" | "via">;
}

/** Transfert encore en cours (pas fini, refusé ni en échec). */
export function isRunning(t: Transfer): boolean {
  return ["attente", "envoi", "reception", "reprise"].includes(t.progress.stage);
}

export const useShareStore = defineStore("share", {
  state: () => ({
    /** Fenêtre « Partager » ouverte pour cet élément. */
    sharing: null as (ShareItem & { name: string }) | null,
    /** Fenêtre « Recevoir avec un code » ouverte. */
    receiving: false,
    peers: [] as NearbyPeer[],
    scanning: false,
    scanError: null as string | null,
    transfers: [] as Transfer[],
    /** Envois proposés par un appareil voisin, en attente de réponse. */
    offers: [] as { id: string; offer: ShareOffer }[],
    /** Appareil visible des voisins (et prêt à recevoir) pendant que l'appli est ouverte. */
    visible: read(VISIBLE_KEY) !== "0",
    /** Relais choisi sur cet appareil (vide : celui de l'application). */
    relay: read(RELAY_KEY) ?? "",
    defaultRelay: null as string | null,
    /** Nom sous lequel cet appareil se présente. */
    deviceName: "",
    /** Code d'ami (Proches) annoncé aux voisins, s'il est activé. */
    friendCode: null as string | null,
    shared: readShared(),
    /** Envois par code interrompus (appli fermée en route) : à reprendre avec le même code. */
    interrupted: [] as SavedSend[],
  }),
  getters: {
    relayInUse: (s): string | null => s.relay.trim() || s.defaultRelay,
    byId: (s) => (id: string) => s.transfers.find((t) => t.id === id) ?? null,
  },
  actions: {
    async init(deviceName: string) {
      try {
        this.defaultRelay = await api.defaultRelay();
      } catch {
        this.defaultRelay = null;
      }
      await this.setDeviceName(deviceName);
      await this.loadInterrupted();
      if (this.interrupted.length) {
        const first = this.interrupted[0];
        alert("partages", "Envoi interrompu", `« ${first.name} » s'est arrêté en route : reprenez-le avec le même code depuis Activité.`);
      }
      // Morceaux reçus déplacés dans « Musique/Music Player/Reçus » : nouveaux identifiants.
      const moved = new Map(await api.takeMovedTracks().catch(() => [] as [string, string][]));
      if (moved.size) {
        this.shared = this.shared.map((s) => ({ ...s, id: moved.get(s.id) ?? s.id }));
        write(SHARED_KEY, JSON.stringify(this.shared));
      }
    },
    /** Nom affiché aux voisins (nom du profil) ; relance la visibilité si besoin. */
    async setDeviceName(name: string) {
      this.deviceName = name;
      if (this.visible) await this.startVisible();
    },
    async startVisible() {
      try {
        await api.nearbyStart(this.deviceName, this.friendCode);
      } catch {
        // pas de réseau local (hors ligne, mode avion) : réessayé au prochain retour dans l'appli
      }
    },
    async setVisible(on: boolean) {
      this.visible = on;
      write(VISIBLE_KEY, on ? "1" : "0");
      if (on) await this.startVisible();
      else await api.nearbyStop().catch(() => {});
    },
    async setFriendCode(code: string | null) {
      if (this.friendCode === code) return;
      this.friendCode = code;
      if (this.visible && this.deviceName) await this.startVisible();
    },
    setRelay(url: string) {
      this.relay = url.trim();
      write(RELAY_KEY, this.relay || null);
    },

    /** Ces morceaux viennent d'être reçus ou envoyés : en tête de la page d'accueil. */
    noteShared(ids: string[], direction: SharedTrack["direction"], meta: Pick<SharedTrack, "who" | "via"> = {}) {
      if (!ids.length) return;
      const at = Date.now();
      const library = useLibraryStore();
      const kept = this.shared.filter((s) => !(s.direction === direction && ids.includes(s.id) && s.who === meta.who));
      const added = ids.map((id) => {
        const t = library.byId(id);
        return { id, direction, at, via: meta.via ?? "partage", ...(meta.who ? { who: meta.who } : {}), ...(t ? { title: t.title, artist: t.artist } : {}) };
      });
      this.shared = [...added, ...kept].slice(0, MAX_SHARED);
      write(SHARED_KEY, JSON.stringify(this.shared));
    },
    /** Morceaux d'un élément partagé. */
    idsOf(item: ShareItem): string[] {
      if (item.kind === "track") return [item.id];
      if (item.kind === "copy") return (item.id.split("|")[1] ?? "").split(",").filter(Boolean);
      return item.kind === "playlist" ? (usePlaylistsStore().byId(item.id)?.track_ids ?? []) : [];
    },

    open(item: ShareItem, name: string) {
      this.sharing = { ...item, name };
      this.peers = [];
      void this.scan();
    },
    close() {
      this.sharing = null;
    },
    async scan() {
      this.scanning = true;
      this.scanError = null;
      try {
        this.peers = await api.nearbyScan();
      } catch (e) {
        this.scanError = String(e);
      } finally {
        this.scanning = false;
      }
    },

    track(t: Omit<Transfer, "progress" | "result" | "rate" | "sampleAt" | "sampleDone">): Transfer {
      const transfer: Transfer = {
        ...t,
        progress: {
          id: t.id,
          stage: "attente",
          done: 0,
          total: 0,
          message: null,
        },
        result: null,
        rate: null,
        sampleAt: 0,
        sampleDone: 0,
      };
      this.transfers.unshift(transfer);
      // L'objet suivi par Vue (et non l'objet d'origine) : ses changements s'affichent.
      return this.transfers[0];
    },
    onProgress(p: TransferProgress) {
      const t = this.byId(p.id);
      if (!t) return;
      const moving = p.stage === "envoi" || p.stage === "reception";
      updateRate(t, p.done, moving);
      t.progress = { ...p, message: p.message ?? null };
      if (p.stage === "fini") this.noteSent(t);
      if (p.stage === "erreur" && t.direction === "envoi" && t.code) void this.loadInterrupted();
      this.syncBackground();
    },
    finish(id: string, stage: TransferProgress["stage"], message: string | null) {
      const t = this.byId(id);
      if (t) t.progress = { ...t.progress, stage, message };
      // Envoi par code coupé : il devient reprenable (gardé sur le disque par Rust).
      if (t && t.direction === "envoi" && t.code && stage === "erreur") void this.loadInterrupted();
      if (t && stage === "fini") this.noteSent(t);
      this.syncBackground();
    },
    noteSent(t: Transfer) {
      if (t.direction !== "envoi" || !t.trackIds) return;
      this.noteShared(t.trackIds, "envoye", t.meta);
      t.trackIds = undefined;
    },
    /** Barre des tâches de l'ordinateur ; la notification Android est tenue par le store
     *  « activité », qui regroupe toutes les tâches en cours. */
    syncBackground() {
      const running = this.transfers.filter(isRunning);
      if (!running.length) {
        taskbarProgress(null);
        return;
      }
      const t = running[0];
      const p = t.progress;
      const percent =
        p.total > 0 && (p.stage === "envoi" || p.stage === "reception") ? Math.round((p.done / p.total) * 100) : -1;
      taskbarProgress(percent);
    },
    dismiss(id: string) {
      this.transfers = this.transfers.filter((t) => t.id !== id);
    },
    async cancel(id: string) {
      await api.transferCancel(id).catch(() => {});
    },

    /** Envoi à un appareil voisin. */
    async sendNearby(peer: NearbyPeer) {
      if (!this.sharing) return;
      const id = this.sendNearbyItem(peer, { kind: this.sharing.kind, id: this.sharing.id }, this.sharing.name);
      await new Promise<void>((resolve) => {
        const stop = setInterval(() => {
          const t = this.byId(id);
          if (!t || !isRunning(t)) {
            clearInterval(stop);
            resolve();
          }
        }, 300);
      });
    },
    /** Envoi à un voisin, suivi par son identifiant (l'envoi continue en arrière-plan). */
    sendNearbyItem(peer: NearbyPeer, item: ShareItem, label: string): string {
      const t = this.track({ id: newId(), direction: "envoi", label, peer: peer.name, code: null });
      t.trackIds = this.idsOf(item);
      api.nearbySend(peer, item, this.deviceName, t.id).then(
        () => this.finish(t.id, "fini", null),
        (e) => {
          const message = String(e);
          this.finish(t.id, message.includes("refusé") ? "refuse" : "erreur", message);
        },
      );
      return t.id;
    },
    /** Envoi à distance : renvoie le code à transmettre (l'envoi attend en arrière-plan). */
    async sendRemote(): Promise<string | null> {
      if (!this.sharing) return null;
      return this.sendRemoteItem({ kind: this.sharing.kind, id: this.sharing.id }, this.sharing.name);
    },
    async sendRemoteItem(item: ShareItem, label: string): Promise<string | null> {
      return (await this.sendRemoteItemTracked(item, label))?.code ?? null;
    },
    /** Envoi à distance suivi : identifiant du transfert et code, ou null si l'envoi n'a pas pu
     *  commencer. */
    async sendRemoteItemTracked(item: ShareItem, label: string): Promise<{ id: string; code: string } | null> {
      const t = this.track({
        id: newId(),
        direction: "envoi",
        label,
        peer: null,
        code: null,
      });
      t.trackIds = this.idsOf(item);
      try {
        const { code } = await api.remoteSendStart(item, this.deviceName, this.relay.trim() || null, t.id);
        t.code = code;
        return { id: t.id, code };
      } catch (e) {
        this.finish(t.id, "erreur", String(e));
        return null;
      }
    },
    async loadInterrupted() {
      try {
        this.interrupted = (await api.pendingRemoteSends()) ?? [];
      } catch {
        this.interrupted = [];
      }
    },
    /** Reprend un envoi interrompu, même code : le destinataire le saisit de nouveau (ou sa
     *  réception, toujours ouverte, se reconnecte) et repart de la partie manquante. */
    async resumeInterrupted(id: string): Promise<string | null> {
      const saved = this.interrupted.find((s) => s.id === id);
      if (!saved) return null;
      this.interrupted = this.interrupted.filter((s) => s.id !== id);
      const t = this.track({ id: newId(), direction: "envoi", label: saved.name, peer: null, code: saved.code, meta: saved.who ? { who: saved.who, via: "discussion" } : undefined });
      try {
        const { code } = await api.resumeRemoteSend(id, this.deviceName, this.relay.trim() || null, t.id);
        t.code = code;
        return code;
      } catch (e) {
        this.finish(t.id, "erreur", String(e));
        void this.loadInterrupted();
        return null;
      }
    },
    async forgetInterrupted(id: string) {
      this.interrupted = this.interrupted.filter((s) => s.id !== id);
      await api.forgetRemoteSend(id).catch(() => {});
    },
    /** Sons demandés par un proche depuis une discussion : envoyés avec son code (il attend
     *  dans la salle). Suivi dans Activité, repris comme un envoi par code. */
    async sendRequestedTracks(request: { trackIds: string[]; name: string; code: string; who: string | null }): Promise<boolean> {
      const t = this.track({ id: newId(), direction: "envoi", label: request.name, peer: null, code: request.code, meta: { who: request.who ?? undefined, via: "discussion" } });
      t.trackIds = request.trackIds;
      try {
        await api.remoteSendTracks(request, this.deviceName, this.relay.trim() || null, t.id);
        return true;
      } catch (e) {
        this.finish(t.id, "erreur", String(e));
        return false;
      }
    },

    /** Réception avec un code saisi. */
    async receiveRemote(code: string): Promise<Transfer> {
      const t = this.receiveRemoteTracked(code, "");
      await new Promise<void>((resolve) => {
        const stop = setInterval(() => {
          if (!isRunning(t) && (t.result || t.progress.stage !== "attente")) {
            clearInterval(stop);
            resolve();
          }
        }, 300);
      });
      return t;
    },
    /** Réception suivie : le transfert, qui continue en arrière-plan. */
    receiveRemoteTracked(code: string, label: string, meta?: Transfer["meta"], patient = false): Transfer {
      const t = this.track({
        id: newId(),
        direction: "reception",
        label,
        peer: null,
        code: code.trim(),
        meta,
      });
      void this.runReceive(t, code, patient);
      return t;
    },
    async runReceive(t: Transfer, code: string, patient = false) {
      try {
        t.result = await api.remoteReceive(code, this.relay.trim() || null, t.id, patient);
        if (!t.label || t.result.kind !== "track") t.label = t.result.name;
        this.noteShared(t.result.track_ids, "recu", t.meta);
        this.finish(t.id, "fini", null);
      } catch (e) {
        this.finish(t.id, "erreur", String(e));
      }
    },

    /** Envoi proposé par un voisin : en attente de réponse. */
    onOffer(id: string, offer: ShareOffer) {
      // Copie demandée par cet appareil à un autre des miens : acceptée sans question.
      if (useDevicesStore().claimOffer(offer)) {
        this.offers.push({ id, offer: { ...offer, name: `Copie depuis ${offer.from}` } });
        void this.answer(id, true);
        return;
      }
      this.offers.push({ id, offer });
      const what = offer.kind === "playlist" ? `la playlist « ${offer.name} »` : `« ${offer.name} »`;
      alert("partages", `${offer.from} veut vous envoyer un son`, `${what} : ouvrez Music Player pour accepter ou refuser.`, { silentInApp: true });
    },
    async answer(id: string, accept: boolean) {
      const pending = this.offers.find((o) => o.id === id);
      this.offers = this.offers.filter((o) => o.id !== id);
      await api.nearbyAnswer(id, accept).catch(() => {});
      if (accept && pending) {
        this.track({
          id,
          direction: "reception",
          label: pending.offer.name,
          peer: pending.offer.from,
          code: null,
        });
      }
    },
    onReceived(result: ShareImportResult) {
      const copy = useDevicesStore().onReceived(result.name);
      this.noteShared(result.track_ids, "recu", copy ? { who: copy, via: "appareils" } : {});
      const n = result.track_ids.length;
      if (copy) alert("appareils", "Copie terminée", `${n} son${n > 1 ? "s" : ""} copié${n > 1 ? "s" : ""} depuis ${copy}, dans Musique › Music Player › Reçus.`);
      else alert("partages", "Son reçu", `${result.name} : rangé dans Musique › Music Player › Reçus.`);
      const t = this.transfers.find((x) => x.direction === "reception" && !x.result && x.label === result.name);
      if (t) t.result = result;
    },
  },
});
