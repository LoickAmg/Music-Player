import type { Track } from "@/lib/types";

/**
 * Genres présents dans une liste, par fréquence décroissante, limités à `limit`.
 * Les morceaux sans genre sont écartés : il n'y a rien à filtrer pour eux.
 */
export function topGenres(tracks: readonly Pick<Track, "genre">[], limit = 6): string[] {
  const counts = new Map<string, number>();
  for (const t of tracks) {
    const g = t.genre?.trim();
    if (!g) continue;
    counts.set(g, (counts.get(g) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([g]) => g);
}

/** Filtre par genre exact (blancs autour ignorés) ; `null` laisse la liste intacte. */
export function filterByGenre<T extends { genre: string | null }>(tracks: readonly T[], genre: string | null): T[] {
  if (!genre) return [...tracks];
  const wanted = genre.trim();
  return tracks.filter((t) => (t.genre?.trim() ?? "") === wanted);
}
