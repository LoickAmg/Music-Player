import { describe, expect, it, vi } from "vitest";
import type { Track } from "./types";

// « Rechercher une autre pochette » : l'image affichée doit changer tout de suite, même si
// le fichier de cache garde le même chemin (la vue web garderait l'ancienne image).
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => `asset://${path}` }));
const getCover = vi.hoisted(() => vi.fn(async () => "/cache/t1.jpg"));
vi.mock("./api", () => ({ api: { getCover } }));

import { coverEpoch, coverUrl, forgetCover } from "./covers";

const track = { id: "t1", path: "/m/t1.mp3", has_cover: true } as Track;

describe("pochette changée", () => {
  it("est relue avec une adresse neuve, et les images affichées sont prévenues", async () => {
    expect(await coverUrl(track)).toBe("asset:///cache/t1.jpg");
    expect(await coverUrl(track)).toBe("asset:///cache/t1.jpg");
    expect(getCover).toHaveBeenCalledTimes(1);

    const epoch = coverEpoch.value;
    forgetCover("t1");
    expect(coverEpoch.value).toBe(epoch + 1);
    const fresh = await coverUrl(track);
    expect(getCover).toHaveBeenCalledTimes(2);
    expect(fresh).toMatch(/^asset:\/\/\/cache\/t1\.jpg\?v=\d+$/);
  });
});
