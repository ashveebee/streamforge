import { cache } from '../lib/cache.js';
import { buildUrl, requestJson, UpstreamError, type RequestOptions } from '../lib/http.js';
import { derived, type ServiceSettings } from '../settings.js';
import type { HealthIssue, HealthProbe } from './types.js';

/*
 * Quasarr native DDL API (/api/v1, X-Api-Key auth, Quasarr 9+).
 *
 * Exposes Quasarr as a first-class app alongside Sonarr, Radarr and Prowlarr:
 * component health, source status, pending CAPTCHAs (with direct links to solve
 * them in Quasarr), active/completed/failed downloads, retry and removal.
 */

type Query = RequestOptions['query'];

export interface QuasarrClient {
  baseUrl: string;
  publicUrl?: string;
  get: <T>(path: string, query?: Query) => Promise<T>;
  post: <T>(path: string, body?: unknown, query?: Query) => Promise<T>;
  del: <T>(path: string, query?: Query) => Promise<T>;
}

interface DdlRoot {
  api?: string;
  api_version?: string;
  server?: { name?: string; version?: string };
  extensions?: string[];
  capabilities?: {
    interactions?: { types?: string[]; automatic_captcha_solving?: boolean };
  };
}

interface DdlHealth {
  status?: 'ok' | 'degraded' | 'unavailable' | string;
  checks?: {
    sources?: { ok?: boolean; configured?: number; with_issues?: string[] };
    movie_search_metadata?: { ok?: boolean };
    tv_search_metadata?: { ok?: boolean };
    automatic_captcha_solving?: { ok?: boolean; active?: boolean };
    [k: string]: { ok?: boolean; [extra: string]: unknown } | undefined;
  };
}

interface DdlSource {
  key: string;
  language?: string | null;
  categories?: number[];
  requires_login?: boolean;
  issue?: { operation?: string; since?: string } | null;
}

interface DdlDownload {
  id: string;
  title: string;
  category?: string | null;
  state: string;
  stage?: string | null;
  progress?: {
    total_bytes?: number | null;
    downloaded_bytes?: number | null;
    percent?: number | null;
    eta_seconds?: number | null;
  } | null;
  interaction_required?: boolean;
  interaction?: {
    type?: string;
    url?: string | null;
    automatic_solving?: string;
    link_protections?: string[];
    mirrors?: string[];
  } | null;
  can_continue_automatically?: boolean;
  retryable?: boolean;
  import_ready?: boolean;
  output_path?: string | null;
  error?: { code?: string; message?: string } | null;
  source?: { key?: string } | null;
  created_at?: string | null;
}

