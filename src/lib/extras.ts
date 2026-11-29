import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/* Issue reports, watchlists and personal notifications. */

export type MediaKind = 'movie' | 'tv';
export const ISSUE_KINDS = ['video', 'audio', 'subtitles', 'missing', 'other'] as const;
export type IssueKind = (typeof ISSUE_KINDS)[number];

export interface Issue {
  id: number;
  type: MediaKind;
  tmdbId: number;
  title: string;
  poster?: string;
  season?: number;
  episode?: number;
  kind: IssueKind;
  message: string;
  reportedBy: string;
  reportedById: string;
  status: 'open' | 'resolved';
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
  commentCount: number;
  comments?: { id: number; by: string; byAdmin: boolean; message: string; at: string }[];
}

export const issueWhere = (i: Pick<Issue, 'type' | 'season' | 'episode'>) =>
  i.type === 'tv' && i.season != null ? `S${String(i.season).padStart(2, '0')}${i.episode != null ? `E${String(i.episode).padStart(2, '0')}` : ''}` : '';

export function useIssues(status?: 'open' | 'resolved', title?: { type: MediaKind; tmdbId: number }) {
  const qs = new URLSearchParams();
  if (status) qs.set('status', status);
  if (title) {
    qs.set('type', title.type);
    qs.set('tmdbId', String(title.tmdbId));
  }
  return useQuery({
    queryKey: ['issues', status ?? 'all', title ? `${title.type}:${title.tmdbId}` : ''],
    queryFn: () => api<{ issues: Issue[]; counts: { open: number; resolved: number } }>(`/issues${qs.size ? `?${qs}` : ''}`),
    staleTime: 15_000,
  });
}

export const useIssue = (id?: number) => useQuery({ queryKey: ['issues', 'one', id], queryFn: () => api<Issue>(`/issues/${id}`), enabled: !!id });

export function useIssueActions() {
  const qc = useQueryClient();
  const done = (i?: Issue) => {
    if (i) qc.setQueryData(['issues', 'one', i.id], i);
    void qc.invalidateQueries({ queryKey: ['issues'] });
    void qc.invalidateQueries({ queryKey: ['config'] });
  };
  return {
    report: useMutation({
      mutationFn: (b: { type: MediaKind; tmdbId: number; title: string; poster?: string; season?: number; episode?: number; kind: IssueKind; message: string }) => api<Issue>('/issues', { method: 'POST', body: b }),
      onSuccess: done,
    }),
    comment: useMutation({ mutationFn: ({ id, message }: { id: number; message: string }) => api<Issue>(`/issues/${id}/comments`, { method: 'POST', body: { message } }), onSuccess: done }),
    status: useMutation({ mutationFn: ({ id, status }: { id: number; status: 'open' | 'resolved' }) => api<Issue>(`/issues/${id}/status`, { method: 'POST', body: { status } }), onSuccess: done }),
    remove: useMutation({ mutationFn: (id: number) => api(`/issues/${id}`, { method: 'DELETE' }), onSuccess: () => done() }),
  };
}

/* -------------------------------- watchlist ------------------------------- */

export interface WatchItem {
  type: MediaKind;
  tmdbId: number;
  title: string;
  year?: number;
  poster?: string;
  addedAt: string;
  source: 'streamforge' | 'plex';
}
export interface WatchlistView {
  items: WatchItem[];
  settings: { autoRequest: boolean; plex?: { enabled: boolean; lastSync?: string; lastError?: string } };
  plexAvailable: boolean;
}

export const useWatchlist = () => useQuery({ queryKey: ['watchlist'], queryFn: () => api<WatchlistView>('/watchlist') });

