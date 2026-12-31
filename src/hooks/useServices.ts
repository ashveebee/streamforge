import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useConfigured } from './queries';

/* Bazarr, Lidarr and Readarr. */

export interface BazarrOverview {
  counts: { episodes: number; movies: number; providerIssues: number; healthIssues: number };
  episodes: { total: number; items: { seriesId: number; episodeId: number; title: string; subtitle: string; missing: string[] }[] };
  movies: { total: number; items: { movieId: number; title: string; missing: string[] }[] };
  history: { kind: 'episode' | 'movie'; title: string; subtitle: string; language?: string; provider?: string; description?: string; at?: string }[];
}

export type MusicKind = 'lidarr' | 'readarr';

export interface MusicOverview {
  kind: MusicKind;
  stats: { creators: number; monitored: number; releases: number; files: number; total: number; sizeOnDisk: number };
  queue: {
    id: number;
    title: string;
    subtitle?: string;
    releaseTitle: string;
    status: string;
    client?: string;
    protocol?: string;
    quality?: string;
    size: number;
    sizeLeft: number;
    progress: number;
    timeLeft?: string;
    errorMessage?: string;
  }[];
  upcoming: { id: number; title: string; creator: string; date: string; cover?: string }[];
}

export const useBazarr = () => {
  const on = useConfigured('bazarr');
  return useQuery({ queryKey: ['bazarr'], queryFn: ({ signal }) => api<BazarrOverview>('/bazarr/overview', { signal }), refetchInterval: 30_000, enabled: on });
};

export function useBazarrSearch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { seriesId?: number; movieId?: number; all?: 'episodes' | 'movies' }) => api<{ ok: boolean }>('/bazarr/search', { method: 'POST', body }),
    onSuccess: () => setTimeout(() => void qc.invalidateQueries({ queryKey: ['bazarr'] }), 5000),
  });
}

export const useMusic = (kind: MusicKind, enabled = true) => {
  const on = useConfigured(kind) && enabled;
  return useQuery({ queryKey: [kind, 'overview'], queryFn: ({ signal }) => api<MusicOverview>(`/${kind}/overview`, { signal }), refetchInterval: 10_000, enabled: on });
};

export function useMusicQueueRemove(kind: MusicKind) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, blocklist }: { id: number; blocklist: boolean }) => api<{ ok: boolean }>(`/${kind}/queue/${id}/remove`, { method: 'POST', body: { blocklist } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [kind] }),
  });
}

/* --------------------------- Jellyfin tasks/scans --------------------------- */

export interface JellyfinTask {
  id: string;
  key?: string;
  name: string;
  category: string;
  description?: string;
  state: 'Idle' | 'Running' | 'Cancelling';
  progress?: number;
  last?: { startedAt?: string; endedAt?: string; status?: string; error?: string };
  schedule: string[];
}

export const useJellyfinTasks = (enabled: boolean) =>
  useQuery({
    queryKey: ['jellyfin', 'tasks'],
    queryFn: ({ signal }) => api<JellyfinTask[]>('/jellyfin/tasks', { signal }),
    enabled,
    refetchInterval: (q) => (q.state.data?.some((t) => t.state !== 'Idle') ? 2000 : 30_000),
  });

export function useTaskControl() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, op, name }: { id: string; op: 'start' | 'stop'; name: string }) => api(`/jellyfin/tasks/${id}/${op}`, { method: 'POST', body: { name } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['jellyfin', 'tasks'] }),
  });
}

export function useLibraryScan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: { library?: string; name?: string; full?: boolean }) => api('/jellyfin/scan', { method: 'POST', body: b }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['jellyfin', 'tasks'] });
      setTimeout(() => void qc.invalidateQueries({ queryKey: ['jellyfin', 'overview'] }), 2000);
    },
  });
}

/* ---------------------------- cleanup suggestions ---------------------------- */

export interface ReclaimItem {
  key: string;
  kind: 'movie' | 'series';
  instance: string;
  instanceName?: string;
  arrId: number;
  title: string;
  year?: number;
  size: number;
  added?: string;
  lastWatched?: string;
  poster?: string;
  ended?: boolean;
  tmdbId?: number;
}
export interface ReclaimResult {
  days: number;
  total: number;
  reclaimable: number;
  kept: number;
  items: ReclaimItem[];
  checkedAt: string;
}

export const useReclaim = (days: number) =>
  useQuery({ queryKey: ['library', 'reclaim', days], queryFn: ({ signal }) => api<ReclaimResult>(`/library/reclaim?days=${days}`, { signal }), placeholderData: (p) => p, staleTime: 60_000 });

