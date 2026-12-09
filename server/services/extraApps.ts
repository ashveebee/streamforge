import { cache } from '../lib/cache.js';
import { createClient, UpstreamError, type ServiceClient } from '../lib/http.js';
import { derived, type ServiceSettings } from '../settings.js';
import { arrProbe } from './arr.js';
import type { HealthIssue, HealthProbe } from './types.js';

/*
 * Five more apps, each with a health check and an overview page:
 *
 *  - Whisparr: an *arr (v2 is built on Radarr, v3 on Sonarr); both are read.
 *  - Tdarr: transcoding nodes, workers, its queue and space saved.
 *  - Unmanic: workers, pending tasks and recently finished ones.
 *  - Audiobookshelf: libraries and who's listening now.
 *  - BookOrbit: ebook and audiobook libraries, totals and what's being read.
 *  - autobrr: IRC announce channels, filters and recent releases.
 *
 * Tdarr and Unmanic work without a key unless their authentication is on.
 */

export type ExtraAppId = 'whisparr' | 'tdarr' | 'unmanic' | 'audiobookshelf' | 'bookorbit' | 'autobrr';
export const EXTRA_APPS: ExtraAppId[] = ['whisparr', 'tdarr', 'unmanic', 'audiobookshelf', 'bookorbit', 'autobrr'];

const headersFor = (id: ExtraAppId, apiKey?: string): Record<string, string> => {
  if (!apiKey) return {};
  switch (id) {
    case 'whisparr':
      return { 'X-Api-Key': apiKey };
    case 'tdarr':
      return { 'x-api-key': apiKey };
    case 'unmanic':
      return { Authorization: `Bearer ${apiKey}` };
    case 'audiobookshelf':
      return { Authorization: `Bearer ${apiKey}` };
    case 'bookorbit':
      // BookOrbit accepts its `bok_` API keys and session JWTs through the same header.
      return { Authorization: `Bearer ${apiKey}` };
    case 'autobrr':
      return { 'X-API-Token': apiKey };
  }
};

export const extraClient = (id: ExtraAppId, s: Pick<ServiceSettings, 'url' | 'apiKey'>) => createClient(id, s.url ?? '', headersFor(id, s.apiKey));

const clients = Object.fromEntries(EXTRA_APPS.map((id) => [id, derived(id, (s) => extraClient(id, s))])) as Record<ExtraAppId, () => ServiceClient | undefined>;
export const extraApp = (id: ExtraAppId) => clients[id]();

function need(id: ExtraAppId) {
  const c = extraApp(id);
  if (!c) throw new UpstreamError('Not configured', 404, id);
  return c;
}

/* --------------------------------- Whisparr -------------------------------- */

interface WhisparrMovie {
  monitored: boolean;
  hasFile: boolean;
  isAvailable?: boolean;
  sizeOnDisk?: number;
}
interface WhisparrSeries {
  monitored: boolean;
  statistics?: { episodeFileCount: number; episodeCount: number; sizeOnDisk: number };
}