export function useWatchlistActions() {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['watchlist'] });
    void qc.invalidateQueries({ queryKey: ['media'] });
    void qc.invalidateQueries({ queryKey: ['me'] });
  };
  return {
    add: useMutation({
      mutationFn: (i: { type: MediaKind; tmdbId: number; title: string; year?: number; poster?: string }) => api<{ added: boolean; requested?: { ok: boolean; message?: string } }>('/watchlist', { method: 'POST', body: i }),
      onSuccess: refresh,
    }),
    remove: useMutation({ mutationFn: (i: { type: MediaKind; tmdbId: number }) => api(`/watchlist/${i.type}/${i.tmdbId}`, { method: 'DELETE' }), onSuccess: refresh }),
    settings: useMutation({ mutationFn: (b: { autoRequest?: boolean; plex?: { enabled: boolean } }) => api('/watchlist/settings', { method: 'PUT', body: b }), onSuccess: refresh }),
    sync: useMutation({ mutationFn: () => api<{ added: number }>('/watchlist/sync', { method: 'POST', body: {} }), onSuccess: refresh }),
  };
}

/* -------------------------- personal notifications ------------------------- */

export type PersonalEvent = 'ready' | 'declined' | 'issues';
export interface PersonalChannels {
  email?: string;
  ntfyTopic?: string;
  pushoverUser?: string;
  telegramChatId?: string;
  discordWebhook?: string;
  events: Record<PersonalEvent, boolean>;
}
export interface PersonalView {
  channels: PersonalChannels;
  available: { email: boolean; ntfy: boolean; pushover: boolean; telegram: boolean; discord: boolean };
}

export const usePersonalNotify = () => useQuery({ queryKey: ['me', 'notify'], queryFn: () => api<PersonalView>('/me/notify') });
export function useSavePersonalNotify() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: Partial<Omit<PersonalChannels, 'events'>> & { events?: Partial<Record<PersonalEvent, boolean>> }) => api<PersonalView>('/me/notify', { method: 'PUT', body: b }),
    onSuccess: (d) => qc.setQueryData(['me', 'notify'], d),
  });
}
export const useTestPersonalNotify = () => useMutation({ mutationFn: () => api<{ sent: number; failed: string[] }>('/me/notify/test', { method: 'POST', body: {} }) });

export interface SharedChannelsView {
  smtp?: { host: string; port: number; secure: boolean; user?: string; from: string; passSet: boolean };
  telegram: boolean;
  pushover: boolean;
  ntfyServer: string;
}
export const useSharedChannels = () => useQuery({ queryKey: ['notify', 'personal'], queryFn: () => api<SharedChannelsView>('/notify/personal') });
export function useSaveSharedChannels() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: {
      smtp?: { host: string; port: number; secure: boolean; user?: string; pass?: string; from: string } | null;
      telegramBotToken?: string | null;
      pushoverAppToken?: string | null;
      ntfyServer?: string | null;
    }) => api<SharedChannelsView>('/notify/personal', { method: 'PUT', body: b }),
    onSuccess: (d) => qc.setQueryData(['notify', 'personal'], d),
  });
}

/* ------------------------------ requests extras ----------------------------- */

export function useBlockTitle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: { type: MediaKind; tmdbId: number; title: string; blocked: boolean }) => api<{ blocklist: { type: MediaKind; tmdbId: number; title: string }[] }>('/requests/blocklist', { method: 'POST', body: b }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['requests', 'settings'] });
      void qc.invalidateQueries({ queryKey: ['media'] });
      void qc.invalidateQueries({ queryKey: ['discover'] });
    },
  });
}

export function useRequestMany() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (items: { type: MediaKind; tmdbId: number; title?: string }[]) => api<{ requested: number; results: { tmdbId: number; title?: string; ok: boolean; message?: string }[] }>('/requests/bulk', { method: 'POST', body: { items } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['discover'] });
      void qc.invalidateQueries({ queryKey: ['me'] });
      void qc.invalidateQueries({ queryKey: ['seerr'] });
    },
  });
}

export function useEditRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, seasons }: { id: number | string; seasons: number[] }) => api(`/requests/${id}`, { method: 'PUT', body: { seasons } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['me'] });
      void qc.invalidateQueries({ queryKey: ['seerr'] });
    },
  });
}

/** "other" can't be a message key (it's the plural form), so it's "somethingElse" there. */
export const issueKindKey = (k: IssueKind) => (k === 'other' ? 'somethingElse' : k);
