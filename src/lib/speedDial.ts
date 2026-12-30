import type { Album, Playlist, Track } from "@/lib/types";

/** Une case de la grille d'accès rapides. */
export interface SpeedItem {
  id: string;
  type: "album" | "playlist";
  title: string;
  subtitle?: string;
  /** File à lancer : les morceaux de la playlist ou de l'album, dans l'ordre. */
  trackIds: string[];
  /** Pochette réelle de l'album, faute de quoi la vue montre le repli. */
  coverTrack: Track | null;
}

/**
 * Grille d'accès rapides : les playlists de l'utilisateur d'abord, puis les albums les
 * plus récents, pour remplir la grille sans dépasser `limit` cases.
 */
export function buildSpeedItems(playlists: readonly Playlist[], albums: readonly Album[], limit = 9): SpeedItem[] {
  const items: SpeedItem[] = playlists.slice(0, limit).map((p) => ({
    id: p.id,
    type: "playlist" as const,
    title: p.name,
    trackIds: [...p.track_ids],
    coverTrack: null,
  }));

  const room = Math.max(0, limit - items.length);
  const recent = [...albums].sort((a, b) => b.addedSecs - a.addedSecs).slice(0, room);
  for (const a of recent) {
    items.push({
      id: a.key,
      type: "album" as const,
      title: a.title,
      subtitle: a.artist,
      // L'identifiant d'album ne se compare pas aux morceaux : on garde la file prête.
      trackIds: a.tracks.map((t) => t.id),
      coverTrack: a.coverTrack,
    });
  }

  return items.slice(0, limit);
}
