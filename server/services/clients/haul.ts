import { buildUrl, requestJson, UpstreamError } from '../../lib/http.js';
import type { ClientAdapter, ClientConfig, ClientItem, ItemState } from './types.js';

/*
 * Haul (https://github.com/firsttris/haul) REST API (/api/*, Bearer token auth).
 * Shows live per-package speeds, ETA, free disk space and extraction state, and
 * supports pausing, resuming, removing (with or without downloaded files) and
 * global download speed limits in KiB/s.
 */

export interface HaulDownload {
  id: number;
  name: string;
  status: string;
  size: number | null;
  bytesDone: number;
  error?: string | null;
}

export interface HaulPackage {
  id: number;
  name: string;
  targetDir: string;
  folder?: string;
  source?: string;
  category?: string | null;
  externalId?: string | null;
  status: string;
  speed: number;
  eta: number | null;
  extract?: string | null;
  extractError?: string | null;
  createdAt?: number;
  downloads: HaulDownload[];
}

interface HaulSettings {
  version?: string;
  speedLimitKib?: number;
  doneDir?: string;
}

interface HaulStorage {
  label: string;
  path: string;
  total: number;
  free: number;
}

interface HaulStats {
  speedLimitKib?: number;
  storage?: HaulStorage[];
}

const STATES: Record<string, ItemState> = {
  downloading: 'downloading',
  queued: 'queued',
  paused: 'paused',
  extracting: 'checking',
  finished: 'completed',
  failed: 'error',
  collected: 'queued',
  crawling: 'queued',
};

/** Normalizes a Haul base URL so `/api/...` is appended once. */
export function haulUrl(url: string) {
  return url.replace(/\/+$/, '').replace(/\/api$/i, '');
}

/** Maps one Haul package to StreamForge's item shape. */
export function haulItem(p: HaulPackage): ClientItem {
  const downloads = p.downloads ?? [];
  const state: ItemState = STATES[p.status] ?? 'queued';
  const downloaded = downloads.reduce((n, d) => n + Math.max(0, Number(d.bytesDone) || 0), 0);
  const size = downloads.reduce((n, d) => n + Math.max(0, Number(d.size ?? d.bytesDone) || 0), 0);
  const progress = state === 'completed' ? 1 : size > 0 ? Math.min(1, Math.max(0, downloaded / size)) : 0;
  const downSpeed = Number.isFinite(p.speed) && p.speed > 0 ? p.speed : 0;
  const eta = p.eta != null && Number.isFinite(p.eta) && p.eta > 0 ? p.eta : undefined;
  const error = state === 'error' ? p.extractError || downloads.find((d) => d.error)?.error || 'Error' : undefined;
  return {
    id: String(p.id),
    name: p.name || p.targetDir || `Package ${p.id}`,
    state,
    progress,
    size,
    downloaded,
    downSpeed,
    upSpeed: 0,
    eta,
    category: p.category || undefined,
    addedAt: p.createdAt ? new Date(p.createdAt).toISOString() : undefined,
    error,
  };
}

const isMissingPathError = (err: unknown) =>
  err instanceof UpstreamError &&
  (err.status === 404 || (err.status === 400 && /not found|no such file|does not exist/i.test(err.message)));

export function haul(c: ClientConfig): ClientAdapter {
  const service = 'haul';
  const base = haulUrl(c.url);
  const headers = { Authorization: `Bearer ${c.apiKey ?? ''}` };

  const api = <T>(path: string, opts: { method?: string; body?: unknown } = {}) =>
    requestJson<T>(buildUrl(base, path), {
      method: opts.method,
      body: opts.body,
      headers,
      service,
      insecureTls: c.skipTlsVerify,
    });

  async function findTargetDir(id: string): Promise<string | undefined> {
    try {
      const pkg = await api<HaulPackage>(`/api/packages/${id}`);
      return pkg?.targetDir || undefined;
    } catch (err) {
      if (err instanceof UpstreamError && err.status === 404) return undefined;
      // Haul before 0.2.2 answers GET /api/packages/{id} with 405; fall back to the list.
      if (err instanceof UpstreamError && err.status === 405) {
        const list = await api<HaulPackage[]>('/api/packages');
        return list.find((p) => String(p.id) === id)?.targetDir || undefined;
      }
      throw err;
    }
  }

  return {
    version: async () => (await api<HaulSettings>('/api/settings')).version,
    async snapshot() {
      const [settings, stats, packages] = await Promise.all([
        api<HaulSettings>('/api/settings'),
        api<HaulStats>('/api/stats'),
        api<HaulPackage[]>('/api/packages'),
      ]);
      const items = (packages ?? []).map(haulItem);
      const downSpeed = items.reduce((n, i) => n + i.downSpeed, 0);
      const limitKib = Number(stats?.speedLimitKib ?? settings?.speedLimitKib ?? 0);
      const disk = stats?.storage?.find((s) => s.label === 'both' || s.label === 'fertig') ?? stats?.storage?.[0];
      return {
        version: settings?.version,
        protocol: 'ddl' as const,
        downSpeed,
        upSpeed: 0,
        downLimit: Number.isFinite(limitKib) && limitKib > 0 ? limitKib * 1024 : undefined,
        paused: items.length > 0 && items.every((i) => i.state === 'paused' || i.state === 'completed'),
        freeSpace: disk && Number.isFinite(disk.free) ? disk.free : undefined,
        items,
      };
    },
    setPaused: (paused) => api(`/api/downloads/${paused ? 'pause-all' : 'resume-all'}`, { method: 'POST' }).then(() => undefined),
    async item(id, action) {
      if (!/^\d+$/.test(id)) throw new UpstreamError('Invalid Haul package ID', 400, service);
      if (action === 'pause' || action === 'resume') {
        await api(`/api/packages/${id}/${action}`, { method: 'POST' });
        return;
      }
      const targetDir = action === 'remove-data' ? await findTargetDir(id) : undefined;
      await api(`/api/packages/${id}`, { method: 'DELETE' });
      if (targetDir) {
        try {
          await api('/api/files/delete', { method: 'POST', body: { paths: [targetDir] } });
        } catch (err) {
          // A queued or incomplete package may not have created its folder in doneDir yet.
          if (!isMissingPathError(err)) throw err;
        }
      }
    },
    setLimits: (down) =>
      api('/api/settings', {
        method: 'PUT',
        body: { speedLimitKib: down > 0 ? Math.max(1, Math.round(down / 1024)) : 0 },
      }).then(() => undefined),
  };
}