async function whisparrOverview() {
  const c = need('whisparr');
  // Whisparr v2 (Radarr-based) has movies; v3 (Sonarr-based) has sites with episodes (scenes).
  const movies = await cache.get('whisparr:movies', 60_000, () => c.get<WhisparrMovie[]>('/api/v3/movie')).catch((e: unknown) => (e instanceof UpstreamError && e.status === 404 ? undefined : Promise.reject(e)));
  const queue = await cache.get('whisparr:queue', 30_000, () => c.get<{ totalRecords: number; records: { title: string; status: string; size: number; sizeleft: number; timeleft?: string }[] }>('/api/v3/queue', { pageSize: 20 })).catch(() => ({ totalRecords: 0, records: [] }));
  const q = queue.records.map((r) => ({ title: r.title, status: r.status, progress: r.size > 0 ? 1 - r.sizeleft / r.size : 0, timeLeft: r.timeleft }));
  if (movies) {
    return {
      kind: 'whisparr' as const,
      flavour: 'movies' as const,
      stats: {
        items: movies.length,
        monitored: movies.filter((m) => m.monitored).length,
        downloaded: movies.filter((m) => m.hasFile).length,
        missing: movies.filter((m) => m.monitored && !m.hasFile && m.isAvailable !== false).length,
        sizeOnDisk: movies.reduce((n, m) => n + (m.sizeOnDisk ?? 0), 0),
      },
      queue: { total: queue.totalRecords, items: q },
    };
  }
  const sites = await cache.get('whisparr:series', 60_000, () => c.get<WhisparrSeries[]>('/api/v3/series'));
  return {
    kind: 'whisparr' as const,
    flavour: 'sites' as const,
    stats: {
      items: sites.length,
      monitored: sites.filter((s) => s.monitored).length,
      downloaded: sites.reduce((n, s) => n + (s.statistics?.episodeFileCount ?? 0), 0),
      missing: sites.reduce((n, s) => n + Math.max(0, (s.statistics?.episodeCount ?? 0) - (s.statistics?.episodeFileCount ?? 0)), 0),
      sizeOnDisk: sites.reduce((n, s) => n + (s.statistics?.sizeOnDisk ?? 0), 0),
    },
    queue: { total: queue.totalRecords, items: q },
  };
}

/* ---------------------------------- Tdarr ---------------------------------- */

interface TdarrStatus {
  status?: string;
  version?: string;
  uptime?: number;
}
interface TdarrWorker {
  file?: string;
  percentage?: number;
  workerType?: string;
  status?: string;
  ETA?: string;
}
interface TdarrNode {
  _id?: string;
  nodeName?: string;
  nodePaused?: boolean;
  workers?: Record<string, TdarrWorker>;
  workerLimits?: Record<string, number>;
}
interface TdarrStats {
  totalFileCount?: number;
  totalTranscodeCount?: number;
  totalHealthCheckCount?: number;
  sizeDiff?: number;
  table1Count?: number;
  table2Count?: number;
  table3Count?: number;
  table4Count?: number;
  table5Count?: number;
  table6Count?: number;
}

async function tdarrProbe(c: ServiceClient): Promise<HealthProbe> {
  const s = await c.get<TdarrStatus>('/api/v2/status');
  const issues: HealthIssue[] = s.status && s.status !== 'good' ? [{ level: 'warning', message: `Tdarr reports “${s.status}”` }] : [];
  const nodes = await c.get<Record<string, TdarrNode>>('/api/v2/get-nodes').catch(() => ({}));
  const list = Object.values(nodes);
  if (!list.length) issues.push({ level: 'warning', message: 'No Tdarr node is connected' });
  return { version: s.version, issues, meta: { nodes: list.length } };
}

export function summariseTdarr(nodes: Record<string, TdarrNode>, stats: TdarrStats) {
  const workers = Object.values(nodes).flatMap((n) =>
    Object.values(n.workers ?? {}).map((w) => ({
      node: n.nodeName ?? n._id ?? 'Node',
      file: w.file?.split(/[\\/]/).pop() ?? '',
      type: w.workerType ?? '',
      progress: typeof w.percentage === 'number' ? Math.max(0, Math.min(1, w.percentage / 100)) : undefined,
      status: w.status,
      eta: w.ETA,
    })),
  );
  return {
    kind: 'tdarr' as const,
    nodes: Object.values(nodes).map((n) => ({ name: n.nodeName ?? n._id ?? 'Node', paused: !!n.nodePaused, workers: Object.keys(n.workers ?? {}).length })),
    workers,
    stats: {
      files: stats.totalFileCount ?? 0,
      transcodes: stats.totalTranscodeCount ?? 0,
      healthChecks: stats.totalHealthCheckCount ?? 0,
      // sizeDiff is in GB.
      savedBytes: Math.round((stats.sizeDiff ?? 0) * 1024 ** 3),
      queued: (stats.table1Count ?? 0) + (stats.table4Count ?? 0),
      done: (stats.table2Count ?? 0) + (stats.table5Count ?? 0),
      errors: (stats.table3Count ?? 0) + (stats.table6Count ?? 0),
    },
  };
}

