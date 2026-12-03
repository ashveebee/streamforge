import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { currentSubscription, pushSupport } from '@/lib/push';

/* StreamForge's own requests: settings, what the signed-in person can ask for, and personal alerts. */

export type Who = 'admins' | 'trusted' | 'everyone';

export interface RequestSettings {
  mode: 'auto' | 'on' | 'off';
  autoApprove: Who;
  allow4k: Who | 'none';
  trusted: string[];
  quota: { movies: number; seasons: number; days: number };
  routing: { radarr?: string; sonarr?: string; radarr4k?: string; sonarr4k?: string };
  chooseOptions: Who;
  /** Series approval, when it differs from movies. */
  autoApproveSeries?: Who | null;
  /** When a request counts as done: files in Sonarr/Radarr, or the media server has it. */
  availableWhen: 'files' | 'library';
  rules: RouteRule[];
  people: Record<string, PersonOverrides>;
  blocklist: { type: 'movie' | 'tv'; tmdbId: number; title: string; at?: number; by?: string }[];
}

export interface RouteRule {
  id: string;
  name: string;
  type: 'movie' | 'tv' | 'any';
  genres: string[];
  keywords: string[];
  languages: string[];
  is4k?: boolean;
  target: { instance?: string; profileId?: number; rootFolder?: string; tags?: string[] };
  users?: string[];
}

export interface PersonOverrides {
  blocked?: boolean;
  autoApprove?: 'none' | 'movies' | 'tv' | 'both';
  allow4k?: boolean;
  choose?: boolean;
  quota?: { movies: number; seasons: number };
}

export interface RequestSettingsView {
  settings: RequestSettings;
  source?: 'seerr' | 'silo' | 'streamforge';
  seerr: boolean;
  /** Seerr's details are saved, so it can be picked (or imported from) while switched off. */
  seerrSaved?: boolean;
  /** Silo is the media server, so Silo's own requests can be picked. */
  silo?: boolean;
  instances: { id: string; kind: 'sonarr' | 'radarr'; name: string; primary: boolean }[];
  people: { id: string; name: string }[];
  count: number;
}

export interface Quota {
  exempt: boolean;
  days: number;
  movies: { used: number; limit: number };
  seasons: { used: number; limit: number };
}

export interface MyRequestOptions {
  source?: string;
  own: boolean;
  quota?: Quota;
  can4k?: { movie: boolean; tv: boolean };
  /** May pick the instance, quality profile and root folder. */
  canChoose?: boolean;
  pushDevices?: number;
}

export const useRequestSettings = () => useQuery({ queryKey: ['requests', 'settings'], queryFn: () => api<RequestSettingsView>('/requests/settings') });

export function useSaveRequestSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<RequestSettings>) => api<RequestSettingsView>('/requests/settings', { method: 'PUT', body: patch }),
    onSuccess: (d) => {
      qc.setQueryData(['requests', 'settings'], d);
      // Where requests go may have changed: the menu, search and title pages follow.
      void qc.invalidateQueries({ queryKey: ['config'] });
      void qc.invalidateQueries({ queryKey: ['seerr'] });
      void qc.invalidateQueries({ queryKey: ['requests', 'me'] });
      // "Always" switches Seerr off.
      void qc.invalidateQueries({ queryKey: ['settings', 'services'] });
    },
  });
}

export type RequestSystem = 'streamforge' | 'seerr' | 'silo' | 'none';

/** Picks the one request system in use; the server switches the others off. */
export function useSetRequestSystem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (system: RequestSystem) => api<RequestSettingsView>('/requests/system', { method: 'PUT', body: { system } }),
    onSuccess: (d) => {
      qc.setQueryData(['requests', 'settings'], d);
      for (const key of [['config'], ['seerr'], ['requests', 'me'], ['settings', 'services'], ['health']]) void qc.invalidateQueries({ queryKey: key });
    },
  });
}

export function useImportSeerr() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<{ added: number; skipped: number; total: number }>('/requests/import-seerr', { method: 'POST', body: {} }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['requests'] });
      void qc.invalidateQueries({ queryKey: ['seerr'] });
    },
  });
}

