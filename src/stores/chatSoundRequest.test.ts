import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { FakeRelay } from "@/lib/relayTestKit";
import { publicKey } from "@/lib/e2e";
import { relay as relayApi, type Word } from "@/lib/friendsApi";
import type { Track } from "@/lib/types";

// Retour du 05/12 : une playlist reçue dans la discussion ne reprenait que les morceaux déjà
// présents des deux côtés. Désormais le destinataire demande les sons qui lui manquent et
// l'appli de l'expéditeur les envoie d'elle-même par le partage par code. Le moteur Rust
// (partage par code, bibliothèque, playlists) est simulé.
const rust = vi.hoisted(() => ({
  library: [] as Track[],
  received: [] as Track[],
  created: [] as { id: string; name: string; tracks: string[] }[],
  deleted: [] as string[],
  sent: [] as { track_ids: string[]; name: string; code: string; who: string | null }[],
  device: "pc-mahouna",
}));
vi.mock("@/lib/api", () => ({
  api: {
    defaultRelay: async () => "https://relais.test",
    nearbyStart: async () => {},
    deviceIdentity: async () => rust.device,
    newShareCode: async () => "4821-soleil-guitare",
    remoteReceive: async () => {
      rust.library = [...rust.library, ...rust.received];
      return { name: "Exutoire", kind: "playlist", added_tracks: rust.received.length, skipped_tracks: 0, playlist_id: "partielle", track_ids: rust.received.map((t) => t.id), merged_tracks: 0, duplicate_tracks: 0 };
    },
    remoteSendTracks: async (request: { trackIds: string[]; name: string; code: string; who: string | null }) => {
      rust.sent.push({ track_ids: request.trackIds, name: request.name, code: request.code, who: request.who });
      return { code: request.code };
    },
    scanLibrary: async () => rust.library,
    listPlaylists: async () => [],
    createPlaylist: async (name: string) => {
      rust.created.push({ id: `pl-${rust.created.length + 1}`, name, tracks: [] });
      return `pl-${rust.created.length}`;
    },
    addTracksToPlaylist: async (id: string, ids: string[]) => {
      rust.created.find((p) => p.id === id)!.tracks.push(...ids);
      return ids.length;
    },
    deletePlaylist: async (id: string) => void rust.deleted.push(id),
  },
}));

import { useFriendsStore } from "./friends";
import { useLibraryStore } from "./library";
import { useShareStore } from "./share";

let relay: FakeRelay;
const BASE = "https://relais.test";
const A = { code: "K7QM-2D9X", secret: "a".repeat(64) };
const B = { code: "P3RT-8HJK", secret: "b".repeat(64) };
const TOKEN = "c".repeat(32);
const track = (n: number): Track => ({
  id: `t${n}`,
  path: `/m/t${n}.mp3`,
  title: `Titre ${n}`,
  artist: `Artiste ${n}`,
  album: "Album",
  album_artist: `Artiste ${n}`,
  track_no: null,
  disc_no: null,
  year: null,
  genre: null,
  duration_secs: 200,
  has_cover: false,
  added_secs: 0,
});
const all = Array.from({ length: 60 }, (_, i) => track(i + 1));
const morceaux = all.map((t) => ({ titre: t.title, artiste: t.artist, album: t.album }));

function useLibrary(tracks: Track[]) {
  const library = useLibraryStore();
  library.root = "/m";
  library.tracks = tracks;
  library.all = tracks;
}

beforeEach(async () => {
  localStorage.clear();
  relay = new FakeRelay();
  vi.stubGlobal("fetch", relay.fetch);
  rust.library = [];
  rust.received = [];
  rust.created = [];
  rust.deleted = [];
  rust.sent = [];
  rust.device = "pc-mahouna";
  await relay.post(A.code, "profil", { secret: A.secret, nom: "Mahouna", cle: await publicKey(A.secret) });
  await relay.post(B.code, "profil", { secret: B.secret, nom: "Biggy03", cle: await publicKey(B.secret) });
  await relay.post(B.code, "autoriser", { secret: B.secret, lecteur: A.code, token: TOKEN });
  await relay.post(A.code, "autoriser", { secret: A.secret, lecteur: B.code, token: TOKEN });
  setActivePinia(createPinia());
  useShareStore().relay = BASE;
});

async function asA() {
  setActivePinia(createPinia());
  useShareStore().relay = BASE;
  const friends = useFriendsStore();
  friends.me = { ...A };
  friends.enabled = true;
  friends.friends = [{ code: B.code, name: "Biggy03", avatar: null, readToken: TOKEN, since: 0, pubKey: await publicKey(B.secret) }];
  return friends;
}
async function asB() {
  setActivePinia(createPinia());
  useShareStore().relay = BASE;
  const friends = useFriendsStore();
  friends.me = { ...B };
  friends.enabled = true;
  friends.friends = [{ code: A.code, name: "Mahouna", avatar: null, readToken: TOKEN, since: 0, pubKey: await publicKey(A.secret) }];
  return friends;
}
/** Mots arrivés dans le journal d'un profil. */
async function wordsFor(who: { code: string; secret: string }): Promise<(Word & { id: string })[]> {
  const { entrees } = await relayApi.journal(BASE, who.code, who.secret, 0);
  return entrees.filter((e) => e.type === "mot" && !e.moi) as unknown as (Word & { id: string })[];
}

