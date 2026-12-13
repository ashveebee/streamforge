import { buildUrl, requestRaw, UpstreamError } from '../../lib/http.js';
import type { ClientAdapter, ClientConfig, ClientItem, ItemState } from './types.js';

/*
 * Deluge through its Web UI's JSON-RPC endpoint (/json, port 8112 by default).
 * The Web UI has a password but no username. After signing in, the Web UI must
 * be connected to a daemon: if it isn't, the first daemon it knows about is
 * connected, as the Web UI's own connection manager would on "auto connect".
 * Works with Deluge 1.3 and 2.x; where their method names differ, the 2.x name
 * is tried first.
 */

const STATES: Record<string, ItemState> = {
  Downloading: 'downloading',
  Seeding: 'seeding',
  Paused: 'paused',
  Checking: 'checking',
  Queued: 'queued',
  Allocating: 'checking',
  Moving: 'checking',
  Error: 'error',
};

export interface DelugeTorrent {
  name: string;
  state: string;
  /** 0–100. */
  progress: number;
  total_wanted: number;
  total_done: number;
  download_payload_rate: number;
  upload_payload_rate: number;
  eta: number;
  ratio: number;
  label?: string;
  time_added: number;
  message?: string;
  tracker_status?: string;
  is_finished?: boolean;
}

const FIELDS = ['name', 'state', 'progress', 'total_wanted', 'total_done', 'download_payload_rate', 'upload_payload_rate', 'eta', 'ratio', 'label', 'time_added', 'message', 'tracker_status', 'is_finished'];

/** Maps one Deluge torrent to StreamForge's item shape. */
export function delugeItem(hash: string, t: DelugeTorrent): ClientItem {
  const progress = Math.min(1, Math.max(0, (t.progress ?? 0) / 100));
  let state: ItemState = STATES[t.state] ?? 'queued';
  if (state === 'paused' && (t.is_finished || progress >= 1)) state = 'completed';
  // Deluge reports a downloading torrent with no peers as Downloading at 0 B/s; leave stall detection to the sampler.
  const error = state === 'error' ? t.message || t.tracker_status || 'Error' : undefined;
  return {
    id: hash,
    name: t.name,
    state,
    progress,
    size: t.total_wanted ?? 0,
    downloaded: t.total_done ?? 0,
    downSpeed: t.download_payload_rate ?? 0,
    upSpeed: t.upload_payload_rate ?? 0,
    eta: t.eta > 0 ? t.eta : undefined,
    ratio: t.ratio >= 0 ? t.ratio : undefined,
    category: t.label || undefined,
    addedAt: t.time_added ? new Date(t.time_added * 1000).toISOString() : undefined,
    error,
  };
}

/** The JSON-RPC address for a configured URL: `/json` unless the URL already ends in it. */
export function delugeUrl(url: string) {
  const trimmed = url.replace(/\/+$/, '');
  return /\/json$/.test(trimmed) ? trimmed : buildUrl(trimmed, '/json');
}

/* Deluge speeds are KiB/s, with -1 meaning unlimited. */
const toKib = (bytes: number) => (bytes > 0 ? Math.max(1, Math.round(bytes / 1024)) : -1);
const fromKib = (kib: number) => (kib > 0 ? kib * 1024 : undefined);

class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

