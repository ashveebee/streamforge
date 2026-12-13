import { buildUrl, requestRaw, UpstreamError } from '../../lib/http.js';
import type { ClientAdapter, ClientConfig, ItemState, ScheduleDays } from './types.js';

/*
 * Transmission RPC. Handles the X-Transmission-Session-Id handshake.
 * BiglyBT's Web Remote plugin speaks the same protocol, so it shares this adapter.
 */

const STATUS: Record<number, ItemState> = { 0: 'paused', 1: 'checking', 2: 'checking', 3: 'queued', 4: 'downloading', 5: 'queued', 6: 'seeding' };

interface Torrent {
  id: number;
  hashString: string;
  name: string;
  status: number;
  percentDone: number;
  totalSize: number;
  downloadedEver: number;
  rateDownload: number;
  rateUpload: number;
  eta: number;
  uploadRatio: number;
  addedDate: number;
  labels?: string[];
  error: number;
  errorString?: string;
}

/* `alt-speed-time-day` is a bitmask: Sunday 1, Monday 2 … Saturday 64. */
const TR_DAYS: [ScheduleDays, number][] = [
  ['every', 127],
  ['weekdays', 62],
  ['weekends', 65],
  ['sun', 1],
  ['mon', 2],
  ['tue', 4],
  ['wed', 8],
  ['thu', 16],
  ['fri', 32],
  ['sat', 64],
];
const minutesToHhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const hhmmToMinutes = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return Math.min(23, Math.max(0, h || 0)) * 60 + Math.min(59, Math.max(0, m || 0));
};

interface TrSession {
  'speed-limit-down': number;
  'speed-limit-down-enabled': boolean;
  'speed-limit-up': number;
  'speed-limit-up-enabled': boolean;
  'alt-speed-down'?: number;
  'alt-speed-up'?: number;
  'alt-speed-time-enabled'?: boolean;
  'alt-speed-time-begin'?: number;
  'alt-speed-time-end'?: number;
  'alt-speed-time-day'?: number;
  seedRatioLimited?: boolean;
  seedRatioLimit?: number;
  'idle-seeding-limit-enabled'?: boolean;
  'idle-seeding-limit'?: number;
}

interface RpcOptions {
  /** Name used in errors and logs. */
  service: string;
  /** Whether the client supports Transmission's saved speed and seeding settings. */
  settings: boolean;
}

export const transmission = (c: ClientConfig) => transmissionRpc(c, { service: 'transmission', settings: true });

/*
 * BiglyBT through its Web Remote plugin (xmwebui), which serves Transmission RPC
 * at /transmission/rpc. It doesn't implement the alternative-speed schedule or
 * idle seeding limits, so only the Downloads page controls are offered.
 */
export const biglybt = (c: ClientConfig) => transmissionRpc(c, { service: 'biglybt', settings: false });