export function useReclaimAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: { kind: 'movie' | 'series'; instance: string; id: number; action: 'delete' | 'unmonitor' | 'keep' | 'unkeep' }) => api('/library/reclaim', { method: 'POST', body: b }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['library', 'reclaim'] }),
  });
}

export interface WatchedByEveryone {
  supported: boolean;
  users: { id: string; name: string; admin: boolean; watched: number; counted: boolean }[];
  total: number;
  reclaimable: number;
  kept: number;
  items: ReclaimItem[];
  checkedAt: string;
}

export const useWatchedByEveryone = () =>
  useQuery({ queryKey: ['library', 'reclaim', 'everyone'], queryFn: ({ signal }) => api<WatchedByEveryone>('/library/watched-by-everyone', { signal }), placeholderData: (p) => p, staleTime: 60_000 });

export function useCountUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: { id: string; counted: boolean }) => api('/library/watched-by-everyone/users', { method: 'PUT', body: b }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['library', 'reclaim', 'everyone'] }),
  });
}

/* ------------------------------ playback guard ------------------------------ */

export interface GuardSettings {
  enabled: boolean;
  maxTranscodes: number;
  fourK: 'off' | 'alert' | 'message';
  maxMbps: number;
  message: string;
}
export interface GuardStatus {
  settings: GuardSettings;
  last: { at?: string; streams: number; transcodes: number; mbps: number; error?: string };
  recent: { at: string; kind: 'transcodes' | '4k' | 'bandwidth'; message: string }[];
}

export const useGuard = (enabled: boolean) =>
  useQuery({ queryKey: ['jellyfin', 'guard'], queryFn: ({ signal }) => api<GuardStatus>('/jellyfin/guard', { signal }), enabled, refetchInterval: 30_000 });

export function useSaveGuard() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: Partial<GuardSettings>) => api<GuardStatus>('/jellyfin/guard', { method: 'PUT', body: b }), onSuccess: (d) => qc.setQueryData(['jellyfin', 'guard'], d) });
}

/* --------------------------------- digest --------------------------------- */

export interface Digest {
  from: string;
  to: string;
  added: {
    movies: { id: string; title: string; year?: number; image?: string }[];
    shows: { id: string; title: string; episodes: number; image?: string }[];
    other: { id: string; title: string; kind: string }[];
    runtimeMs: number;
  };
  watched?: { plays: number; watchedMs: number; viewers: number; top: { title: string; plays: number }[] };
  storage: { used: number; total: number; soonest?: { label: string; daysLeft: number } };
}
export interface DigestSettings {
  enabled: boolean;
  day: number;
  hour: number;
  lastSent: string | null;
  canSend: boolean;
}

export const useDigest = () => useQuery({ queryKey: ['digest'], queryFn: ({ signal }) => api<Digest>('/digest', { signal }), staleTime: 5 * 60_000 });
export const useDigestSettings = (enabled: boolean) =>
  useQuery({ queryKey: ['digest', 'settings'], queryFn: ({ signal }) => api<DigestSettings>('/digest/settings', { signal }), enabled });
export function useSaveDigest() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: Partial<DigestSettings>) => api<DigestSettings>('/digest/settings', { method: 'PUT', body: b }), onSuccess: (d) => qc.setQueryData(['digest', 'settings'], d) });
}
export function useSendDigest() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: () => api<DigestSettings>('/digest/send', { method: 'POST' }), onSuccess: (d) => qc.setQueryData(['digest', 'settings'], d) });
}

/* ---------------------------------- Shoko ---------------------------------- */

export interface ShokoOverview {
  canManage: boolean;
  stats: {
    series: number;
    groups: number;
    files: number;
    size: number;
    watchedHours: number;
    missingEpisodes: number;
    missingCollecting: number;
    unrecognised: number;
    missingLinks: number;
    multipleFiles: number;
    duplicates: number;
  };
  queue?: { waiting: number; blocked: number; total: number; running: string[] };
  recent: { key: string; seriesId?: number; series: string; title: string; number?: number; type?: string; airDate?: string }[];
  missing: { total: number; items: { id: number; anidbId?: number; title: string; count: number }[] };
  unrecognised: { total: number; items: { id: number; name: string; path: string; size: number; at?: string }[] };
}
export interface ShokoSeriesHit {
  id: number;
  anidbId?: number;
  title: string;
  local: number;
  total: number;
}
export interface ShokoEpisodeOption {
  id: number;
  /** AniDB's episode type: Episode, Special, Credits, Trailer, Parody, Other… */
  type: string;
  number?: number;
  title: string;
  hasFile: boolean;
}

