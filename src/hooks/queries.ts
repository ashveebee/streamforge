import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '@/lib/api';
import type {
  ActivityEntry,
  ArrInstanceRef,
  Area,
  MemberAccess,
  ArrInstanceView,
  JellyfinServerRef,
  MediaServerType,
  MediaServerView,
  ArrKind,
  ChannelInput,
  MissingPage,
  PlaybackStats,
  LibraryHealth,
  StorageForecast,
  StorageVolumes,
  NotificationsStatus,
  AutoImportEntry,
  CleanupEntry,
  CleanupStatus,
  AutoImportStatus,
  DownloadSnapshot,
  HealthSnapshot,
  HostSnapshot,
  InfinidiskOverview,
  JellyfinOverview,
  LatestItem,
  NowPlaying,
  PlayDay,
  ProwlarrOverview,
  RadarrOverview,
  SeerrOverview,
  ConnectionTest,
  ServiceId,
  ServiceSettingsInput,
  ServiceSettingsView,
  SonarrOverview,
} from '@/lib/types';

/*
 * Real-time strategy: every endpoint is polled at a cadence that matches how
 * fast the underlying data changes. React Query pauses polling for hidden tabs
 * and de-duplicates across widgets; the backend de-duplicates across users.
 */
const SECOND = 1000;

function poll<T>(key: string[], path: string, intervalMs: number, enabled = true) {
  return {
    queryKey: key,
    queryFn: ({ signal }: { signal: AbortSignal }) => api<T>(path, { signal }),
    refetchInterval: intervalMs,
    enabled,
  };
}

export const useServiceConfig = () =>
  useQuery({
    queryKey: ['config'],
    queryFn: () =>
      api<{
        services: Record<ServiceId, boolean>;
        enabled: Record<ServiceId, boolean>;
        /** Display names that differ from the defaults (OpenSubsonic wears your server's label). */
        names?: Partial<Record<ServiceId, string>>;
        instances: ArrInstanceRef[];
        jellyfinServers?: JellyfinServerRef[];
        /** The server people sign in with. */
        mainServer?: 'jellyfin' | 'plex' | 'emby' | 'silo';
        kometa?: boolean;
        access: Area[] | null;
        downloadClients?: boolean;
        moonfin?: { openIn: 'web' | 'app'; web?: string };
        /** Where requests go: Seerr, or Silo's own request system. */
        requests?: 'seerr' | 'silo' | 'streamforge';
        /** The Discover page has a source (TMDB key or Seerr) and this person can request. */
        discover?: boolean;
        openIssues?: number;
        /** Titles leave after a countdown (switched on in Settings). */
        leaving?: boolean;
        /** This person can ask questions in search. */
        ask?: boolean;
        /** Problem reports are on (StreamForge's own requests). */
        issues?: boolean;
      }>('/config'),
    staleTime: Infinity,
  });

/** The server people sign in with, and its name for labels ("Plex", "Jellyfin"). */
export function useMainServer() {
  const { data } = useServiceConfig();
  const type = data?.mainServer ?? 'jellyfin';
  const name = { jellyfin: 'Jellyfin', plex: 'Plex', emby: 'Emby', silo: 'Silo' }[type];
  /** `other`: the sign-in server is Plex, Emby or Silo, so Jellyfin-only features are off. */
  return { type, name, plex: type === 'plex', emby: type === 'emby', silo: type === 'silo', other: type !== 'jellyfin' };
}

export function useConfigured(id: ServiceId) {
  const { data } = useServiceConfig();
  return data?.services[id] ?? true;
}

/** Whether the signed-in user may open an area (always true for admins). */
export function useCanSee() {
  const { data } = useServiceConfig();
  return (area: Area) => !data?.access || data.access.includes(area);
}

/** False only once the server says the service has been switched off. */
export function useEnabled(id: ServiceId) {
  const { data } = useServiceConfig();
  return data?.enabled?.[id] ?? true;
}

export const useHealth = () => useQuery(poll<HealthSnapshot>(['health'], '/health', 10 * SECOND));
export const useHost = () => useQuery(poll<HostSnapshot>(['host'], '/system/host', 5 * SECOND));
export const useDownloads = () => useQuery(poll<DownloadSnapshot>(['downloads'], '/downloads', 5 * SECOND));

