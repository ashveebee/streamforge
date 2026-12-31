import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useConfigured } from './queries';

/* Whisparr, Tdarr, Unmanic, Audiobookshelf, OpenSubsonic, autobrr and Spokarr: one overview each. */

export type ExtraAppId = 'whisparr' | 'tdarr' | 'unmanic' | 'audiobookshelf' | 'opensubsonic' | 'autobrr' | 'spokarr';

export interface WhisparrOverview {
  kind: 'whisparr';
  flavour: 'movies' | 'sites';
  stats: { items: number; monitored: number; downloaded: number; missing: number; sizeOnDisk: number };
  queue: { total: number; items: { title: string; status: string; progress: number; timeLeft?: string }[] };
}
export interface TdarrOverview {
  kind: 'tdarr';
  nodes: { name: string; paused: boolean; workers: number }[];
  workers: { node: string; file: string; type: string; progress?: number; status?: string; eta?: string }[];
  stats: { files: number; transcodes: number; healthChecks: number; savedBytes: number; queued: number; done: number; errors: number };
}
export interface UnmanicOverview {
  kind: 'unmanic';
  workers: { name: string; idle: boolean; paused: boolean; file?: string; progress?: number }[];
  pending: { total: number; items: { id: number; file: string; status: string }[] };
  history: { total: number; succeeded?: number; failed?: number; items: { id: number; label: string; ok: boolean; at: string }[] };
}
export interface AudiobookshelfOverview {
  kind: 'audiobookshelf';
  libraries: { id: string; name: string; type: 'book' | 'podcast'; items: number; authors?: number; hours: number; size: number }[];
  listening: { id: string; title: string; author?: string; user?: string; device?: string; progress?: number }[];
}
export interface OpenSubsonicOverview {
  kind: 'opensubsonic';
  /** The label set in Settings for the connected server, when there is one. */
  serverName?: string;
  /** Library counts; missing where the server wouldn't answer (shown as "—"). */
  stats: { artists?: number; albums?: number; songs?: number; playlists?: number; hours?: number };
  playing: { id: string; title: string; artist?: string; album?: string; user?: string; minutesAgo?: number }[];
  /**
   * The download queue of an Aurral server, read-only. Only servers that
   * call themselves Aurral and answer their private /api surface ever send
   * it; every other server (or a refusal) leaves it absent, silently.
   */
  activity?: {
    total: number;
    counts: { id: string; label: string; count: number }[];
    items: { id: string; title: string; artist?: string; album?: string; status: string; statusLabel?: string; error?: string | null; progressLabel?: string | null; causeKind?: string; causeName?: string | null }[];
  };
}
export interface AutobrrOverview {
  kind: 'autobrr';
  stats: { total: number; filtered: number; rejected: number; approved: number; pushRejected: number; errors: number };
  networks: { name: string; enabled: boolean; healthy?: boolean; channels: number }[];
  filters: { total: number; enabled: number };
  releases: { id: number; name: string; filter?: string; indexer?: string; at: string; status: 'approved' | 'rejected' | 'error' | 'filtered' }[];
}
export type SpokarrStatus = 'pending' | 'downloading' | 'processing' | 'available' | 'declined' | 'not_found' | 'failed';
export interface SpokarrRequest {
  id: string;
  title: string;
  author?: string;
  cover?: string;
  /** Usually a SpokarrStatus; a newer Spokarr may add others. */
  status: string;
  progress?: number;
  eta?: string;
  stalled: boolean;
  /** Spokarr's message code, such as `nothing_found` or `download_failed`. */
  problem?: string;
  user?: string;
  at?: string;
  updatedAt?: string;
}
export interface SpokarrOverview {
  kind: 'spokarr';
  canManage: boolean;
  counts: { total: number; pending: number; active: number; available: number; failed: number };
  pending: SpokarrRequest[];
  active: SpokarrRequest[];
  recent: SpokarrRequest[];
}
export type AppOverview = WhisparrOverview | TdarrOverview | UnmanicOverview | AudiobookshelfOverview | OpenSubsonicOverview | AutobrrOverview | SpokarrOverview;

const REFRESH: Record<ExtraAppId, number> = { whisparr: 30_000, tdarr: 5_000, unmanic: 5_000, audiobookshelf: 15_000, opensubsonic: 15_000, autobrr: 15_000, spokarr: 10_000 };

export function useAppOverview(id: ExtraAppId) {
  const on = useConfigured(id);
  return useQuery({
    queryKey: ['app', id],
    queryFn: ({ signal }) => api<AppOverview>(`/${id}/overview`, { signal }),
    refetchInterval: REFRESH[id],
    enabled: on,
  });
}

/** Approves or declines a pending Spokarr request. */
export function useSpokarrDecide() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'approve' | 'decline' }) => api<{ ok: boolean }>(`/spokarr/requests/${encodeURIComponent(id)}/${decision}`, { method: 'POST' }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['app', 'spokarr'] }),
  });
}