export interface QuasarrDownloadView {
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

export interface QuasarrSourceView {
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
  captchas: QuasarrDownloadView[];
  downloads: QuasarrDownloadView[];
  sources: QuasarrSourceView[];
  categories: string[];
}

const KNOWN_NON_DOWNLOADER_CHECKS = new Set([
  'sources',
  'movie_search_metadata',
  'tv_search_metadata',
  'automatic_captcha_solving',
]);

const DOWNLOADER_LABELS: Record<string, string> = {
  haul: 'Haul',
  jdownloader: 'JDownloader',
  pyload: 'pyLoad',
};

const STATE_ORDER: Record<string, number> = {
  awaiting_interaction: 0,
  downloading: 1,
  extracting: 2,
  queued: 3,
  paused: 4,
  failed: 5,
  completed: 6,
};

/** Normalizes a Quasarr base URL so `/api/v1/...` is appended once. */
export function quasarrUrl(url: string) {
  return url.replace(/\/+$/, '').replace(/\/api(?:\/v1)?$/i, '');
}

/** Rewrites an internal Quasarr interaction URL to `publicUrl` when configured. */
export function resolveInteractionUrl(rawUrl: string | null | undefined, baseUrl: string, publicUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  const pub = publicUrl ? quasarrUrl(publicUrl) : undefined;
  if (!pub) return rawUrl;
  const base = quasarrUrl(baseUrl);
  if (rawUrl.startsWith(base)) return pub + rawUrl.slice(base.length);
  return rawUrl;
}

export function quasarrClient(s: Pick<ServiceSettings, 'url' | 'publicUrl' | 'apiKey'>): QuasarrClient {
  const baseUrl = quasarrUrl(s.url ?? '');
  const publicUrl = s.publicUrl ? quasarrUrl(s.publicUrl) : undefined;
  const headers = { 'X-Api-Key': s.apiKey ?? '' };
  const req = <T>(method: string, path: string, query?: Query, body?: unknown) =>
    requestJson<T>(buildUrl(baseUrl, path, query), { method, body, headers, service: 'quasarr' });
  return {
    baseUrl,
    publicUrl,
    get: (path, query) => req('GET', path, query),
    post: (path, body, query) => req('POST', path, query, body),
    del: (path, query) => req('DELETE', path, query),
  };
}

export const quasarr = derived('quasarr', (s) => quasarrClient(s));

function need(): QuasarrClient {
  const c = quasarr();
  if (!c) throw new UpstreamError('Not configured', 404, 'quasarr');
  return c;
}

function checkRoot(root: DdlRoot | undefined): DdlRoot {
  if (root?.api !== 'ddl') {
    throw new UpstreamError('Expected Quasarr native DDL API at /api/v1 (requires Quasarr 9+)', undefined, 'quasarr');
  }
  return root;
}

function extractDownloaderCheck(checks: DdlHealth['checks']): { name: string; ok: boolean } | undefined {
  if (!checks) return undefined;
  for (const [key, value] of Object.entries(checks)) {
    if (KNOWN_NON_DOWNLOADER_CHECKS.has(key) || !value || typeof value.ok !== 'boolean') continue;
    return { name: DOWNLOADER_LABELS[key] ?? key, ok: value.ok };
  }
  return undefined;
}

export async function quasarrProbe(c: QuasarrClient = need()): Promise<HealthProbe> {
  const [root, health] = await Promise.all([
    c.get<DdlRoot>('/api/v1'),
    c.get<DdlHealth>('/api/v1/health').catch(() => undefined),
  ]);
  const info = checkRoot(root);
  const issues: HealthIssue[] = [];
  const downloader = extractDownloaderCheck(health?.checks);
  if (health?.status === 'unavailable' || (downloader && !downloader.ok)) {
    issues.push({
      level: 'error',
      source: 'Downloader',
      message: downloader ? `${downloader.name} is disconnected` : 'Downloader is disconnected',
    });
  } else if (health?.status === 'degraded') {
    issues.push({
      level: 'warning',
      source: 'Sources',
      message: 'No configured sources are currently working',
    });
  }
  const withIssues = health?.checks?.sources?.with_issues ?? [];
  if (withIssues.length) {
    issues.push({
      level: 'warning',
      source: 'Sources',
      message: `Sources with issues: ${withIssues.map((k) => k.toUpperCase()).join(', ')}`,
    });
  }
  return { version: info.server?.version, issues };
}

function mapDownload(d: DdlDownload, baseUrl: string, publicUrl?: string): QuasarrDownloadView {
  const totalBytes = d.progress?.total_bytes != null && d.progress.total_bytes >= 0 ? d.progress.total_bytes : undefined;
  const downloadedBytes = d.progress?.downloaded_bytes != null && d.progress.downloaded_bytes >= 0 ? d.progress.downloaded_bytes : undefined;
  const percent = d.progress?.percent != null && Number.isFinite(d.progress.percent) ? d.progress.percent : undefined;
  const etaSeconds = d.progress?.eta_seconds != null && d.progress.eta_seconds > 0 ? d.progress.eta_seconds : undefined;

  return {
    id: d.id,
    title: d.title || d.id,
    category: d.category || undefined,
    state: d.state,
    stage: d.stage || undefined,
    totalBytes,
    downloadedBytes,
    percent,
    etaSeconds,
    interactionRequired: Boolean(d.interaction_required || d.state === 'awaiting_interaction'),
    interaction: d.interaction
      ? {
          type: d.interaction.type || 'captcha',
          url: resolveInteractionUrl(d.interaction.url, baseUrl, publicUrl),
          automaticSolving: d.interaction.automatic_solving || undefined,
          linkProtections: d.interaction.link_protections ?? [],
          mirrors: d.interaction.mirrors ?? [],
        }
      : undefined,
    retryable: Boolean(d.retryable),
    importReady: Boolean(d.import_ready),
    outputPath: d.output_path || undefined,
    error: d.error?.message || d.error?.code || undefined,
    source: d.source?.key || undefined,
    createdAt: d.created_at || undefined,
  };
}

export async function quasarrOverview(c: QuasarrClient = need()): Promise<QuasarrOverview> {
  const load = async (): Promise<QuasarrOverview> => {
    const [root, health, dlRes, srcRes, catRes] = await Promise.all([
      c.get<DdlRoot>('/api/v1'),
      c.get<DdlHealth>('/api/v1/health').catch(() => undefined),
      c.get<{ items?: DdlDownload[]; downloader_connected?: boolean }>('/api/v1/downloads', { limit: 500 }),
      c.get<{ items?: DdlSource[] }>('/api/v1/sources').catch(() => ({ items: [] as DdlSource[] })),
      c.get<{ download?: string[] }>('/api/v1/categories').catch(() => ({ download: [] as string[] })),
    ]);
    const info = checkRoot(root);
    const downloads = (dlRes?.items ?? [])
      .map((d) => mapDownload(d, c.baseUrl, c.publicUrl))
      .sort((a, b) => (STATE_ORDER[a.state] ?? 9) - (STATE_ORDER[b.state] ?? 9) || (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
    const captchas = downloads.filter((d) => d.state === 'awaiting_interaction');
    const sources: QuasarrSourceView[] = (srcRes?.items ?? []).map((s) => ({
      key: s.key,
      language: s.language || undefined,
      categories: s.categories ?? [],
      requiresLogin: Boolean(s.requires_login),
      issue: s.issue ? { operation: s.issue.operation || 'error', since: s.issue.since || undefined } : undefined,
    }));

    const downloader = extractDownloaderCheck(health?.checks);
    const sourcesWithIssues = health?.checks?.sources?.with_issues ?? sources.filter((s) => s.issue).map((s) => s.key);
    const issueSources = sources.filter((s) => !!s.issue).length;
    const healthySources = Math.max(0, sources.length - issueSources);
    const count = (st: string) => downloads.filter((d) => d.state === st).length;

    return {
      version: info.server?.version,
      apiVersion: info.api_version,
      webUrl: c.publicUrl || c.baseUrl,
      downloaderConnected: dlRes?.downloader_connected !== false,
      health: {
        status: health?.status || 'ok',
        downloader,
        automaticCaptchaSolving: Boolean(
          health?.checks?.automatic_captcha_solving?.active ?? info.capabilities?.interactions?.automatic_captcha_solving,
        ),
        sourcesOk: health?.checks?.sources?.ok ?? healthySources > 0,
        sourcesConfigured: health?.checks?.sources?.configured ?? sources.length,
        sourcesWithIssues,
        movieMetadataOk: health?.checks?.movie_search_metadata?.ok,
        tvMetadataOk: health?.checks?.tv_search_metadata?.ok,
      },
      summary: {
        total: downloads.length,
        captchas: captchas.length,
        downloading: count('downloading'),
        queued: count('queued'),
        extracting: count('extracting'),
        paused: count('paused'),
        completed: count('completed'),
        failed: count('failed'),
        healthySources,
        issueSources,
      },
      captchas,
      downloads,
      sources,
      categories: catRes?.download ?? [],
    };
  };

  if (c === quasarr()) return cache.get('quasarr:overview', 5_000, load);
  return load();
}

export async function quasarrRemoveDownload(id: string, deleteData: boolean, c: QuasarrClient = need()) {
  await c.del(`/api/v1/downloads/${encodeURIComponent(id)}`, { delete_data: deleteData ? 'true' : 'false' });
  cache.delete('quasarr:');
  return { ok: true };
}

export async function quasarrRetryDownload(id: string, c: QuasarrClient = need()) {
  await c.post(`/api/v1/downloads/${encodeURIComponent(id)}/retry`);
  cache.delete('quasarr:');
  return { ok: true };
}
