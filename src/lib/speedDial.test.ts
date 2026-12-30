import { describe, expect, it } from "vitest";
import { buildSpeedItems } from "./speedDial";
import type { Album, Playlist, Track } from "./types";

const t = (id: string): Track =>
  ({ id, path: `/${id}.mp3`, title: id, artist: "Ana", album: "A", album_artist: "Ana", track_no: null, disc_no: null, year: null, genre: null, duration_secs: 100, has_cover: false, added_secs: 0 }) as Track;

const album = (key: string, added: number): Album => ({
  key,
  title: key,
  artist: "Ana",
  year: null,
  tracks: [t(`${key}-1`), t(`${key}-2`)],
  coverTrack: t(`${key}-1`),
  addedSecs: added,
  durationSecs: 200,
});

const playlist = (id: string): Playlist => ({ id, name: id, track_ids: [`${id}-a`, `${id}-b`], theme: "theme" });

describe("grille d'accès rapides", () => {
  it("met les playlists d'abord, puis les albums les plus récents, sans dépasser la limite", () => {
    const items = buildSpeedItems([playlist("p1"), playlist("p2")], [album("vieux", 1), album("neuf", 9), album("moyen", 5)], 3);
    expect(items).toHaveLength(3);
    expect(items.map((i) => i.type)).toEqual(["playlist", "playlist", "album"]);
    // La place restante va à l'album le plus récent.
    expect(items[2].id).toBe("neuf");
  });

  it("prépare la file de lecture : les morceaux de l'album ou de la playlist", () => {
    const [pl, al] = buildSpeedItems([playlist("p1")], [album("neuf", 9)], 9);
    expect(pl.trackIds).toEqual(["p1-a", "p1-b"]);
    // La clé d'album ne se compare pas aux morceaux : la file doit être prête.
    expect(al.trackIds).toEqual(["neuf-1", "neuf-2"]);
    expect(al.coverTrack?.id).toBe("neuf-1");
    expect(al.subtitle).toBe("Ana");
  });

  it("ne propose que des playlists quand il n'y a pas d'album, et l'inverse", () => {
    expect(buildSpeedItems([playlist("p1")], [], 9).map((i) => i.type)).toEqual(["playlist"]);
    expect(buildSpeedItems([], [album("neuf", 9)], 9).map((i) => i.type)).toEqual(["album"]);
    expect(buildSpeedItems([], [], 9)).toEqual([]);
  });
});
