import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { FakeRelay } from "@/lib/relayTestKit";
import { publicKey } from "@/lib/e2e";
import { toBase64 } from "@/lib/sync";
import type { Track } from "@/lib/types";

// Un son envoyé dans la discussion part avec son fichier (colis chiffré sur le relais), et le
// proche le reçoit en un geste. Le moteur Rust est simulé : l'archive est un tableau d'octets.
const disk = vi.hoisted(() => ({ archive: new Uint8Array(0), written: [] as number[][], forgotten: [] as string[] }));
vi.mock("@/lib/api", () => ({
  api: {
    defaultRelay: async () => "https://relais.test",
    nearbyStart: async () => {},
    parcelPrepare: async () => ({ name: "colis-envoi.mpshare", size: disk.archive.length }),
    parcelRead: async (_name: string, offset: number, len: number) => toBase64(disk.archive.subarray(offset, offset + len)),
    parcelWrite: async (_name: string, data: string, append: boolean) => {
      if (!append) disk.written = [];
      disk.written.push([...Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]);
      return 0;
    },
    parcelImport: async () => ({ name: "Morose", kind: "track", added_tracks: 1, skipped_tracks: 0, playlist_id: null, track_ids: ["recu-1"] }),
    parcelForget: async (name: string) => void disk.forgotten.push(name),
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
const track: Track = { id: "t1", path: "/m/t1.mp3", title: "Morose", artist: "Damso", album: "QALF", album_artist: "Damso", track_no: null, disc_no: null, year: null, genre: null, duration_secs: 200, has_cover: false, added_secs: 0 };

beforeEach(async () => {
  relay = new FakeRelay();
  vi.stubGlobal("fetch", relay.fetch);
  disk.archive = Uint8Array.from({ length: 1_600_000 }, (_, i) => (i * 13) & 0xff);
  disk.written = [];
  disk.forgotten = [];
  await relay.post(A.code, "profil", { secret: A.secret, nom: "Mahouna", cle: await publicKey(A.secret) });
  await relay.post(B.code, "profil", { secret: B.secret, nom: "Biggy03", cle: await publicKey(B.secret) });
  await relay.post(B.code, "autoriser", { secret: B.secret, lecteur: A.code, token: TOKEN });
  setActivePinia(createPinia());
  useShareStore().relay = BASE;
});

describe("son envoyé dans la discussion", () => {
  it("part avec son fichier chiffré, et le proche le reçoit dans ses Reçus", async () => {
    const friends = useFriendsStore();
    friends.me = { ...A };
    friends.enabled = true;
    friends.friends = [{ code: B.code, name: "Biggy03", avatar: null, readToken: TOKEN, since: 0, pubKey: await publicKey(B.secret) }];
    useLibraryStore().tracks = [track];
    useLibraryStore().all = [track];

    expect(await friends.sendTrack(B.code, track, "le son de damso")).toBe(true);
    const line = friends.conversations[B.code][0];
    expect(line.piece).toMatchObject({ type: "morceau", titre: "Morose", colis: { taille: 1_600_000 } });
    expect(friends.error).toBeNull();
    expect(disk.forgotten).toEqual(["colis-envoi.mpshare"]);
    expect(useShareStore().shared[0]).toMatchObject({ id: "t1", direction: "envoye", who: "Biggy03", via: "discussion", title: "Morose" });
    // Le relais n'a reçu que le message chiffré : ni le titre ni la clé du fichier en clair.
    const box = JSON.stringify([...relay.storage(B.code).map.entries()]);
    expect(box).not.toContain("Morose");
    expect(box).not.toContain((line.piece as { colis: { cle: string } }).colis.cle);

    // Chez le proche (même mémoire ici) : la ligne reçue est rejouée, puis le fichier repris.
    setActivePinia(createPinia());
    useShareStore().relay = BASE;
    const other = useFriendsStore();
    other.me = { ...B };
    other.friends = [{ code: A.code, name: "Mahouna", avatar: null, readToken: TOKEN, since: 0, pubKey: await publicKey(A.secret) }];
    other.conversations = { [A.code]: [{ ...line, mine: false }] };
    expect(await other.receivePiece(A.code, line.at)).toBe("recu-1");
    expect(new Uint8Array(disk.written.flat())).toEqual(disk.archive);
    expect(other.conversations[A.code][0].recu).toEqual(["recu-1"]);
    expect(useShareStore().shared[0]).toMatchObject({ id: "recu-1", direction: "recu", who: "Mahouna", via: "discussion" });
  }, 30_000); // chiffrement de quelques Mo : lent quand toute la suite tourne en parallèle

  it("envoie le titre seul, en le disant, si le proche n'est pas à jour", async () => {
    const friends = useFriendsStore();
    friends.me = { ...A };
    friends.enabled = true;
    friends.friends = [{ code: B.code, name: "Biggy03", avatar: null, readToken: TOKEN, since: 0, pubKey: null }];
    await relay.post(B.code, "profil", { secret: B.secret, nom: "Biggy03" });
    expect(await friends.sendTrack(B.code, track, "")).toBe(true);
    expect(friends.conversations[B.code][0].piece).not.toHaveProperty("colis");
    expect(friends.error).toMatch(/mettre Music Player à jour/);
  });
});

describe("plusieurs sons envoyés d'un coup (#8)", () => {
  // Les discussions sont gardées sur l'appareil : repartir d'une discussion vide.
  beforeEach(() => localStorage.clear());
  async function linked() {
    const friends = useFriendsStore();
    friends.me = { ...A };
    friends.enabled = true;
    friends.friends = [{ code: B.code, name: "Biggy03", avatar: null, readToken: TOKEN, since: 0, pubKey: await publicKey(B.secret) }];
    return friends;
  }
  const other: Track = { ...track, id: "t2", path: "/m/t2.mp3", title: "Θ. Macarena" };

  it("part en un message par son, fichier compris ; le texte part avec le premier", async () => {
    disk.archive = Uint8Array.from({ length: 4_000 }, (_, i) => i & 0xff);
    const friends = await linked();
    expect(await friends.sendTracks(B.code, [track, other], "deux sons")).toBe(2);
    const lines = friends.conversations[B.code];
    expect(lines.map((l) => [l.texte, l.piece?.type === "morceau" ? l.piece.titre : null])).toEqual([
      ["deux sons", "Morose"],
      ["", "Θ. Macarena"],
    ]);
    expect(lines.every((l) => l.piece?.type === "morceau" && !!l.piece.colis)).toBe(true);
    expect(friends.batches).toEqual({});
    expect(friends.error).toBeNull();
  }, 30_000);

  it("dit combien sont partis quand l'envoi s'arrête en route", async () => {
    disk.archive = Uint8Array.from({ length: 4_000 }, (_, i) => i & 0xff);
    const friends = await linked();
    const sendTrack = vi.spyOn(friends, "sendTrack").mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await friends.sendTracks(B.code, [track, other, track], "")).toBe(1);
    expect(sendTrack).toHaveBeenCalledTimes(2);
    expect(friends.error).toMatch(/^1 son envoyé sur 3/);
  });
});

describe("playlist de plus de 300 sons jointe (#10)", () => {
  beforeEach(() => localStorage.clear());
  const morceaux = Array.from({ length: 450 }, (_, i) => ({ titre: `Titre ${i}`, artiste: "Damso", album: "QALF" }));

  it("garde les 300 premiers dans le message et envoie la liste complète à côté", async () => {
    const friends = useFriendsStore();
    friends.me = { ...A };
    friends.enabled = true;
    friends.friends = [{ code: B.code, name: "Biggy03", avatar: null, readToken: TOKEN, since: 0, pubKey: await publicKey(B.secret) }];
    expect(await friends.sendPlaylist(B.code, "", { type: "playlist", nom: "Longue", morceaux })).toBe(true);
    const line = friends.conversations[B.code][0];
    expect(line.piece).toMatchObject({ type: "playlist", nom: "Longue", total: 450 });
    expect(line.piece?.type === "playlist" && line.piece.morceaux.length).toBe(300);
    expect(friends.error).toBeNull();

    // Chez le proche : la liste complète est reprise du colis.
    setActivePinia(createPinia());
    useShareStore().relay = BASE;
    const other = useFriendsStore();
    other.me = { ...B };
    other.friends = [{ code: A.code, name: "Mahouna", avatar: null, readToken: TOKEN, since: 0, pubKey: await publicKey(A.secret) }];
    other.conversations = { [A.code]: [{ ...line, mine: false }] };
    expect(await other.receivePlaylist(A.code, line.at)).toBe(true);
    const received = other.conversations[A.code][0].piece;
    expect(received?.type === "playlist" && received.morceaux).toEqual(morceaux);
  }, 30_000);

  it("proche pas à jour : les 300 premiers, et on le dit", async () => {
    const friends = useFriendsStore();
    friends.me = { ...A };
    friends.enabled = true;
    friends.friends = [{ code: B.code, name: "Biggy03", avatar: null, readToken: TOKEN, since: 0, pubKey: null }];
    await relay.post(B.code, "profil", { secret: B.secret, nom: "Biggy03" });
    expect(await friends.sendPlaylist(B.code, "", { type: "playlist", nom: "Longue", morceaux })).toBe(true);
    const piece = friends.conversations[B.code][0].piece;
    expect(piece?.type === "playlist" && piece.morceaux.length).toBe(300);
    expect(piece).not.toHaveProperty("colis");
    expect(friends.error).toMatch(/mettre Music Player à jour/);
  });
});

describe("plusieurs playlists envoyées d'un coup (#9)", () => {
  beforeEach(() => localStorage.clear());

  it("une playlist par message, le texte avec la première, chacune sous son nom", async () => {
    const friends = useFriendsStore();
    friends.me = { ...A };
    friends.enabled = true;
    friends.friends = [{ code: B.code, name: "Biggy03", avatar: null, readToken: TOKEN, since: 0, pubKey: await publicKey(B.secret) }];
    const list = (nom: string, n: number) => ({ type: "playlist" as const, nom, morceaux: Array.from({ length: n }, (_, i) => ({ titre: `${nom} ${i}`, artiste: "A", album: "" })) });
    // Sans morceaux de la bibliothèque rattachés : la liste seule, comme avant.
    expect(await friends.sendPlaylists(B.code, [{ piece: list("Été", 3), trackIds: [] }, { piece: list("Longue", 320), trackIds: [] }], "deux playlists")).toBe(2);
    const lines = friends.conversations[B.code];
    expect(lines.map((l) => [l.texte, l.piece?.type === "playlist" ? l.piece.nom : null])).toEqual([
      ["deux playlists", "Été"],
      ["", "Longue"],
    ]);
    // La seconde dépasse 300 morceaux : liste complète à côté (#10).
    expect(lines[1].piece).toMatchObject({ total: 320 });
    expect(friends.batches).toEqual({});
    expect(friends.error).toBeNull();
  }, 30_000);
});

describe("playlist envoyée avec ses sons (retour du 05/12)", () => {
  beforeEach(() => localStorage.clear());

  it("chaque son part avec la liste, et le proche reprend la playlist complète", async () => {
    disk.archive = Uint8Array.from({ length: 200_000 }, (_, i) => (i * 7) & 0xff);
    const friends = useFriendsStore();
    friends.me = { ...A };
    friends.enabled = true;
    friends.friends = [{ code: B.code, name: "Biggy03", avatar: null, readToken: TOKEN, since: 0, pubKey: await publicKey(B.secret) }];
    const morceaux = [
      { titre: "Morose", artiste: "Damso", album: "QALF" },
      { titre: "Macarena", artiste: "Damso", album: "Ipséité" },
    ];
    expect(await friends.sendPlaylistWithSounds(B.code, "ma playlist", { type: "playlist", nom: "Soirée", morceaux }, ["t1", "t2"])).toBe(true);
    const line = friends.conversations[B.code][0];
    const piece = line.piece as { type: "playlist"; morceaux: { colis?: { taille: number; cle: string } | null }[] };
    expect(piece.morceaux.map((m) => m.colis?.taille)).toEqual([200_000, 200_000]);
    expect(friends.error).toBeNull();
    expect(friends.batches).toEqual({});
    // Le relais ne voit que le message chiffré : ni le nom de la playlist, ni les clés des sons.
    const box = JSON.stringify([...relay.storage(B.code).map.entries()]);
    expect(box).not.toContain("Soirée");
    expect(box).not.toContain(piece.morceaux[0].colis!.cle);

    // Chez le proche : les deux sons sont repris (Reçus), un identifiant par morceau.
    setActivePinia(createPinia());
    useShareStore().relay = BASE;
    const other = useFriendsStore();
    other.me = { ...B };
    other.friends = [{ code: A.code, name: "Mahouna", avatar: null, readToken: TOKEN, since: 0, pubKey: await publicKey(A.secret) }];
    other.conversations = { [A.code]: [{ ...line, mine: false }] };
    expect(await other.receivePlaylistSounds(A.code, line.at)).toEqual(["recu-1", "recu-1"]);
    expect(other.conversations[A.code][0].recu).toEqual(["recu-1", "recu-1"]);
  }, 30_000);

  it("proche pas à jour : la liste seule, et on le dit", async () => {
    const friends = useFriendsStore();
    friends.me = { ...A };
    friends.enabled = true;
    friends.friends = [{ code: B.code, name: "Biggy03", avatar: null, readToken: TOKEN, since: 0, pubKey: null }];
    await relay.post(B.code, "profil", { secret: B.secret, nom: "Biggy03" });
    const morceaux = [{ titre: "Morose", artiste: "Damso", album: "QALF" }];
    expect(await friends.sendPlaylistWithSounds(B.code, "", { type: "playlist", nom: "Soirée", morceaux }, ["t1"])).toBe(true);
    const piece = friends.conversations[B.code][0].piece as { morceaux: { colis?: unknown }[] };
    expect(piece.morceaux[0]).not.toHaveProperty("colis");
    expect(friends.error).toMatch(/mettre Music Player à jour/);
  });
});
