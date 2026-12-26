import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

const backfill = vi.fn();
vi.mock("@/lib/api", () => ({
  api: { backfillMissingCovers: (ids: string[]) => backfill(ids) },
  onCoverBackfillProgress: async () => () => {},
}));

import { useCoversStore } from "./covers";

beforeEach(() => {
  setActivePinia(createPinia());
  backfill.mockReset();
});

describe("recherche de pochettes suivie hors des Réglages", () => {
  it("conserve le détail des morceaux et attend la fin de la mise à jour", () => {
    const covers = useCoversStore();
    const item = { id: "a", title: "Titre", artist: "Artiste", album: "Album", status: "searching" as const, detail: null };
    covers.onProgress({ done: 0, total: 1, found: 0, complete: false, item });
    covers.onProgress({ done: 1, total: 1, found: 0, complete: false, item: { ...item, status: "not_found", detail: "Aucun résultat" } });
    expect(covers.running).toBe(true);
    expect(covers.results).toEqual([{ ...item, status: "not_found", detail: "Aucun résultat" }]);
    covers.onProgress({ done: 1, total: 1, found: 0, complete: true });
    expect(covers.running).toBe(false);
  });
  it("l'avancement reçu suffit à la retrouver en cours (page quittée puis rouverte)", () => {
    const covers = useCoversStore();
    covers.onProgress({ done: 3, total: 49, found: 2 });
    expect(covers.running).toBe(true);
    expect(covers.progress).toEqual({ done: 3, total: 49, found: 2 });
    covers.onProgress({ done: 49, total: 49, found: 30 });
    expect(covers.running).toBe(false);
  });

  it("« déjà en cours » : la recherche reste suivie au lieu d'échouer", async () => {
    backfill.mockRejectedValue("Une recherche de pochettes est déjà en cours.");
    const covers = useCoversStore();
    await covers.start(["a"]);
    expect(covers.running).toBe(true);
  });

  it("fin normale : plus rien en cours", async () => {
    backfill.mockResolvedValue(1);
    const covers = useCoversStore();
    await covers.start(["a"]);
    expect(covers.running).toBe(false);
  });
});