export const useNowPlaying = () => {
  const on = useCanSee()('now-playing');
  return useQuery(poll<NowPlaying[]>(['jellyfin', 'now-playing'], '/jellyfin/now-playing', 5 * SECOND, on));
};
/** Media servers (Jellyfin, Emby, Plex), main first. Empty when there's only the main one. */
export function useJellyfinServers(): JellyfinServerRef[] {
  const { data } = useServiceConfig();
  return data?.jellyfinServers ?? [];
}

/** `?instance=` for an extra media server; nothing for the main one. */
const jfq = (server?: string) => (server && server !== 'jellyfin' ? `?instance=${encodeURIComponent(server)}` : '');
const jfKey = (server?: string) => server && server !== 'jellyfin' ? server : 'main';

export const useJellyfin = (server?: string) =>
  useQuery(poll<JellyfinOverview>(['jellyfin', 'overview', jfKey(server)], `/jellyfin/overview${jfq(server)}`, 30 * SECOND));
export const useLatest = (server?: string) =>
  useQuery(poll<LatestItem[]>(['jellyfin', 'latest', jfKey(server)], `/jellyfin/latest${jfq(server)}`, 120 * SECOND));
export const useActivity = (server?: string) =>
  useQuery(poll<ActivityEntry[]>(['jellyfin', 'activity', jfKey(server)], `/jellyfin/activity${jfq(server)}`, 20 * SECOND));
export const usePlays = () => useQuery(poll<PlayDay[]>(['jellyfin', 'plays'], '/jellyfin/plays', 300 * SECOND));

/** Sonarr/Radarr instances, primary first. Empty until /config has loaded. */
export function useInstances(kind: ArrKind): ArrInstanceRef[] {
  const { data } = useServiceConfig();
  return data?.instances?.filter((i) => i.kind === kind) ?? [];
}

const q = (instance: string) => `?instance=${encodeURIComponent(instance)}`;

type Overview<K extends ArrKind> = K extends 'sonarr' ? SonarrOverview : RadarrOverview;

/** One instance's overview; `instance` defaults to the first (primary) one. */
function useArr<K extends ArrKind>(kind: K, instance?: string) {
  const list = useInstances(kind);
  const id = instance && list.some((i) => i.id === instance) ? instance : list[0]?.id;
  return useQuery(poll<Overview<K>>([kind, id ?? 'none', 'overview'], `/${kind}/overview${q(id ?? kind)}`, 10 * SECOND, !!id));
}
export const useSonarr = (instance?: string) => useArr('sonarr', instance);
export const useRadarr = (instance?: string) => useArr('radarr', instance);

/** Overviews of every instance of a kind (for dashboard widgets). */
export function useArrAll<K extends ArrKind>(kind: K) {
  const list = useInstances(kind);
  return useQueries({
    queries: list.map((i) => poll<Overview<K>>([kind, i.id, 'overview'], `/${kind}/overview${q(i.id)}`, 10 * SECOND)),
  });
}
export const useProwlarr = () => {
  const on = useConfigured('prowlarr');
  return useQuery(poll<ProwlarrOverview>(['prowlarr'], '/prowlarr/overview', 30 * SECOND, on));
};
export const useSeerr = () => {
  const on = useConfigured('seerr');
  return useQuery(poll<SeerrOverview>(['seerr'], '/seerr/overview', 20 * SECOND, on));
};
export const useInfinidisk = () => {
  const on = useConfigured('infinidisk');
  return useQuery(poll<InfinidiskOverview>(['infinidisk'], '/infinidisk/overview', 15 * SECOND, on));
};

export function useRecheck() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<HealthSnapshot>('/health/recheck', { method: 'POST' }),
    onSuccess: (data) => {
      qc.setQueryData(['health'], data);
      void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'health' && q.queryKey[0] !== 'config' });
    },
  });
}

export const isNotConfigured = (e: unknown) => e instanceof ApiError && e.notConfigured;

/* ------------------------------- settings ------------------------------- */

export const useServiceSettings = () =>
  useQuery({
    queryKey: ['settings', 'services'],
    queryFn: ({ signal }) => api<{ services: ServiceSettingsView[] }>('/settings/services', { signal }),
  });

export const useTestService = (id: ServiceId) =>
  useMutation({
    mutationFn: (input: ServiceSettingsInput) =>
      api<ConnectionTest>(`/settings/services/${id}/test`, { method: 'POST', body: input }),
  });

