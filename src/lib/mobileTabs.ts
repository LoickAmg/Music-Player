/**
 * Onglets de la barre du bas (téléphone) et pages qui les rendent actifs.
 * Extrait ici pour tester qu'aucune page ne reste sans onglet actif (aria-current)
 * et qu'aucune page n'allume deux onglets à la fois.
 */

/** Les 5 onglets, dans l'ordre d'affichage. */
export const MOBILE_TABS = ["recent", "search", "songs", "playlists", "profile"] as const;
export type MobileTab = (typeof MOBILE_TABS)[number];

/** Pages couvertes par un onglet, en dehors de l'égalité stricte du nom. */
const GROUPS: Record<string, readonly string[]> = {
  // « Bibliothèque » regroupe toutes les vues de la bibliothèque (y compris un album ouvert).
  songs: ["songs", "albums", "album", "artists", "favorites", "stats", "download"],
  playlists: ["playlists", "playlist"],
  // « Profil » regroupe les pages atteintes depuis le profil ou les réglages.
  profile: [
    "profile",
    "settings",
    "appearance",
    "friends",
    "shared",
    "activity",
    "avis",
    "devices",
    "duplicates",
    "voices",
    "spotify",
  ],
  search: ["search"],
};

/** L'onglet `tab` est-il actif quand la page affichée est `route` ? */
export function isActiveTab(tab: MobileTab, route: string): boolean {
  const group = GROUPS[tab];
  return group ? group.includes(route) : route === tab;
}
