import { HttpError } from '../../lib/handle.js';
import { buildUrl, requestJson, UpstreamError } from '../../lib/http.js';
import type { ClientAdapter, ClientConfig, ClientItem, ItemState } from './types.js';

/*
 * Quasarr native DDL API (/api/v1, X-Api-Key auth).
 *
 * Works across every downloader behind Quasarr (Haul, JDownloader, pyLoad).
 * Because DDL API v1.0 reports downloaded_bytes and eta_seconds rather than a
 * direct speed field, transfer speeds are derived from byte deltas across
 * samples (falling back to ETA when a download first appears) and never yield
 * NaN. Pausing and speed limits belong to the underlying downloader.
 */

export interface DdlProgress {
  total_bytes: number | null;
  downloaded_bytes: number | null;
  percent: number | null;
  eta_seconds: number | null;
  speed_bytes_per_second?: number | null;
}

export interface DdlInteraction {
  type: string;
  url?: string | null;
  automatic_solving?: string;
  link_protections?: string[];
  mirrors?: string[];
}

export interface DdlDownload {
  id: string;
  title: string;
  category?: string | null;
  state: string;
  stage?: string | null;
  progress?: DdlProgress | null;
  interaction_required?: boolean;
  interaction?: DdlInteraction | null;
  can_continue_automatically?: boolean;
  retryable?: boolean;
  import_ready?: boolean;
  output_path?: string | null;
  error?: { code?: string; message?: string } | null;
  created_at?: string | null;
}

interface DdlRoot {
  api?: string;
  api_version?: string;
  server?: { name?: string; version?: string };
}

interface DdlDownloadsResponse {
  items?: DdlDownload[];
  total?: number;
  downloader_connected?: boolean;
}

const STATES: Record<string, ItemState> = {
  downloading: 'downloading',
  queued: 'queued',
  paused: 'paused',
  extracting: 'checking',
  completed: 'completed',
  failed: 'error',
};

/** Normalizes a Quasarr base URL so `/api/v1/...` is appended once. */
export function quasarrUrl(url: string) {
  return url.replace(/\/+$/, '').replace(/\/api(?:\/v1)?$/i, '');
}

interface SpeedSample {
  bytes: number;
  at: number;
  speed: number;
}

/**
 * Estimates per-item download speeds from `downloaded_bytes` deltas between
 * polls, with ETA fallback on the first sample and brief hold across cache
 * windows so throughput charts stay smooth and never produce NaN.
 */
export class QuasarrSpeedTracker {
  private samples = new Map<string, SpeedSample>();

  compute(downloads: DdlDownload[], connected: boolean, now = Date.now()): Map<string, number> {
    const out = new Map<string, number>();
    const seen = new Set<string>();
    for (const d of downloads) {
      seen.add(d.id);
      if (!connected || d.state !== 'downloading') {
        this.samples.delete(d.id);
        out.set(d.id, 0);
        continue;
      }
      const downloaded = Math.max(0, Number(d.progress?.downloaded_bytes) || 0);
      const total = Math.max(0, Number(d.progress?.total_bytes) || 0);
      const eta = d.progress?.eta_seconds;
      const native = d.progress?.speed_bytes_per_second;
      const prev = this.samples.get(d.id);

      let speed = 0;
      if (native != null && Number.isFinite(native) && native >= 0) {
        speed = Math.round(native);
      } else if (prev && now > prev.at && downloaded > prev.bytes) {
        speed = Math.round(((downloaded - prev.bytes) * 1000) / (now - prev.at));
      } else if (eta != null && Number.isFinite(eta) && eta > 0 && total > downloaded) {
        speed = Math.round((total - downloaded) / eta);
      } else if (prev && downloaded === prev.bytes && now - prev.at < 15_000) {
        speed = prev.speed;
      }

      if (!Number.isFinite(speed) || speed < 0) speed = 0;
      // Keep the earlier timestamp while bytes haven't moved so the next tick divides by the real elapsed time.
      this.samples.set(d.id, { bytes: downloaded, at: prev && downloaded === prev.bytes ? prev.at : now, speed });
      out.set(d.id, speed);
    }
    for (const id of this.samples.keys()) if (!seen.has(id)) this.samples.delete(id);
    return out;
  }
}