/** After a change, refresh everything that depends on which services exist. */
function useSettingsChanged() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['settings'] });
    void qc.invalidateQueries({ queryKey: ['config'] });
    // Switching Seerr on or off changes the request system.
    void qc.invalidateQueries({ queryKey: ['requests'] });
    // Give the server's immediate re-check a moment before refreshing health.
    setTimeout(() => void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'settings' }), 1500);
  };
}

/* ----------------------- first-run setup: your apps ----------------------- */

export type SetupAppId = 'sonarr' | 'radarr' | 'prowlarr' | 'seerr' | 'bazarr' | 'lidarr' | 'readarr';

/** An app found on the network (no key: those are entered, or imported server-side). */
export interface FoundApp {
  service: SetupAppId;
  name: string;
  url: string;
  via: 'docker' | 'host' | 'domain';
  configured: boolean;
}

/** An app another connected app (Seerr, Prowlarr) can fill in. */
export interface ImportableApp {
  service: SetupAppId;
  from: 'seerr' | 'prowlarr';
  url: string;
}

/** Whether the admin has finished (or skipped) setting up apps. */
export const useSetupState = (enabled: boolean) =>
  useQuery({ queryKey: ['settings', 'setup'], queryFn: ({ signal }) => api<{ appsDone: boolean }>('/settings/setup', { signal }), enabled, staleTime: 5 * 60_000 });

export function useFinishSetup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<{ appsDone: boolean; disabled: ServiceId[] }>('/settings/setup', { method: 'PUT', body: { appsDone: true } }),
    onSuccess: (d) => {
      qc.setQueryData(['settings', 'setup'], { appsDone: d.appsDone });
      // Skipped apps were switched off: refresh the sidebar, settings and health.
      void qc.invalidateQueries({ predicate: (q) => !(q.queryKey[0] === 'settings' && q.queryKey[1] === 'setup') });
    },
  });
}

/** Looks for Sonarr, Radarr, Seerr and the rest around the media server (a few seconds). */
export const useDiscoverApps = () =>
  useMutation({ mutationFn: () => api<{ found: FoundApp[]; importable: ImportableApp[] }>('/settings/apps/discover', { method: 'POST' }) });

/** Connects apps with the details Seerr or Prowlarr already have. */
export function useImportApps() {
  const changed = useSettingsChanged();
  return useMutation({
    mutationFn: (services?: SetupAppId[]) =>
      api<{ results: { service: SetupAppId; from: 'seerr' | 'prowlarr'; url: string; ok: boolean; message?: string }[] }>('/settings/apps/import', { method: 'POST', body: services ? { services } : {} }),
    onSuccess: changed,
  });
}

type SaveResult = { service: ServiceSettingsView; signedOut: boolean };

export function useSaveService(id: ServiceId) {
  const changed = useSettingsChanged();
  return useMutation({
    mutationFn: (input: ServiceSettingsInput) =>
      api<SaveResult>(`/settings/services/${id}`, { method: 'PUT', body: input }),
    onSuccess: changed,
  });
}

export function useResetService(id: ServiceId) {
  const changed = useSettingsChanged();
  return useMutation({
    mutationFn: () => api<SaveResult>(`/settings/services/${id}`, { method: 'DELETE' }),
    onSuccess: changed,
  });
}

export function useSetServiceEnabled(id: ServiceId) {
  const changed = useSettingsChanged();
  return useMutation({
    mutationFn: (enabled: boolean) =>
      api<SaveResult>(`/settings/services/${id}/enabled`, { method: 'PUT', body: { enabled } }),
    onSuccess: changed,
  });
}

/* ------------------------------ auto-import ------------------------------ */

export const useAutoImport = (kind: ArrKind) => {
  const on = useConfigured(kind);
  return useQuery(poll<AutoImportStatus>([kind, 'auto-import'], `/${kind}/auto-import`, 15 * SECOND, on));
};

export function useUpdateAutoImport(kind: ArrKind) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<AutoImportStatus['settings']>) =>
      api<AutoImportStatus>(`/${kind}/auto-import`, { method: 'PUT', body: patch }),
    onSuccess: (data) => qc.setQueryData([kind, 'auto-import'], data),
  });
}

export function useRunAutoImport(kind: ArrKind) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (opts: { dryRun?: boolean; queueId?: number; instance?: string }) =>
      api<{ results: AutoImportEntry[]; status: AutoImportStatus }>(`/${kind}/auto-import/run`, { method: 'POST', body: opts }),
    onSuccess: (data) => {
      qc.setQueryData([kind, 'auto-import'], data.status);
      void qc.invalidateQueries({ queryKey: [kind] });
    },
  });
}