async function tdarrOverview() {
  const c = need('tdarr');
  const [nodes, stats] = await Promise.all([
    cache.get('tdarr:nodes', 10_000, () => c.get<Record<string, TdarrNode>>('/api/v2/get-nodes')),
    cache.get('tdarr:stats', 60_000, () => c.post<TdarrStats>('/api/v2/cruddb', { data: { collection: 'StatisticsJSONDB', mode: 'getById', docID: 'statistics' } })).catch(() => ({}) as TdarrStats),
  ]);
  return summariseTdarr(nodes, stats ?? {});
}

/** Queues files on Tdarr for its flow/plugins to process (`scanFolderFiles` with a fixed list). */
export async function tdarrQueueFiles(paths: string[]) {
  const c = need('tdarr');
  const libs = await c.post<{ _id: string; folder: string }[]>('/api/v2/cruddb', { data: { collection: 'LibrarySettingsJSONDB', mode: 'getAll' } });
  const byLib = new Map<string, string[]>();
  const unmatched: string[] = [];
  for (const p of paths) {
    const lib = (libs ?? []).filter((l) => l.folder && p.startsWith(l.folder)).sort((a, b) => b.folder.length - a.folder.length)[0];
    if (lib) byLib.set(lib._id, [...(byLib.get(lib._id) ?? []), p]);
    else unmatched.push(p);
  }
  for (const [dbID, arrayOrPath] of byLib)
    await c.post('/api/v2/scan-files', { data: { scanConfig: { dbID, arrayOrPath, mode: 'scanFolderWatcher' } } }).catch((e: unknown) => {
      // Tdarr answers a plain "OK", not JSON.
      if (e instanceof UpstreamError && e.status !== undefined && e.status < 300) return;
      throw e;
    });
  return { queued: paths.length - unmatched.length, unmatched };
}

/* --------------------------------- Unmanic --------------------------------- */

interface UnmanicWorker {
  id: string;
  name: string;
  idle: boolean;
  paused: boolean;
  current_file?: string;
  current_task?: number | null;
  subprocess?: { percent?: string | number };
}

async function unmanicProbe(c: ServiceClient): Promise<HealthProbe> {
  const v = await c.get<{ version?: string }>('/unmanic/api/v2/version/read');
  return { version: v.version, issues: [] };
}

async function unmanicOverview() {
  const c = need('unmanic');
  const [workers, pending, history] = await Promise.all([
    cache.get('unmanic:workers', 5_000, () => c.get<{ workers_status: UnmanicWorker[] }>('/unmanic/api/v2/workers/status')),
    cache.get('unmanic:pending', 15_000, () => c.post<{ recordsTotal: number; results: { id: number; abspath: string; status: string }[] }>('/unmanic/api/v2/pending/tasks', { start: 0, length: 10 })),
    cache.get('unmanic:history', 30_000, () => c.post<{ recordsTotal: number; successCount?: number; failedCount?: number; results: { id: number; task_label: string; task_success: boolean; finish_time: number }[] }>('/unmanic/api/v2/history/tasks', { start: 0, length: 10 })),
  ]);
  return {
    kind: 'unmanic' as const,
    workers: workers.workers_status.map((w) => ({
      name: w.name,
      idle: w.idle,
      paused: w.paused,
      file: w.current_file?.split(/[\\/]/).pop(),
      progress: w.subprocess?.percent !== undefined && w.subprocess.percent !== '' ? Math.max(0, Math.min(1, Number(w.subprocess.percent) / 100)) : undefined,
    })),
    pending: { total: pending.recordsTotal, items: pending.results.map((r) => ({ id: r.id, file: r.abspath.split(/[\\/]/).pop() ?? r.abspath, status: r.status })) },
    history: { total: history.recordsTotal, succeeded: history.successCount, failed: history.failedCount, items: history.results.map((r) => ({ id: r.id, label: r.task_label, ok: r.task_success, at: new Date(r.finish_time * 1000).toISOString() })) },
  };
}

