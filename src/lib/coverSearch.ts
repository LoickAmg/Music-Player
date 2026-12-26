export type CoverSearchStatus = "pending" | "searching" | "found" | "not_found" | "interrupted";

export interface CoverSearchItem {
  id: string;
  title: string;
  artist: string;
  album: string;
  status: CoverSearchStatus;
  detail: string | null;
}

export interface CoverProgress {
  done: number;
  total: number;
  found: number;
  complete?: boolean;
  item?: CoverSearchItem | null;
}