export function deluge(c: ClientConfig): ClientAdapter {
  const service = 'deluge';
  const url = delugeUrl(c.url);
  let cookie = '';
  let seq = 0;

  async function raw<T>(method: string, params: unknown[]): Promise<T> {
    const res = await requestRaw(url, {
      method: 'POST',
      service,
      insecureTls: c.skipTlsVerify,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      rawBody: JSON.stringify({ method, params, id: ++seq }),
    });
    const set = res.headers.get('set-cookie');
    const m = set && /(_session_id=[^;]+)/.exec(set);
    if (m) cookie = m[1]!;
    if (!res.ok) throw new UpstreamError(`HTTP ${res.status}`, res.status, service);
    const body = (await res.json()) as { result: T; error: { message: string; code: number } | null };
    if (body.error) throw new RpcError(body.error.message, body.error.code);
    return body.result;
  }

  let ready: Promise<void> | undefined;
  async function login() {
    const ok = await raw<boolean>('auth.login', [c.password ?? '']);
    if (!ok) throw new UpstreamError('Unauthorised — check the Web UI password', 401, service);
    if (await raw<boolean>('web.connected', [])) return;
    const hosts = await raw<[string, string, number, string?][]>('web.get_hosts', []);
    if (!hosts.length) throw new UpstreamError('The Deluge Web UI knows no daemon — add one in its Connection Manager', undefined, service);
    await raw('web.connect', [hosts[0]![0]]);
    if (!(await raw<boolean>('web.connected', []))) throw new UpstreamError('The Deluge Web UI could not connect to its daemon', undefined, service);
  }
  const ensure = () => (ready ??= login().catch((e) => {
    ready = undefined;
    throw e;
  }));

  /** Calls a method, signing in again once if the session expired. */
  async function rpc<T>(method: string, params: unknown[] = []): Promise<T> {
    const session = ensure();
    await session;
    try {
      return await raw<T>(method, params);
    } catch (e) {
      // Code 1: "Not authenticated". Deluge also drops the daemon link when it restarts.
      if (e instanceof RpcError && (e.code === 1 || /not connected|not authenticated/i.test(e.message))) {
        // Parallel calls that failed on the same session share one new sign-in.
        if (ready === session) ready = undefined;
        await ensure();
        return raw<T>(method, params).catch((e2: unknown) => {
          throw wrap(e2);
        });
      }
      throw wrap(e);
    }
  }
  const wrap = (e: unknown) => (e instanceof RpcError ? new UpstreamError(e.message, undefined, service) : e);

  /** Tries each method name in turn until one exists (Deluge 2.x names first). */
  async function first<T>(calls: [string, unknown[]][]): Promise<T> {
    let last: unknown;
    for (const [m, p] of calls) {
      try {
        return await rpc<T>(m, p);
      } catch (e) {
        last = e;
        if (!/unknown method|has no attribute|takes .* arguments?|argument/i.test((e as Error).message)) throw e;
      }
    }
    throw last;
  }

  const version = () =>
    first<string>([
      ['daemon.get_version', []],
      ['daemon.info', []],
    ]).catch(() => undefined);

  return {
    version,
    async snapshot() {
      const [ui, conf, ver] = await Promise.all([
        rpc<{ stats: { download_rate?: number; upload_rate?: number; free_space?: number }; torrents: Record<string, DelugeTorrent> | null }>('web.update_ui', [FIELDS, {}]),
        rpc<{ max_download_speed?: number; max_upload_speed?: number }>('core.get_config_values', [['max_download_speed', 'max_upload_speed']]).catch(() => ({}) as Record<string, number>),
        version(),
      ]);
      const items = Object.entries(ui.torrents ?? {}).map(([hash, t]) => delugeItem(hash, t));
      return {
        version: ver,
        protocol: 'torrent' as const,
        downSpeed: ui.stats.download_rate ?? items.reduce((n, i) => n + i.downSpeed, 0),
        upSpeed: ui.stats.upload_rate ?? items.reduce((n, i) => n + i.upSpeed, 0),
        downLimit: fromKib(conf.max_download_speed ?? -1),
        upLimit: fromKib(conf.max_upload_speed ?? -1),
        paused: items.length > 0 && items.every((i) => i.state === 'paused' || i.state === 'completed'),
        freeSpace: ui.stats.free_space != null && ui.stats.free_space >= 0 ? ui.stats.free_space : undefined,
        items,
      };
    },
    async setPaused(paused) {
      // Pausing each torrent (rather than the session) shows on the Downloads page and in Deluge itself.
      await first([
        [paused ? 'core.pause_all_torrents' : 'core.resume_all_torrents', []],
        [paused ? 'core.pause_session' : 'core.resume_session', []],
      ]);
    },
    async item(id, action) {
      if (action === 'pause' || action === 'resume') {
        const verb = action === 'pause' ? 'pause' : 'resume';
        await first([
          [`core.${verb}_torrents`, [[id]]],
          [`core.${verb}_torrent`, [[id]]],
        ]);
      } else {
        const ok = await rpc<boolean>('core.remove_torrent', [id, action === 'remove-data']);
        if (ok === false) throw new UpstreamError('Deluge did not remove the torrent', undefined, service);
      }
    },
    async setLimits(down, up) {
      await rpc('core.set_config', [{ max_download_speed: toKib(down), max_upload_speed: toKib(up) }]);
    },
  };
}
