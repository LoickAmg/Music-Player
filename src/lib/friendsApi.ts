// Client du relais pour les Proches (voir relay/src/index.js) : profil par code d'ami,
// messages (demande, accord, retrait), statut d'écoute lu par les seuls amis autorisés,
// annuaire de zone sur option.

/** Alphabet des codes d'ami : sans 0/O ni 1/I, faciles à dicter. */
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const CODE_PATTERN = /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/;

export function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]);
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

/** Saisie libre (« k7qm 2d9x », « K7QM2D9X ») → code canonique, ou null. */
export function parseCode(input: string): string | null {
  const raw = input.toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (raw.length !== 8) return null;
  const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
  return CODE_PATTERN.test(code) ? code : null;
}

export function hex(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface Card {
  code: string;
  nom: string;
  avatar: string | null;
  /** Clé publique (messages chiffrés de bout en bout) ; absente des profils d'avant 0.5.14. */
  cle?: string | null;
}

/** Ce qu'écoute un ami (à l'instant `at`, ms). */
export interface Presence {
  title: string;
  artist: string;
  album: string;
  playing: boolean;
  duration: number;
  position: number;
  at: number;
}

export interface Message {
  type: "demande" | "accord" | "retrait";
  de: string;
  nom: string;
  avatar: string | null;
  token: string | null;
  at: number;
}

/** Morceau ou playlist joint à un mot (décrits, jamais de fichier). */
/** Son joint à un message : déposé chiffré sur le relais (7 jours), clé dans le message. */
export interface ParcelRef {
  id: string;
  /** Clé AES-256 (base64) : seuls l'expéditeur et le destinataire la connaissent. */
  cle: string;
  /** Taille de l'archive (octets). */
  taille: number;
}

export type Piece =
  | { type: "morceau"; titre: string; artiste: string; album: string; colis?: ParcelRef | null }
  | {
      type: "playlist";
      nom: string;
      /** Les 300 premiers morceaux au plus (lus par toutes les versions). \`colis\` : le fichier
       *  du son, joint quand la playlist part avec ses sons (40 au plus) ; ignoré par les
       *  versions d'avant, qui gardent la liste des titres. */
      morceaux: { titre: string; artiste: string; album: string; colis?: ParcelRef | null }[];
      /** Au-delà de 300 (#10) : nombre total, et liste complète dans un colis chiffré. */
      total?: number;
      colis?: ParcelRef | null;
      /** Appareil qui a envoyé la playlist : c'est lui qui répond à une demande de sons. */
      appareil?: string;
    }
  | {
      /**
       * Demande des sons d'une playlist reçue (retour du 05/12 : « ça n'envoie pas vraiment »).
       * Jamais affichée : l'appli de l'expéditeur envoie d'elle-même les morceaux demandés par
       * le partage par code (\`code\`, choisi par le destinataire qui attend déjà dessus). Les
       * morceaux manquants sont dans \`morceaux\`, ou dans un colis chiffré s'ils sont nombreux.
       */
      type: "demande-sons";
      nom: string;
      code: string;
      total: number;
      appareil?: string;
      morceaux?: { titre: string; artiste: string; album: string }[];
      colis?: ParcelRef | null;
    };

/** Mot reçu d'un proche (messagerie). */
export interface Word {
  type: "mot";
  de: string;
  texte: string;
  piece: Piece | null;
  /** Message chiffré de bout en bout (texte et pièce jointe y sont). */
  chiffre?: string | null;
  at: number;
}

/** Entrée écrite par un appareil du propriétaire (plusieurs appareils sur un même profil). */
export interface SelfEntry {
  type: "ami" | "oubli" | "attente" | "envoye";
  moi: true;
  code: string;
  nom: string;
  avatar: string | null;
  token: string | null;
  texte: string;
  piece: Piece | null;
  chiffre?: string | null;
  at: number;
}

/** Journal du profil : messages reçus et entrées des appareils du propriétaire. */
export type JournalEntry = ((Message | Word) & { id: string; moi?: undefined }) | (SelfEntry & { id: string });

/** Avis reçu (« Un avis ? »), lu par l'administrateur. */
export interface AvisItem {
  id: string;
  kind: "bug" | "suggestion" | "idee" | "avis" | "autre";
  message: string;
  name: string;
  contact: string;
  screen: string;
  version: string;
  platform: string;
  images: number;
  statut: "nouveau" | "lu" | "traite";
  at: number;
}

export class RelayError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export function relayBase(relay: string): string {
  return relay.trim().replace(/^ws(s?):\/\//, "http$1://").replace(/\/+$/, "");
}

async function call<T>(base: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(base + path, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
  } catch {
    // Coupure de notre côté, ou réponse du relais refusée en route : on distingue les deux cas.
    const reachable = await fetch(`${base}/`, { mode: "no-cors" }).then(
      () => true,
      () => false,
    );
    throw new RelayError(
      reachable
        ? "Le relais n'a pas pu répondre : réessayez dans un instant."
        : "Relais injoignable : vérifiez la connexion Internet.",
      0,
    );
  }
  const data = (await response.json().catch(() => ({}))) as T & { erreur?: string };
  if (!response.ok) throw new RelayError(data.erreur ?? `Erreur du relais (${response.status})`, response.status);
  return data;
}

export const relay = {
  saveProfile: (base: string, code: string, secret: string, nom: string, avatar: string | null, cle: string) =>
    call<Card>(base, `/v1/profil/${code}/profil`, { secret, nom, avatar, cle }),
  /** Efface tout ce que le relais garde de ce profil. */
  erase: (base: string, code: string, secret: string) => call<{ ok: true }>(base, `/v1/profil/${code}/effacer`, { secret }),
  card: (base: string, code: string) => call<Card>(base, `/v1/profil/${code}/carte`),
  /** Colis (son joint à un message) : dépôt d'un morceau chiffré, état, lecture. */
  parcelPut: (base: string, id: string, body: { de: string; secret: string; n: number; total: number; data: string }) =>
    call<{ recus: number; total: number }>(base, `/v1/colis/${id}/deposer`, body),
  parcelState: (base: string, id: string) => call<{ recus: number; total: number; complet: boolean }>(base, `/v1/colis/${id}/etat`, {}),
  parcelRead: (base: string, id: string, n: number) => call<{ data: string; total: number }>(base, `/v1/colis/${id}/lire`, { n }),
  setStatus: (base: string, code: string, secret: string, statut: Omit<Presence, "at"> | null) =>
    call<{ ok: true }>(base, `/v1/profil/${code}/statut`, { secret, statut }),
  grant: (base: string, code: string, secret: string, lecteur: string, token: string) =>
    call<{ ok: true }>(base, `/v1/profil/${code}/autoriser`, { secret, lecteur, token }),
  revoke: (base: string, code: string, secret: string, lecteur: string) =>
    call<{ ok: true }>(base, `/v1/profil/${code}/retirer`, { secret, lecteur }),
  /** `preuve` : le secret de l'expéditeur, vérifié par le relais et jamais transmis au destinataire. */
  send: (base: string, to: string, message: Omit<Message, "at">, preuve: string) =>
    call<{ ok: true }>(base, `/v1/profil/${to}/message`, { ...message, preuve }),
  /** Mot à un proche : `token` est celui qu'il nous a donné (preuve qu'on est son ami). */
  word: (base: string, to: string, word: { de: string; token: string; texte: string; piece: Piece | null; chiffre?: string | null }) =>
    call<{ ok: true }>(base, `/v1/profil/${to}/message`, { type: "mot", ...word }),
  journal: (base: string, code: string, secret: string, depuis: number) =>
    call<{ entrees: JournalEntry[] }>(base, `/v1/profil/${code}/journal`, { secret, depuis }),
  note: (base: string, code: string, secret: string, entree: Partial<SelfEntry>) =>
    call<{ ok: true }>(base, `/v1/profil/${code}/ecrire`, { secret, entree }),
  inbox: (base: string, code: string, secret: string) =>
    call<{ messages: (Message | Word)[] }>(base, `/v1/profil/${code}/boite`, { secret }),
  friends: (base: string, lecteur: string, amis: { code: string; token: string }[]) =>
    call<{ amis: { code: string; carte?: Card; statut?: Presence | null; refuse?: boolean }[] }>(base, "/v1/amis", {
      lecteur,
      amis,
    }),
  /** Ancien compte (0.5.13 et avant) : dernière lecture de sa sauvegarde, puis effacement. */
  downloadChunk: (base: string, code: string, cle: string, n: number) =>
    call<{ total: number; at: number; data: string }>(base, `/v1/profil/${code}/recuperer`, { cle, n }),
  forgetAccount: (base: string, code: string, secret: string) => call<{ ok: true }>(base, `/v1/profil/${code}/sanscompte`, { secret }),
  /** Appareils liés : état commun chiffré. */
  syncState: (base: string, code: string, secret: string) => call<{ version: string | null }>(base, `/v1/profil/${code}/synchroetat`, { secret }),
  syncRead: (base: string, code: string, secret: string, n: number) =>
    call<{ version: string; total: number; data: string }>(base, `/v1/profil/${code}/synchrolire`, { secret, n }),
  syncWrite: (base: string, code: string, secret: string, chunk: { envoi: string; attendu: string | null; n: number; total: number; data: string }) =>
    call<{ ok: true; version?: string }>(base, `/v1/profil/${code}/synchroenvoi`, { secret, ...chunk }),
  /** Avis : dépôt (public) ; le reste avec le code administrateur. */
  sendAvis: (base: string, avis: Record<string, unknown>) => call<{ ok: true; message: string }>(base, "/v1/avis", avis),
  avisCount: (base: string, admin: string) =>
    call<{ nouveaux: number; dernier: AvisItem | null }>(base, "/v1/avis/nouveaux", { admin }),
  avisList: (base: string, admin: string) => call<{ avis: AvisItem[] }>(base, "/v1/avis/liste", { admin }),
  avisImage: (base: string, admin: string, id: string, n: number) => call<{ data: string }>(base, "/v1/avis/image", { admin, id, n }),
  avisStatus: (base: string, admin: string, id: string, statut: AvisItem["statut"]) =>
    call<{ ok: true }>(base, "/v1/avis/statut", { admin, id, statut }),
  avisDelete: (base: string, admin: string, id: string) => call<{ ok: true }>(base, "/v1/avis/supprimer", { admin, id }),
  zone: (base: string) => call<{ zone: string | null; profils: Card[] }>(base, "/v1/zone"),
  announce: (base: string, code: string, secret: string, visible: boolean) =>
    call<{ zone: string | null }>(base, "/v1/zone", { code, secret, visible }),
};

/** Photo de profil réduite (72 px, JPEG) pour la carte d'ami. */
export async function smallAvatar(url: string | null): Promise<string | null> {
  if (!url) return null;
  try {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = url;
    await img.decode();
    const size = 72;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
    const data = canvas.toDataURL("image/jpeg", 0.8);
    return data.length <= 24 * 1024 ? data : null;
  } catch {
    return null;
  }
}