function transmissionRpc(c: ClientConfig, opts: RpcOptions): ClientAdapter {
  const { service } = opts;
  let session = '';
  const url = buildUrl(c.url, c.url.includes('/transmission') ? '' : '/transmission/rpc').replace(/\/$/, '');
  const auth: Record<string, string> = c.username ? { Authorization: `Basic ${Buffer.from(`${c.username}:${c.password ?? ''}`).toString('base64')}` } : {};

  async function rpc<T>(method: string, args: Record<string, unknown> = {}, retry = true): Promise<T> {
    const res = await requestRaw(url, {
      method: 'POST',
      service,
      insecureTls: c.skipTlsVerify,
      headers: { ...auth, 'X-Transmission-Session-Id': session, 'Content-Type': 'application/json' },
      rawBody: JSON.stringify({ method, arguments: args }),
    });
    if (res.status === 409 && retry) {
      session = res.headers.get('x-transmission-session-id') ?? '';
      return rpc(method, args, false);
    }
    if (res.status === 401) throw new UpstreamError('Unauthorised — check the username and password', 401, service);
    if (!res.ok) throw new UpstreamError(`HTTP ${res.status}`, res.status, service);
    const body = (await res.json()) as { result: string; arguments: T };
    if (body.result !== 'success') throw new UpstreamError(body.result, undefined, service);
    return body.arguments;
  }

  type Session = { version: string; 'speed-limit-down': number; 'speed-limit-down-enabled': boolean; 'speed-limit-up': number; 'speed-limit-up-enabled': boolean; 'download-dir': string };
  const ids = (id: string) => [/^\d+$/.test(id) ? Number(id) : id];

  return {
    version: async () => (await rpc<Session>('session-get', { fields: ['version'] })).version,
    async snapshot() {
      const [s, stats, list] = await Promise.all([
        rpc<Session>('session-get'),
        rpc<{ downloadSpeed: number; uploadSpeed: number }>('session-stats'),
        rpc<{ torrents: Torrent[] }>('torrent-get', {
          fields: ['id', 'hashString', 'name', 'status', 'percentDone', 'totalSize', 'downloadedEver', 'rateDownload', 'rateUpload', 'eta', 'uploadRatio', 'addedDate', 'labels', 'error', 'errorString'],
        }),
      ]);
      const free = await rpc<{ 'size-bytes': number }>('free-space', { path: s['download-dir'] }).catch(() => undefined);
      const items = list.torrents.map((t) => ({
        id: t.hashString,
        name: t.name,
        state: t.error ? ('error' as const) : t.status === 0 && t.percentDone >= 1 ? ('completed' as const) : (STATUS[t.status] ?? ('queued' as const)),
        progress: t.percentDone,
        size: t.totalSize,
        downloaded: t.downloadedEver,
        downSpeed: t.rateDownload,
        upSpeed: t.rateUpload,
        eta: t.eta > 0 ? t.eta : undefined,
        ratio: t.uploadRatio >= 0 ? t.uploadRatio : undefined,
        category: t.labels?.[0],
        addedAt: new Date(t.addedDate * 1000).toISOString(),
        error: t.error ? t.errorString : undefined,
      }));
      return {
        version: s.version,
        protocol: 'torrent' as const,
        downSpeed: stats.downloadSpeed,
        upSpeed: stats.uploadSpeed,
        // Transmission limits are in kB/s.
        downLimit: s['speed-limit-down-enabled'] ? s['speed-limit-down'] * 1000 : undefined,
        upLimit: s['speed-limit-up-enabled'] ? s['speed-limit-up'] * 1000 : undefined,
        paused: items.length > 0 && items.every((i) => i.state === 'paused' || i.state === 'completed'),
        freeSpace: free?.['size-bytes'],
        items,
      };
    },
    setPaused: (paused) => rpc(paused ? 'torrent-stop' : 'torrent-start').then(() => undefined),
    async item(id, action) {
      if (action === 'pause') await rpc('torrent-stop', { ids: ids(id) });
      else if (action === 'resume') await rpc('torrent-start', { ids: ids(id) });
      else await rpc('torrent-remove', { ids: ids(id), 'delete-local-data': action === 'remove-data' });
    },
    settings: opts.settings ? {
      speed: {
        async get() {
          const s = await rpc<TrSession>('session-get');
          const kb = (on: boolean, v: number) => (on && v > 0 ? v * 1000 : 0);
          return {
            downLimit: kb(s['speed-limit-down-enabled'], s['speed-limit-down']),
            upLimit: kb(s['speed-limit-up-enabled'], s['speed-limit-up']),
            altDownLimit: (s['alt-speed-down'] ?? 0) * 1000,
            altUpLimit: (s['alt-speed-up'] ?? 0) * 1000,
            schedule: {
              enabled: !!s['alt-speed-time-enabled'],
              from: minutesToHhmm(s['alt-speed-time-begin'] ?? 0),
              to: minutesToHhmm(s['alt-speed-time-end'] ?? 0),
              days: TR_DAYS.find(([, v]) => v === s['alt-speed-time-day'])?.[0] ?? 'every',
            },
          };
        },
        async set(v) {
          const k = (b: number) => Math.max(1, Math.round(b / 1000));
          await rpc('session-set', {
            'speed-limit-down-enabled': v.downLimit > 0,
            'speed-limit-up-enabled': v.upLimit > 0,
            ...(v.downLimit > 0 ? { 'speed-limit-down': k(v.downLimit) } : {}),
            ...(v.upLimit > 0 ? { 'speed-limit-up': k(v.upLimit) } : {}),
            'alt-speed-down': v.altDownLimit > 0 ? k(v.altDownLimit) : 0,
            'alt-speed-up': v.altUpLimit > 0 ? k(v.altUpLimit) : 0,
            'alt-speed-time-enabled': v.schedule.enabled,
            'alt-speed-time-begin': hhmmToMinutes(v.schedule.from),
            'alt-speed-time-end': hhmmToMinutes(v.schedule.to),
            'alt-speed-time-day': TR_DAYS.find(([d]) => d === v.schedule.days)?.[1] ?? 127,
          });
        },
      },
      seeding: {
        async get() {
          const s = await rpc<TrSession>('session-get');
          return {
            ratioEnabled: !!s.seedRatioLimited,
            ratio: s.seedRatioLimit ?? 0,
            timeEnabled: !!s['idle-seeding-limit-enabled'],
            minutes: s['idle-seeding-limit'] ?? 0,
            timeMeaning: 'idle' as const,
          };
        },
        async set(v) {
          await rpc('session-set', {
            seedRatioLimited: v.ratioEnabled,
            seedRatioLimit: Math.max(0, v.ratio),
            'idle-seeding-limit-enabled': v.timeEnabled,
            'idle-seeding-limit': Math.max(1, Math.round(v.minutes)),
          });
        },
      },
    } : undefined,
    async setLimits(down, up) {
      await rpc('session-set', {
        'speed-limit-down-enabled': down > 0,
        'speed-limit-up-enabled': up > 0,
        ...(down > 0 ? { 'speed-limit-down': Math.max(1, Math.round(down / 1000)) } : {}),
        ...(up > 0 ? { 'speed-limit-up': Math.max(1, Math.round(up / 1000)) } : {}),
      });
    },
  };
}
