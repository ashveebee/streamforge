import { buildUrl, requestJson, UpstreamError } from '../../lib/http.js';
import type { ClientAdapter, ClientConfig, ClientItem, ClientQuota, ItemState } from './types.js';

/*
 * Haul (https://github.com/firsttris/haul) REST API (/api/*, Bearer token auth).
 * Shows live per-package speeds, active hosters, ETA, free disk space,
 * finite/dynamic hoster quotas and extraction state, and supports pausing,
 * resuming, removing (with or without downloaded files) and global download
 * speed limits in KiB/s.
 */

export interface HaulDownload {
  id: number;
  name: string;
  url?: string;
  pluginId?: string | null;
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

export interface HaulAccount {
  id: number;
  pluginId: string;
  pluginName?: string | null;
  enabled: boolean;
  status: string;
  premium?: boolean | null;
  trafficLeft?: number | null;
  validUntil?: number | null;
  error?: string | null;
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

const LIMIT_RE = /limit|quota|traffic|wartezeit|waiting for the next/i;
const ACTIVE_DL_STATUSES = new Set(['downloading', 'resolving']);

/** Normalizes a Haul base URL so `/api/...` is appended once. */
export function haulUrl(url: string) {
  return url.replace(/\/+$/, '').replace(/\/api$/i, '');
}

/**
 * Haul encodes bilingual server messages as `\x02<de>\x1f<en>\x03`.
 * Extracts the English text (or strips control markers) for clean display.
 */
export function cleanHaulMessage(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  let text = raw;
  const bi = /\x02[^\x1f\x03]*\x1f([^\x03]+)\x03/.exec(text);
  if (bi?.[1]) text = bi[1];
  text = text.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text || undefined;
}

function hosterOf(d: HaulDownload): string | undefined {
  if (d.pluginId) return d.pluginId.trim() || undefined;
  if (!d.url) return undefined;
  try {
    return new URL(d.url).hostname.replace(/^www\./i, '') || undefined;
  } catch {
    return undefined;
  }
}

/** Collects unique hosters in a package, listing actively downloading hosters first. */
export function packageHosters(downloads: HaulDownload[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (d: HaulDownload) => {
    const h = hosterOf(d);
    if (!h) return;
    const key = h.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(h);
  };
  for (const d of downloads) if (ACTIVE_DL_STATUSES.has(d.status)) add(d);
  for (const d of downloads) add(d);
  return out;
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
  const hosters = packageHosters(downloads);

  const rawErr = p.extractError || downloads.find((d) => d.error && d.status !== 'finished')?.error;
  const cleanedErr = cleanHaulMessage(rawErr);
  const error = state === 'error' ? cleanedErr || 'Error' : state !== 'completed' ? cleanedErr : undefined;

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
    hosters: hosters.length ? hosters : undefined,
    addedAt: p.createdAt ? new Date(p.createdAt).toISOString() : undefined,
    error,
  };
}

/**
 * Builds the hoster quota list dynamically:
 * - Finite-quota accounts (e.g. ddownload with trafficLeft in bytes) are shown with remaining bytes.
 * - Healthy unlimited accounts (trafficLeft == null, e.g. Real-Debrid or 1fichier) are omitted.
 * - Per-hoster limits observed on queued/failed downloads (e.g. Katfile daily limit while Rapidgator
 *   still downloads fine via Real-Debrid) are surfaced dynamically as 'limited'.
 */
export function haulQuotas(accounts: HaulAccount[], packages: HaulPackage[]): ClientQuota[] {
  const byKey = new Map<string, ClientQuota>();

  for (const a of accounts) {
    if (!a.enabled) continue;
    const label = a.pluginName || a.pluginId;
    const key = a.pluginId.toLowerCase();
    const expiresAt = a.validUntil && a.validUntil > 0 ? new Date(a.validUntil).toISOString() : undefined;

    if (a.status !== 'valid') {
      byKey.set(key, {
        hoster: label,
        status: 'error',
        message: cleanHaulMessage(a.error) || a.status,
        expiresAt,
      });
      continue;
    }

    if (a.trafficLeft != null && Number.isFinite(a.trafficLeft)) {
      const remainingBytes = Math.max(0, a.trafficLeft);
      byKey.set(key, {
        hoster: label,
        remainingBytes,
        status: remainingBytes <= 0 ? 'limited' : 'ok',
        expiresAt,
      });
    }
    // Unlimited healthy accounts (trafficLeft == null && status === 'valid') are intentionally omitted.
  }

  // Track which hosters are actively downloading right now vs blocked on a download limit.
  const activeHosters = new Set<string>();
  const limitedHosters = new Map<string, { label: string; message: string }>();
  for (const p of packages) {
    for (const d of p.downloads ?? []) {
      const h = hosterOf(d);
      if (!h) continue;
      const key = h.toLowerCase();
      if (ACTIVE_DL_STATUSES.has(d.status)) activeHosters.add(key);
      if (d.status !== 'finished' && d.error) {
        const msg = cleanHaulMessage(d.error);
        if (msg && LIMIT_RE.test(msg) && !limitedHosters.has(key)) {
          limitedHosters.set(key, { label: h, message: msg });
        }
      }
    }
  }

  for (const [key, info] of limitedHosters) {
    if (activeHosters.has(key)) continue;
    const existing = byKey.get(key);
    if (existing) {
      existing.status = 'limited';
      existing.message = info.message;
    } else {
      byKey.set(key, { hoster: info.label, status: 'limited', message: info.message });
    }
  }

  return [...byKey.values()];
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
      const [settings, stats, packages, accounts] = await Promise.all([
        api<HaulSettings>('/api/settings'),
        api<HaulStats>('/api/stats'),
        api<HaulPackage[]>('/api/packages'),
        api<HaulAccount[]>('/api/accounts').catch(() => [] as HaulAccount[]),
      ]);
      const pkgs = packages ?? [];
      const items = pkgs.map(haulItem);
      const quotas = haulQuotas(accounts ?? [], pkgs);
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
        ...(quotas.length ? { quotas } : {}),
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