/* ------------------------------ Audiobookshelf ----------------------------- */

interface AbsSession {
  id: string;
  displayTitle?: string;
  displayAuthor?: string;
  currentTime?: number;
  duration?: number;
  user?: { username?: string };
  userId?: string;
  deviceInfo?: { clientName?: string; deviceName?: string; model?: string };
}

async function absProbe(c: ServiceClient): Promise<HealthProbe> {
  const s = await c.get<{ isInit?: boolean; serverVersion?: string }>('/status');
  // /status needs no key; a library call proves the key works.
  await c.get('/api/libraries');
  return { version: s.serverVersion, issues: s.isInit === false ? [{ level: 'warning', message: 'Audiobookshelf hasn’t been set up yet' }] : [] };
}

async function absOverview() {
  const c = need('audiobookshelf');
  const libs = await cache.get('audiobookshelf:libs', 5 * 60_000, () => c.get<{ libraries: { id: string; name: string; mediaType: 'book' | 'podcast' }[] }>('/api/libraries'));
  const stats = await Promise.all(
    libs.libraries.map((l) =>
      cache
        .get(`audiobookshelf:stats:${l.id}`, 5 * 60_000, () => c.get<{ totalItems?: number; totalAuthors?: number; totalDuration?: number; totalSize?: number }>(`/api/libraries/${l.id}/stats`))
        .then((s) => ({ id: l.id, name: l.name, type: l.mediaType, items: s.totalItems ?? 0, authors: s.totalAuthors, hours: Math.round((s.totalDuration ?? 0) / 3600), size: s.totalSize ?? 0 }))
        .catch(() => ({ id: l.id, name: l.name, type: l.mediaType, items: 0, authors: undefined, hours: 0, size: 0 })),
    ),
  );
  // Who's listening needs an admin key; without one the list is just empty.
  const online = await cache.get('audiobookshelf:online', 10_000, () => c.get<{ usersOnline?: unknown[]; openSessions?: AbsSession[] }>('/api/users/online')).catch(() => ({ openSessions: [] as AbsSession[] }));
  return {
    kind: 'audiobookshelf' as const,
    libraries: stats,
    listening: (online.openSessions ?? []).map((s) => ({
      id: s.id,
      title: s.displayTitle ?? '',
      author: s.displayAuthor,
      user: s.user?.username,
      device: s.deviceInfo?.clientName ?? s.deviceInfo?.deviceName ?? s.deviceInfo?.model,
      progress: s.duration ? Math.max(0, Math.min(1, (s.currentTime ?? 0) / s.duration)) : undefined,
    })),
  };
}

/* -------------------------------- BookOrbit ------------------------------- */

interface BookOrbitHealth {
  status?: string;
  info?: { database?: { status?: string } };
}
interface BookOrbitAppInfo {
  version?: string;
  updateAvailable?: boolean;
  latestVersion?: string;
}
interface BookOrbitLibrary {
  id: number;
  name: string;
}
interface BookOrbitLibraryStats {
  libraryId: number;
  totalBooks?: number;
  totalSizeBytes?: number;
  formatCounts?: Record<string, number>;
  lastScan?: { status?: string; completedAt?: string; missingCount?: number };
}
interface BookOrbitTotals {
  totalBooks?: number;
  totalAuthors?: number;
  totalSeries?: number;
  totalStorageBytes?: number;
}
interface BookOrbitReadingBook {
  id: number;
  title: string;
  authors?: string[];
  seriesName?: string | null;
  readingProgress?: number;
  readStatus?: { status?: string };
}

