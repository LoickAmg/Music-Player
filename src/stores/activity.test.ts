import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

const notices: unknown[] = [];
vi.mock("@/lib/androidMedia", () => ({
  backgroundTask: (source: string, task: unknown) => notices.push([source, task]),
  transferNotice: () => {},
  transferNoticeDone: () => {},
}));
vi.mock("@/lib/api", () => ({ api: {}, onCoverBackfillProgress: async () => () => {}, onFetchEvents: async () => () => {} }));

import { nextTick } from "vue";
import { useActivityStore } from "./activity";
import { useCoversStore } from "./covers";
import { useShareStore } from "./share";

beforeEach(() => {
  setActivePinia(createPinia());
  notices.length = 0;
});

describe("activité : toutes les tâches au même endroit", () => {
  it("résume un envoi par parties et la recherche de pochettes, une seule notification", async () => {
    const activity = useActivityStore();
    const share = useShareStore();
    const t = share.track({ id: "x", direction: "envoi", label: "Exutoire", peer: null, code: "1-a-b" });
    t.progress = { id: "x", stage: "envoi", done: 50, total: 100, message: "Partie 2 sur 5", part: 2, parts: 5 };
    useCoversStore().onProgress({ done: 1, total: 4, found: 1 });
    await nextTick();
    expect(activity.count).toBe(2);
    expect(activity.tasks[0].text).toContain("partie 2 sur 5");
    expect(notices[notices.length - 1]).toEqual(["activite", expect.objectContaining({ title: "Envoi en cours", percent: 50 })]);
    expect((notices[notices.length - 1] as [string, { text: string }])[1].text).toContain("+ 1 autre");
  });

  it("plus rien en cours : la notification est retirée", async () => {
    const activity = useActivityStore();
    useCoversStore().onProgress({ done: 1, total: 4, found: 0 });
    await nextTick();
    useCoversStore().onProgress({ done: 4, total: 4, found: 0 });
    await nextTick();
    expect(activity.count).toBe(0);
    expect(notices[notices.length - 1]).toEqual(["activite", null]);
  });
});
