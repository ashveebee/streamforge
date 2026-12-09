import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useConfigured } from './queries';

/* Whisparr, Tdarr, Unmanic, Audiobookshelf, BookOrbit and autobrr: one overview each. */

export type ExtraAppId = 'whisparr' | 'tdarr' | 'unmanic' | 'audiobookshelf' | 'bookorbit' | 'autobrr';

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
export interface BookOrbitOverview {
  kind: 'bookorbit';
  stats: { books: number; authors: number; series: number; storageBytes: number };
  libraries: { id: string; name: string; books: number; sizeBytes: number; formats: string[]; moreFormats: number; lastScan?: { status?: string; at?: string; missing?: number } }[];
  reading: { id: string; title: string; author?: string; series?: string; progress?: number; status?: string }[];
}
export interface AutobrrOverview {
  kind: 'autobrr';
  stats: { total: number; filtered: number; rejected: number; approved: number; pushRejected: number; errors: number };
  networks: { name: string; enabled: boolean; healthy?: boolean; channels: number }[];
  filters: { total: number; enabled: number };
  releases: { id: number; name: string; filter?: string; indexer?: string; at: string; status: 'approved' | 'rejected' | 'error' | 'filtered' }[];
}
export type AppOverview = WhisparrOverview | TdarrOverview | UnmanicOverview | AudiobookshelfOverview | BookOrbitOverview | AutobrrOverview;

const REFRESH: Record<ExtraAppId, number> = { whisparr: 30_000, tdarr: 5_000, unmanic: 5_000, audiobookshelf: 15_000, bookorbit: 30_000, autobrr: 15_000 };

export function useAppOverview(id: ExtraAppId) {
  const on = useConfigured(id);
  return useQuery({
    queryKey: ['app', id],
    queryFn: ({ signal }) => api<AppOverview>(`/${id}/overview`, { signal }),
    refetchInterval: REFRESH[id],
    enabled: on,
  });
}