async function bookorbitProbe(c: ServiceClient): Promise<HealthProbe> {
  // /health needs no key; app-info proves the key works and carries the version.
  const health = await c.get<BookOrbitHealth>('/api/v1/health');
  const info = await c.get<BookOrbitAppInfo>('/api/v1/app-info');
  const issues: HealthIssue[] = [];
  if (health.status && health.status !== 'ok') issues.push({ level: 'warning', message: `BookOrbit reports “${health.status}”` });
  if (health.info?.database?.status && health.info.database.status !== 'up') issues.push({ level: 'error', message: 'BookOrbit’s database is not up' });
  if (info.updateAvailable && info.latestVersion) issues.push({ level: 'info', message: `BookOrbit ${info.latestVersion} is available` });
  return { version: info.version, issues };
}

async function bookorbitOverview() {
  const c = need('bookorbit');
  // The per-library stats and dashboard widgets need more than a read-only key
  // sometimes, so each degrades to empty instead of failing the whole page.
  const [libs, libStats, totals, reading] = await Promise.all([
    cache.get('bookorbit:libs', 5 * 60_000, () => c.get<BookOrbitLibrary[]>('/api/v1/libraries')),
    cache.get('bookorbit:lib-stats', 5 * 60_000, () => c.get<BookOrbitLibraryStats[]>('/api/v1/libraries/overview')).catch(() => [] as BookOrbitLibraryStats[]),
    cache.get('bookorbit:totals', 5 * 60_000, () => c.get<BookOrbitTotals>('/api/v1/dashboard/widgets/library-overview')).catch(() => ({}) as BookOrbitTotals),
    cache.get('bookorbit:reading', 30_000, () => c.get<{ books?: BookOrbitReadingBook[] }>('/api/v1/dashboard/scrollers/continue-reading', { limit: 8 })).catch(() => ({ books: [] as BookOrbitReadingBook[] })),
  ]);
  const statsByLib = new Map((libStats ?? []).map((s) => [s.libraryId, s]));
  return {
    kind: 'bookorbit' as const,
    stats: {
      books: totals.totalBooks ?? 0,
      authors: totals.totalAuthors ?? 0,
      series: totals.totalSeries ?? 0,
      storageBytes: totals.totalStorageBytes ?? 0,
    },
    libraries: (libs ?? []).map((l) => {
      const s = statsByLib.get(l.id);
      const formats = Object.entries(s?.formatCounts ?? {})
        .sort((a, b) => b[1] - a[1])
        .map(([f]) => f);
      return {
        id: String(l.id),
        name: l.name,
        books: s?.totalBooks ?? 0,
        sizeBytes: s?.totalSizeBytes ?? 0,
        formats: formats.slice(0, 3),
        moreFormats: Math.max(0, formats.length - 3),
        lastScan: s?.lastScan ? { status: s.lastScan.status, at: s.lastScan.completedAt, missing: s.lastScan.missingCount } : undefined,
      };
    }),
    reading: (reading.books ?? []).map((b) => ({
      id: String(b.id),
      title: b.title,
      author: b.authors?.[0],
      series: b.seriesName ?? undefined,
      progress: typeof b.readingProgress === 'number' ? Math.max(0, Math.min(1, b.readingProgress / 100)) : undefined,
      status: b.readStatus?.status,
    })),
  };
}

/* --------------------------------- autobrr --------------------------------- */

interface AutobrrIrc {
  name: string;
  enabled: boolean;
  connected?: boolean;
  healthy?: boolean;
  connection_errors?: string[];
  channels?: { name: string; enabled?: boolean; monitoring?: boolean }[];
}

