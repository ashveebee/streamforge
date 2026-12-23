import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/* Wrapped, movie night, leaving soon, title journeys, Ask, what-if storage, pre-fetch, metrics and the wall display. */

export interface Poster {
  itemId: string;
  server?: string;
}

/* --------------------------------- wrapped -------------------------------- */

export type Personality = 'nightOwl' | 'earlyBird' | 'weekender' | 'marathoner' | 'devotee' | 'filmBuff' | 'explorer' | 'regular';
export interface TopTitle {
  title: string;
  ms: number;
  plays: number;
  link?: string;
  poster?: Poster;
}
export interface Wrapped {
  year: number;
  years: number[];
  scope: 'person' | 'server';
  me: boolean;
  name?: string;
  others?: string[];
  soFar: boolean;
  previousMs?: number;
  plays: number;
  watchedMs: number;
  episodes: number;
  movies: number;
  titles: number;
  topShows: TopTitle[];
  topMovies: TopTitle[];
  devices: { name: string; ms: number; share: number }[];
  binge?: { title: string; user: string; ms: number; episodes: number; at: number; poster?: Poster };
  byMonth: number[];
  byHour: number[];
  activeDays: number;
  streak: number;
  busiestDay?: { date: string; ms: number };
  directShare?: number;
  personality: Personality;
  people?: { name: string; ms: number; plays: number }[];
}
export const useWrapped = (o: { year?: number; server?: boolean; user?: string }) => {
  const q = new URLSearchParams();
  if (o.year) q.set('year', String(o.year));
  if (o.server) q.set('scope', 'server');
  if (o.user) q.set('user', o.user);
  return useQuery({ queryKey: ['wrapped', q.toString()], queryFn: ({ signal }) => api<Wrapped>(`/wrapped?${q}`, { signal }), staleTime: 5 * 60_000 });
};

/* ------------------------------- movie night ------------------------------ */

export interface NightCard {
  id: string;
  title: string;
  year?: number;
  overview?: string;
  minutes?: number;
  rating?: number;
  certificate?: string;
  genres: string[];
  poster?: Poster;
  link?: string;
  plays?: 'direct' | 'remux' | 'audio' | 'video';
}
export interface NightOptions {
  me: { id: string; name: string };
  people: { id: string; name: string }[];
  devices: { key: string; device: string; client?: string }[];
  nights: { code: string; host?: string; people: string[]; matched: boolean }[];
}
export type NightState =
  | { code: string; joined: false; host?: string; people: number; ended: boolean }
  | {
      code: string;
      joined: true;
      isHost: boolean;
      ended: boolean;
      total: number;
      cards: NightCard[];
      people: { id: string; name: string; here: boolean; voted: number; isMe: boolean; isHost: boolean }[];
      match?: NightCard;
      closest?: (NightCard & { yes: number })[];
    };
export const useNightOptions = () => useQuery({ queryKey: ['movie-night'], queryFn: ({ signal }) => api<NightOptions>('/movie-night', { signal }) });
export const useNight = (code: string) =>
  useQuery({
    queryKey: ['movie-night', code],
    queryFn: ({ signal }) => api<NightState>(`/movie-night/${code}`, { signal }),
    refetchInterval: (q) => (q.state.status === 'error' || q.state.data?.ended ? false : 2000),
    retry: 1,
  });
export function useNightAction(code: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ action, body }: { action: 'join' | 'vote' | 'leave' | 'continue' | 'end'; body?: unknown }) => api<NightState | { ended: true } | { left: true }>(`/movie-night/${code}/${action}`, { method: 'POST', body: body ?? {} }),
    // A poll that started before this must not put the old state back.
    onMutate: () => qc.cancelQueries({ queryKey: ['movie-night', code] }),
    onSuccess: (d) => {
      if ('code' in d) qc.setQueryData(['movie-night', code], d);
      else void qc.invalidateQueries({ queryKey: ['movie-night'] });
    },
  });
}

/* ------------------------------- leaving soon ----------------------------- */

export interface LeavingItem {
  id: number;
  kind: 'movie' | 'series';
  title: string;
  year?: number;
  tmdbId?: number;
  poster?: string;
  size: number;
  leavesAt: string;
}
export const useLeaving = (enabled = true) => useQuery({ queryKey: ['leaving'], queryFn: ({ signal }) => api<{ enabled: boolean; items: LeavingItem[] }>('/leaving', { signal }), enabled, refetchInterval: 5 * 60_000 });
export function useKeepLeaving() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: number) => api(`/leaving/${id}/keep`, { method: 'POST', body: {} }), onSettled: () => qc.invalidateQueries({ queryKey: ['leaving'] }) });
}
export interface LeavingSettings {
  enabled: boolean;
  unwatchedDays: number;
  graceDays: number;
  shelf: number;
  kinds: 'movies' | 'series' | 'both';
  minSizeGb: number;
  whenFull: number | null;
}
export interface LeavingStatus {
  settings: LeavingSettings;
  blocker?: 'no_server' | 'emby' | 'api_key';
  running: boolean;
  lastRun?: string;
  lastError?: string;
  history: { id: number; title: string; year?: number; size: number; status: 'kept' | 'removed' | 'rescued'; at: string; by?: string; note?: 'space' | 'gone' | 'watched' | 'wanted' | 'changed' | 'off' }[];
}
export interface LeavingPreview {
  total: number;
  size: number;
  waiting: boolean;
  items: { key: string; title: string; year?: number; size: number; poster?: string }[];
}