describe("playlist reçue dans la discussion : les sons partent vraiment", () => {
  it("plus de 40 sons : la liste part sans erreur, avec l'appareil qui répondra", async () => {
    const a = await asA();
    useLibrary(all);
    expect(await a.sendPlaylistWithSounds(B.code, "", { type: "playlist", nom: "Exutoire", morceaux }, all.map((t) => t.id))).toBe(true);
    expect(a.error).toBeNull();
    expect(a.conversations[B.code][0].piece).toMatchObject({ type: "playlist", nom: "Exutoire", appareil: "pc-mahouna" });
  });

  it("le proche demande les sons manquants, l'expéditeur les envoie, la playlist est complète et dans l'ordre", async () => {
    // Chez Mahouna : la playlist part (60 morceaux, liste seule).
    const a = await asA();
    useLibrary(all);
    await a.sendPlaylistWithSounds(B.code, "", { type: "playlist", nom: "Exutoire", morceaux }, all.map((t) => t.id));
    const sent = a.conversations[B.code][0];

    // Chez Biggy03 : 10 morceaux sur 60 déjà là ; la demande porte sur les 50 autres.
    const b = await asB();
    const has = all.filter((_, i) => i % 6 === 0);
    rust.library = [...has];
    rust.received = all.filter((_, i) => i % 6 !== 0);
    useLibrary(has);
    b.conversations = { [A.code]: [{ ...sent, mine: false }] };
    await b.requestPlaylistSounds(A.code, sent.at);
    expect(b.soundRequests[`${A.code}:${sent.at}`]).toMatchObject({ state: "fini" });
    // Playlist créée une fois, complète, dans l'ordre d'origine ; la partielle de la réception est retirée.
    expect(rust.created).toEqual([{ id: "pl-1", name: "Exutoire", tracks: all.map((t) => t.id) }]);
    expect(rust.deleted).toEqual(["partielle"]);
    // La demande n'apparaît pas dans la discussion.
    expect(b.conversations[A.code]).toHaveLength(1);

    // Le relais n'a vu qu'un message chiffré.
    const [request] = await wordsFor(A);
    expect(request.chiffre).toBeTruthy();
    expect(JSON.stringify(request)).not.toContain("Titre 2");
    expect(JSON.stringify(request)).not.toContain("soleil");

    // Chez Mahouna : la demande est lue, les 50 sons partent sur le code attendu.
    const a2 = await asA();
    useLibrary(all);
    await a2.onWord(request);
    expect(rust.sent).toEqual([{ track_ids: rust.received.map((t) => t.id), name: "Exutoire", code: "4821-soleil-guitare", who: "Biggy03" }]);
    // Rien de nouveau dans la discussion : seule la playlist envoyée y reste.
    expect(a2.conversations[B.code].map((l) => l.piece?.type)).toEqual(["playlist"]);
    // Journal relu : pas un deuxième envoi.
    await a2.onWord(request);
    expect(rust.sent).toHaveLength(1);
  }, 30_000);

  it("seul l'appareil qui a envoyé la playlist répond ; une demande trop vieille est ignorée", async () => {
    const a = await asA();
    useLibrary(all);
    const request = { type: "demande-sons" as const, nom: "Exutoire", code: "1234-lune-piano", total: 1, appareil: "telephone-mahouna", morceaux: morceaux.slice(0, 1) };
    await a.answerSoundRequest(B.code, request, Date.now());
    expect(rust.sent).toEqual([]);
    await a.answerSoundRequest(B.code, { ...request, appareil: "pc-mahouna" }, Date.now() - 11 * 60_000);
    expect(rust.sent).toEqual([]);
    await a.answerSoundRequest(B.code, { ...request, appareil: "pc-mahouna" }, Date.now());
    expect(rust.sent).toEqual([{ track_ids: ["t1"], name: "Exutoire", code: "1234-lune-piano", who: "Biggy03" }]);
  });

  it("tout est déjà là : la playlist est créée sans rien demander", async () => {
    const b = await asB();
    rust.library = [...all];
    useLibrary(all);
    b.conversations = { [A.code]: [{ mine: false, texte: "", piece: { type: "playlist", nom: "Exutoire", morceaux }, at: 1000 }] };
    await b.requestPlaylistSounds(A.code, 1000);
    expect(b.soundRequests[`${A.code}:1000`]).toMatchObject({ state: "fini" });
    expect(rust.created[0].tracks).toHaveLength(60);
    expect(await wordsFor(A)).toEqual([]);
  });
});