async function autobrrProbe(c: ServiceClient): Promise<HealthProbe> {
  const cfg = await c.get<{ version?: string }>('/api/config');
  const irc = await c.get<AutobrrIrc[]>('/api/irc').catch(() => []);
  const issues: HealthIssue[] = irc.filter((n) => n.enabled && n.healthy === false).map((n) => ({ level: 'warning', message: `IRC network ${n.name} isn’t healthy${n.connection_errors?.length ? `: ${n.connection_errors.at(-1)}` : ''}` }));
  return { version: cfg.version, issues };
}

async function autobrrOverview() {
  const c = need('autobrr');
  const [stats, irc, releases, filters] = await Promise.all([
    cache.get('autobrr:stats', 30_000, () => c.get<{ total_count?: number; filtered_count?: number; filter_rejected_count?: number; push_approved_count?: number; push_rejected_count?: number; push_error_count?: number }>('/api/release/stats')),
    cache.get('autobrr:irc', 15_000, () => c.get<AutobrrIrc[]>('/api/irc')),
    cache.get('autobrr:releases', 15_000, () => c.get<{ data: { id: number; torrent_name: string; filter?: string; indexer?: string | { name?: string }; timestamp: string; action_status?: { status: string; action?: string }[] }[] }>('/api/release', { limit: 15 })),
    cache.get('autobrr:filters', 60_000, () => c.get<{ id: number; name: string; enabled: boolean }[]>('/api/filters')).catch(() => []),
  ]);
  return {
    kind: 'autobrr' as const,
    stats: {
      total: stats.total_count ?? 0,
      filtered: stats.filtered_count ?? 0,
      rejected: stats.filter_rejected_count ?? 0,
      approved: stats.push_approved_count ?? 0,
      pushRejected: stats.push_rejected_count ?? 0,
      errors: stats.push_error_count ?? 0,
    },
    networks: irc.map((n) => ({ name: n.name, enabled: n.enabled, healthy: n.enabled ? n.healthy !== false && n.connected !== false : undefined, channels: (n.channels ?? []).filter((ch) => ch.enabled !== false).length })),
    filters: { total: filters.length, enabled: filters.filter((f) => f.enabled).length },
    releases: (releases.data ?? []).map((r) => ({
      id: r.id,
      name: r.torrent_name,
      filter: r.filter,
      indexer: typeof r.indexer === 'string' ? r.indexer : r.indexer?.name,
      at: r.timestamp,
      status: r.action_status?.some((a) => a.status === 'PUSH_APPROVED') ? 'approved' : r.action_status?.some((a) => a.status === 'PUSH_ERROR') ? 'error' : r.action_status?.some((a) => a.status === 'PUSH_REJECTED') ? 'rejected' : 'filtered',
    })),
  };
}

/* ---------------------------------- shared --------------------------------- */

/** The health probe for an app, with candidate settings (for a connection test) or its saved ones. */
export function appProbe(id: ExtraAppId, s?: Pick<ServiceSettings, 'url' | 'apiKey'>): (() => Promise<HealthProbe>) | undefined {
  const c = s ? extraClient(id, s) : extraApp(id);
  if (!c) return undefined;
  switch (id) {
    case 'whisparr':
      return () => arrProbe(c, 'v3');
    case 'tdarr':
      return () => tdarrProbe(c);
    case 'unmanic':
      return () => unmanicProbe(c);
    case 'audiobookshelf':
      return () => absProbe(c);
    case 'bookorbit':
      return () => bookorbitProbe(c);
    case 'autobrr':
      return () => autobrrProbe(c);
  }
}

export function extraOverview(id: ExtraAppId) {
  switch (id) {
    case 'whisparr':
      return whisparrOverview();
    case 'tdarr':
      return tdarrOverview();
    case 'unmanic':
      return unmanicOverview();
    case 'audiobookshelf':
      return absOverview();
    case 'bookorbit':
      return bookorbitOverview();
    case 'autobrr':
      return autobrrOverview();
  }
}