/* ---------------------------- extra instances ---------------------------- */

export const useInstanceSettings = () =>
  useQuery({
    queryKey: ['settings', 'instances'],
    queryFn: ({ signal }) => api<{ instances: ArrInstanceView[] }>('/settings/instances', { signal }),
  });

export type InstanceInput = { kind?: ArrKind; name?: string; url?: string; apiKey?: string; enabled?: boolean };

export const useTestInstance = () =>
  useMutation({
    mutationFn: (input: InstanceInput & { id?: string }) =>
      api<ConnectionTest>('/settings/instances/test', { method: 'POST', body: input }),
  });

export function useSaveInstance() {
  const changed = useSettingsChanged();
  return useMutation({
    mutationFn: ({ id, ...input }: InstanceInput & { id?: string }) =>
      id
        ? api<{ instance: ArrInstanceView }>(`/settings/instances/${id}`, { method: 'PUT', body: input })
        : api<{ instance: ArrInstanceView }>('/settings/instances', { method: 'POST', body: input }),
    onSuccess: changed,
  });
}

export function useRemoveInstance() {
  const changed = useSettingsChanged();
  return useMutation({
    mutationFn: (id: string) => api<{ ok: true }>(`/settings/instances/${id}`, { method: 'DELETE' }),
    onSuccess: changed,
  });
}

/* --------------------------- extra media servers --------------------------- */

export const useMediaServerSettings = () =>
  useQuery({
    queryKey: ['settings', 'media-servers'],
    queryFn: ({ signal }) => api<{ servers: MediaServerView[]; ignored: { id: string; type: MediaServerType; name: string }[] }>('/settings/media-servers', { signal }),
  });

export type MediaServerInput = { type?: MediaServerType; name?: string; url?: string; publicUrl?: string; apiKey?: string; enabled?: boolean };

export const useTestMediaServer = () =>
  useMutation({
    mutationFn: (input: MediaServerInput & { id?: string }) =>
      api<ConnectionTest>('/settings/media-servers/test', { method: 'POST', body: input }),
  });

export function useSaveMediaServer() {
  const changed = useSettingsChanged();
  return useMutation({
    mutationFn: ({ id, ...input }: MediaServerInput & { id: string }) => api<{ server: MediaServerView }>(`/settings/media-servers/${id}`, { method: 'PUT', body: input }),
    onSuccess: changed,
  });
}


/* ------------------------------ queue actions ----------------------------- */

export type QueueActionName = 'remove' | 'remove-keep' | 'blocklist' | 'blocklist-search' | 'grab';

export function useQueueAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ kind, instance, id, action }: { kind: ArrKind; instance: string; id: number; action: QueueActionName }) =>
      api<{ ok: true }>(`/${kind}/queue/${id}/action`, { method: 'POST', body: { action, instance } }),
    onSuccess: (_d, v) => void qc.invalidateQueries({ queryKey: [v.kind] }),
  });
}

/* ---------------------------- download cleanup --------------------------- */

export const useCleanup = () => useQuery(poll<CleanupStatus>(['cleanup'], '/downloads/cleanup', 30 * SECOND));

export function useUpdateCleanup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<CleanupStatus['settings']>) => api<CleanupStatus>('/downloads/cleanup', { method: 'PUT', body: patch }),
    onSuccess: (d) => qc.setQueryData(['cleanup'], d),
  });
}

export function useRunCleanup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (dryRun: boolean) =>
      api<{ results: CleanupEntry[]; status: CleanupStatus }>('/downloads/cleanup/run', { method: 'POST', body: { dryRun } }),
    onSuccess: (d) => {
      qc.setQueryData(['cleanup'], d.status);
      void qc.invalidateQueries({ queryKey: ['downloads'] });
    },
  });
}

/* ------------------------------ notifications ----------------------------- */

export const useNotifications = () =>
  useQuery({
    queryKey: ['settings', 'notifications'],
    queryFn: ({ signal }) => api<NotificationsStatus>('/settings/notifications', { signal }),
    refetchInterval: 15 * SECOND,
  });

function useNotifyMutation<V>(fn: (v: V) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => void qc.invalidateQueries({ queryKey: ['settings', 'notifications'] }) });
}

export const useSaveChannel = () =>
  useNotifyMutation(({ id, ...input }: ChannelInput & { id?: string }) =>
    id
      ? api(`/settings/notifications/channels/${id}`, { method: 'PUT', body: input })
      : api('/settings/notifications/channels', { method: 'POST', body: input }),
  );