export const useShoko = () => {
  const on = useConfigured('shoko');
  return useQuery({ queryKey: ['shoko'], queryFn: ({ signal }) => api<ShokoOverview>('/shoko/overview', { signal }), refetchInterval: 30_000, enabled: on });
};

export const useShokoSeriesSearch = (q: string) =>
  useQuery({
    queryKey: ['shoko', 'search', q],
    queryFn: ({ signal }) => api<ShokoSeriesHit[]>(`/shoko/series/search?q=${encodeURIComponent(q)}`, { signal }),
    enabled: q.trim().length >= 2,
    staleTime: 60_000,
  });

export const useShokoEpisodes = (seriesId?: number) =>
  useQuery({
    queryKey: ['shoko', 'episodes', seriesId],
    queryFn: ({ signal }) => api<ShokoEpisodeOption[]>(`/shoko/series/${seriesId}/episodes`, { signal }),
    enabled: !!seriesId,
    staleTime: 60_000,
  });

/** Rescans or links an unrecognised file, or runs Shoko's import. */
export function useShokoAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { kind: 'rescan'; fileId: number } | { kind: 'link'; fileId: number; episodeIds: number[] } | { kind: 'import' }) =>
      a.kind === 'import'
        ? api<{ ok: boolean }>('/shoko/import', { method: 'POST' })
        : a.kind === 'rescan'
          ? api<{ ok: boolean }>(`/shoko/files/${a.fileId}/rescan`, { method: 'POST' })
          : api<{ ok: boolean }>(`/shoko/files/${a.fileId}/link`, { method: 'POST', body: { episodeIds: a.episodeIds } }),
    // Shoko links and rescans in its queue, so look again shortly after.
    onSuccess: () => setTimeout(() => void qc.invalidateQueries({ queryKey: ['shoko'], exact: true }), 5000),
  });
}

/* ---------------------------------- quasarr --------------------------------- */

export interface QuasarrDownload {
  id: string;
  title: string;
  category?: string;
  state: string;
  stage?: string;
  totalBytes?: number;
  downloadedBytes?: number;
  percent?: number;
  etaSeconds?: number;
  interactionRequired: boolean;
  interaction?: {
    type: string;
    url?: string;
    automaticSolving?: string;
    linkProtections: string[];
    mirrors: string[];
  };
  retryable: boolean;
  importReady: boolean;
  outputPath?: string;
  error?: string;
  source?: string;
  createdAt?: string;
}

export interface QuasarrSource {
  key: string;
  language?: string;
  categories: number[];
  requiresLogin: boolean;
  issue?: { operation: string; since?: string };
}

export interface QuasarrOverview {
  version?: string;
  apiVersion?: string;
  webUrl: string;
  downloaderConnected: boolean;
  health: {
    status: string;
    downloader?: { name: string; ok: boolean };
    automaticCaptchaSolving: boolean;
    sourcesOk: boolean;
    sourcesConfigured: number;
    sourcesWithIssues: string[];
    movieMetadataOk?: boolean;
    tvMetadataOk?: boolean;
  };
  summary: {
    total: number;
    captchas: number;
    downloading: number;
    queued: number;
    extracting: number;
    paused: number;
    completed: number;
    failed: number;
    healthySources: number;
    issueSources: number;
  };
  captchas: QuasarrDownload[];
  downloads: QuasarrDownload[];
  sources: QuasarrSource[];
  categories: string[];
}

export const useQuasarr = () => {
  const on = useConfigured('quasarr');
  return useQuery({ queryKey: ['quasarr'], queryFn: ({ signal }) => api<QuasarrOverview>('/quasarr/overview', { signal }), refetchInterval: 10_000, enabled: on });
};

export function useQuasarrAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { kind: 'remove'; id: string; deleteData: boolean } | { kind: 'retry'; id: string }) =>
      a.kind === 'retry'
        ? api<{ ok: boolean }>(`/quasarr/downloads/${encodeURIComponent(a.id)}/retry`, { method: 'POST' })
        : api<{ ok: boolean }>(`/quasarr/downloads/${encodeURIComponent(a.id)}?deleteData=${a.deleteData ? 'true' : 'false'}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['quasarr'], exact: true }),
  });
}