/* --------------------------------- journey -------------------------------- */

export type StepId = 'requested' | 'approved' | 'added' | 'searched' | 'grabbed' | 'downloading' | 'imported' | 'ready';
export type StuckCode = 'waiting_approval' | 'declined' | 'add_failed' | 'gone' | 'unmonitored' | 'not_released' | 'import_blocked' | 'stalled' | 'paused' | 'download_failed' | 'no_release' | 'waiting_library';
export interface Journey {
  id: string;
  requestedBy?: string;
  is4k: boolean;
  seasons: number[];
  instance?: string;
  steps: { id: StepId; state: 'done' | 'current' | 'waiting' | 'problem'; at?: string; detail?: string; percent?: number; eta?: string }[];
  stuck?: { code: StuckCode; detail?: string; at?: string };
  done: boolean;
}
export const useJourneys = (type: 'movie' | 'tv', id?: number) =>
  useQuery({
    queryKey: ['journey', type, id],
    queryFn: ({ signal }) => api<{ journeys: Journey[]; canCheck: boolean }>(`/requests/journey/${type}/${id}`, { signal }),
    enabled: !!id,
    // Only while something is still on its way.
    refetchInterval: (q) => (q.state.data?.journeys.some((j) => !j.done) ? 15_000 : false),
  });
export type RejectionKind = 'quality' | 'size' | 'seeders' | 'language' | 'score' | 'blocklist' | 'have' | 'delay' | 'mismatch' | 'other';
export interface ReleaseCheck {
  app: string;
  season?: number;
  total: number;
  accepted: number;
  reasons: { kind: RejectionKind; count: number; example: string }[];
}

/* ----------------------------------- ask ---------------------------------- */

export type AskTool = 'now_playing' | 'watch_history' | 'stream_problems' | 'find_unseen_movies' | 'search_library' | 'requests' | 'downloads' | 'coming_up' | 'service_health' | 'storage';
export interface AskStatus {
  provider: 'off' | 'claude' | 'local';
  members: boolean;
  ready: boolean;
  models: string[];
  claudeModel: string;
  claudeKeyHint?: string;
  localUrl: string;
  localModel: string;
  localKeyHint?: string;
}

/* ---------------------------------- what-if -------------------------------- */

export interface WhatIfItem {
  key: string;
  title: string;
  year?: number;
  size: number;
  after: number;
  volume?: string;
}
export interface WhatIf {
  failed: string[];
  files: number;
  scenarios: { id: 'to1080' | 'remux' | 'hevc'; count: number; freed: number; byVolume: Record<string, number>; items: WhatIfItem[] }[];
  volumes: { key: string; label: string; used: number; total: number; growthPerDay?: number; daysLeft?: number }[];
}
export const useWhatIf = (enabled: boolean) => useQuery({ queryKey: ['what-if'], queryFn: ({ signal }) => api<WhatIf>('/storage/what-if', { signal }), enabled, staleTime: 30 * 60_000, retry: false });

/* --------------------------------- ambient -------------------------------- */

export interface Ambient {
  arriving: { title: string; start: string; allDay: boolean; kind: 'episode' | 'movie'; here: boolean }[];
  downloads: { title: string; subtitle?: string; poster?: string; progress: number; eta?: string }[];
  storage: { label: string; usage: number; daysLeft?: number }[];
}
export const useAmbient = () => useQuery({ queryKey: ['ambient'], queryFn: ({ signal }) => api<Ambient>('/ambient', { signal }), refetchInterval: 20_000, refetchIntervalInBackground: true });

/* -------------------------------- settings -------------------------------- */

/** A settings section that reads and saves at the same address. */
export function useSettingsOf<T, P = Partial<T>>(key: string, path: string) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['settings', key], queryFn: ({ signal }) => api<T>(path, { signal }) });
  const save = useMutation({
    mutationFn: (body: P) => api<T>(path, { method: 'PUT', body }),
    onSuccess: (d) => {
      qc.setQueryData(['settings', key], d);
      // Switching a feature on or off changes what the menu and search offer.
      void qc.invalidateQueries({ queryKey: ['config'] });
    },
  });
  return { q, save };
}