/** Maps one Quasarr DDL download to StreamForge's item shape. */
export function quasarrItem(d: DdlDownload, downSpeed = 0): ClientItem {
  let state: ItemState;
  let error: string | undefined;
  if (d.state === 'awaiting_interaction') {
    if (d.interaction?.automatic_solving === 'active') {
      state = 'queued';
    } else {
      state = 'stalled';
      error = 'CAPTCHA required — solve in Quasarr';
    }
  } else {
    state = STATES[d.state] ?? 'queued';
    if (state === 'error') error = d.error?.message || d.error?.code || 'Download failed';
  }

  const size = Math.max(0, Number(d.progress?.total_bytes) || 0);
  const downloaded = Math.max(0, Number(d.progress?.downloaded_bytes) || 0);
  const pct = d.progress?.percent;
  const progress =
    state === 'completed'
      ? 1
      : pct != null && Number.isFinite(pct)
        ? Math.min(1, Math.max(0, pct / 100))
        : size > 0
          ? Math.min(1, Math.max(0, downloaded / size))
          : 0;
  const eta = d.progress?.eta_seconds;
  return {
    id: d.id,
    name: d.title || d.id,
    state,
    progress,
    size,
    downloaded,
    downSpeed: Number.isFinite(downSpeed) && downSpeed > 0 ? downSpeed : 0,
    upSpeed: 0,
    eta: eta != null && Number.isFinite(eta) && eta > 0 ? eta : undefined,
    category: d.category || undefined,
    addedAt: d.created_at || undefined,
    error,
  };
}

export function quasarr(c: ClientConfig, opts?: { now?: () => number }): ClientAdapter {
  const service = 'quasarr';
  const base = quasarrUrl(c.url);
  const headers = { 'X-Api-Key': c.apiKey ?? '' };
  const tracker = new QuasarrSpeedTracker();
  const now = opts?.now ?? (() => Date.now());

  const api = <T>(path: string, req: { method?: string; query?: Record<string, string | number | boolean | undefined> } = {}) =>
    requestJson<T>(buildUrl(base, path, req.query), {
      method: req.method,
      headers,
      service,
      insecureTls: c.skipTlsVerify,
    });

  const checkRoot = (root: DdlRoot | undefined) => {
    if (root?.api !== 'ddl') {
      throw new UpstreamError('Expected Quasarr native DDL API at /api/v1 (requires Quasarr 9+)', undefined, service);
    }
    return root;
  };

  return {
    version: async () => checkRoot(await api<DdlRoot>('/api/v1')).server?.version,
    async snapshot() {
      const [root, list] = await Promise.all([
        api<DdlRoot>('/api/v1'),
        api<DdlDownloadsResponse>('/api/v1/downloads', { query: { limit: 500 } }),
      ]);
      const info = checkRoot(root);
      const raw = list?.items ?? [];
      const connected = list?.downloader_connected !== false;
      const speeds = tracker.compute(raw, connected, now());
      const items = raw.map((d) => quasarrItem(d, speeds.get(d.id) ?? 0));
      const downSpeed = items.reduce((n, i) => n + i.downSpeed, 0);
      return {
        version: info.server?.version,
        protocol: 'ddl' as const,
        downSpeed,
        upSpeed: 0,
        paused: items.length > 0 && items.every((i) => i.state === 'paused' || i.state === 'completed'),
        items,
        capabilities: { pause: false, limits: false },
      };
    },
    setPaused: async () => {
      throw new HttpError(400, 'Quasarr does not support pausing downloads — pause in your connected downloader instead');
    },
    async item(id, action) {
      if (action === 'pause' || action === 'resume') {
        throw new HttpError(400, 'Quasarr does not support pausing downloads — pause in your connected downloader instead');
      }
      await api(`/api/v1/downloads/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        query: { delete_data: action === 'remove-data' ? 'true' : 'false' },
      });
    },
    setLimits: async () => {
      throw new HttpError(400, 'Quasarr does not support speed limits — set limits in your connected downloader instead');
    },
  };
}