export const useRemoveChannel = () => useNotifyMutation((id: string) => api(`/settings/notifications/channels/${id}`, { method: 'DELETE' }));
export const useTestChannel = () =>
  useNotifyMutation((id: string) => api<{ ok: boolean; message?: string }>(`/settings/notifications/channels/${id}/test`, { method: 'POST' }));
export const useSavePublicUrl = () =>
  useNotifyMutation((url: string) => api('/settings/notifications/public-url', { method: 'PUT', body: { url } }));

/* --------------------------------- missing -------------------------------- */

export function useMissing(kind: ArrKind | 'lidarr' | 'readarr', instance: string | undefined, page: number) {
  return useQuery({
    queryKey: [kind, instance ?? 'none', 'missing', page],
    queryFn: ({ signal }) => api<MissingPage>(`/${kind}/missing?instance=${encodeURIComponent(instance ?? kind)}&page=${page}`, { signal }),
    enabled: !!instance,
    placeholderData: (prev) => prev,
    refetchInterval: 60 * SECOND,
  });
}

export function useSearch(kind: ArrKind | 'lidarr' | 'readarr') {
  return useMutation({
    mutationFn: ({ instance, ids }: { instance?: string; ids: number[] }) =>
      api<{ ok: boolean }>(`/${kind}/search`, { method: 'POST', body: { instance, ids } }),
  });
}

/* ------------------------------ seerr approvals ----------------------------- */

export function useDecideRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, decision, choices, reason }: { id: number | string; decision: 'approve' | 'decline'; choices?: { instance?: string; profileId?: number; rootFolder?: string }; reason?: string }) =>
      api<{ ok: true }>(`/seerr/requests/${id}/${decision}`, { method: 'POST', body: { ...choices, ...(reason?.trim() ? { reason: reason.trim() } : {}) } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['seerr'] }),
  });
}

/* ---------------------------- jellyfin sessions ---------------------------- */

export function useSessionControl() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, command, text, server }: { id: string; command: 'pause' | 'unpause' | 'stop' | 'message'; text?: string; server?: string }) =>
      api<{ ok: true }>(`/jellyfin/sessions/${encodeURIComponent(id)}/control`, { method: 'POST', body: { command, text, instance: server } }),
    onSuccess: () => setTimeout(() => void qc.invalidateQueries({ queryKey: ['jellyfin', 'now-playing'] }), 800),
  });
}

export const usePlaybackStats = (days: number, server = '') =>
  useQuery({
    ...poll<PlaybackStats>(['jellyfin', 'stats', String(days), server], `/jellyfin/stats?days=${days}${server ? `&server=${encodeURIComponent(server)}` : ''}`, 5 * 60 * SECOND),
    placeholderData: (p) => p,
  });

/* ---------------------------- storage forecast ---------------------------- */

export const useStorageVolumes = (enabled = true) =>
  useQuery(poll<StorageVolumes>(['storage', 'volumes'], '/storage/volumes', 60 * SECOND, enabled));
export const useStorageForecast = () => useQuery(poll<StorageForecast>(['storage', 'forecast'], '/storage/forecast', 10 * 60 * SECOND));

export function useSetDiskAlert() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (percent: number) => api<StorageForecast>('/storage/alert', { method: 'PUT', body: { percent } }),
    onSuccess: (d) => qc.setQueryData(['storage', 'forecast'], d),
  });
}

/* ------------------------------ library health ----------------------------- */

export const useLibraryHealth = () => useQuery(poll<LibraryHealth>(['library', 'health'], '/library/health', 5 * 60 * SECOND));

export function useSearchUpgrades() {
  return useMutation({
    mutationFn: ({ kind, instance }: { kind: ArrKind; instance: string }) =>
      api<{ ok: boolean }>(`/${kind}/search-upgrades`, { method: 'POST', body: { instance } }),
  });
}

/* ------------------------------ member access ------------------------------ */

export const useMemberAccess = () =>
  useQuery({ queryKey: ['settings', 'members'], queryFn: ({ signal }) => api<MemberAccess>('/settings/members', { signal }) });

export function useSaveMemberAccess() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<Pick<MemberAccess, 'signIn' | 'areas'>>) => api<MemberAccess>('/settings/members', { method: 'PUT', body: patch }),
    onSuccess: (d) => qc.setQueryData(['settings', 'members'], d),
  });
}
