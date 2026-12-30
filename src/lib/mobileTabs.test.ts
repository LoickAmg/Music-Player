import { describe, expect, it } from "vitest";
import { isActiveTab, MOBILE_TABS } from "./mobileTabs";

// Toutes les pages de l'application (src/stores/ui.ts) : chacune doit allumer
// exactement un onglet de la barre du bas.
const ALL_ROUTES = [
  "recent",
  "albums",
  "artists",
  "songs",
  "favorites",
  "voices",
  "duplicates",
  "friends",
  "spotify",
  "download",
  "avis",
  "album",
  "playlist",
  "search",
  "playlists",
  "settings",
  "appearance",
  "profile",
  "devices",
  "shared",
  "stats",
  "activity",
];

describe("onglets de la barre du bas", () => {
  it("allume exactement un onglet pour chaque page", () => {
    for (const route of ALL_ROUTES) {
      const actifs = MOBILE_TABS.filter((t) => isActiveTab(t, route));
      expect(actifs, `page ${route}`).toHaveLength(1);
    }
  });

  it("« Bibliothèque » couvre bien toutes les vues de la bibliothèque", () => {
    for (const route of ["songs", "albums", "album", "artists", "favorites", "stats", "download"]) {
      expect(isActiveTab("songs", route), route).toBe(true);
    }
    expect(isActiveTab("songs", "recent")).toBe(false);
  });

  it("« Profil » regroupe les pages de profil, réglages et proches", () => {
    for (const route of ["profile", "settings", "friends", "devices", "activity"]) {
      expect(isActiveTab("profile", route), route).toBe(true);
    }
    expect(isActiveTab("profile", "songs")).toBe(false);
  });
});