export const useMyRequestOptions = (enabled = true) => useQuery({ queryKey: ['requests', 'me'], queryFn: () => api<MyRequestOptions>('/requests/me'), enabled, staleTime: 30_000 });

export function useCancelRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number | string) => api(`/requests/${id}/cancel`, { method: 'POST', body: {} }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['me'] });
      void qc.invalidateQueries({ queryKey: ['seerr'] });
      void qc.invalidateQueries({ queryKey: ['requests', 'me'] });
      void qc.invalidateQueries({ queryKey: ['media'] });
    },
  });
}

/* ------------------------------ personal push ------------------------------ */

async function subscription() {
  const reg = await navigator.serviceWorker.ready;
  const existing = await reg.pushManager.getSubscription();
  if (existing) return existing;
  const { publicKey } = await api<{ publicKey: string }>('/requests/push-key');
  const pad = '='.repeat((4 - (publicKey.length % 4)) % 4);
  const raw = atob((publicKey + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });
}

/** Whether this device tells the signed-in person about their requests, and a switch for it. */
export function usePersonalPush() {
  const qc = useQueryClient();
  const supported = pushSupport();
  const status = useQuery({
    queryKey: ['requests', 'push'],
    enabled: supported.ok,
    queryFn: async () => {
      const sub = await currentSubscription();
      if (!sub) return false;
      return (await api<{ subscribed: boolean }>('/requests/push/status', { method: 'POST', body: { endpoint: sub.endpoint } })).subscribed;
    },
  });
  const toggle = useMutation({
    mutationFn: async (on: boolean) => {
      if (on) {
        if ((await Notification.requestPermission()) !== 'granted') throw new Error('denied');
        const sub = await subscription();
        const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
        await api('/requests/push/subscribe', { method: 'POST', body: { endpoint: json.endpoint, keys: json.keys } });
      } else {
        const sub = await currentSubscription();
        if (sub) await api('/requests/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } });
      }
      return on;
    },
    onSuccess: (on) => qc.setQueryData(['requests', 'push'], on),
  });
  return { supported, on: !!status.data, toggle };
}

/* --------------------------------- TMDB ---------------------------------- */

export interface TmdbView {
  keySet: boolean;
  /** No key of their own: StreamForge's built-in one is in use. */
  builtIn?: boolean;
  keyHint?: string;
  language: string;
  region?: string;
}

export const useTmdbSettings = () => useQuery({ queryKey: ['requests', 'tmdb'], queryFn: () => api<TmdbView>('/requests/tmdb') });

/** TMDB's languages (like en-US) and countries, for the Discovery dropdowns. */
export const useTmdbOptions = () =>
  useQuery({ queryKey: ['requests', 'tmdb', 'options'], queryFn: () => api<{ languages: string[]; countries: { code: string; name: string }[] }>('/requests/tmdb/options'), staleTime: 24 * 3600_000 });

export function useSaveTmdb() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: { key?: string | null; language?: string; region?: string | null }) => api<TmdbView>('/requests/tmdb', { method: 'PUT', body: patch }),
    onSuccess: (d) => {
      qc.setQueryData(['requests', 'tmdb'], d);
      void qc.invalidateQueries({ queryKey: ['config'] });
      void qc.invalidateQueries({ queryKey: ['discover'] });
      void qc.invalidateQueries({ queryKey: ['media'] });
    },
  });
}
/* --------------------- instance, quality profile, folder -------------------- */

export interface RequestChoiceOptions {
  /** Not the person's to choose: what the request will use. */
  readOnly?: boolean;
  instances: { id: string; name: string }[];
  instance: string;
  profiles: { id: number; name: string }[];
  roots: { path: string; freeSpace?: number; accessible: boolean }[];
  defaults: { profileId?: number; rootFolder?: string };
}

export const useRequestChoices = (type: 'movie' | 'tv', is4k: boolean, instance: string | undefined, enabled: boolean) =>
  useQuery({
    queryKey: ['requests', 'options', type, is4k, instance ?? 'default'],
    queryFn: () => api<RequestChoiceOptions>(`/requests/options?type=${type}&is4k=${is4k}${instance ? `&instance=${encodeURIComponent(instance)}` : ''}`),
    enabled,
    staleTime: 60_000,
  });
