import { requestRaw, UpstreamError } from '../../lib/http.js';
import { decodeResponse, encodeCall, XmlRpcFault, type XmlRpcValue } from '../../lib/xmlrpc.js';
import type { ClientAdapter, ClientConfig, ClientItem, ItemState } from './types.js';

/*
 * rTorrent over XML-RPC (rTorrent 0.9.6 or later). Reached either through the
 * web server that fronts rTorrent's SCGI socket (usually at /RPC2) or through
 * ruTorrent's RPC plugin (…/rutorrent/plugins/rpc/rpc.php). An address with no
 * path gets /RPC2. Signs in with HTTP basic auth when a username is given.
 *
 * rTorrent has no global pause, so pausing the client stops every torrent.
 * Categories are ruTorrent labels (d.custom1).
 */

/** The fields asked for each torrent, in order. */
const FIELDS = [
  'd.hash=',
  'd.name=',
  'd.state=',
  'd.is_active=',
  'd.complete=',
  'd.hashing=',
  'd.size_bytes=',
  'd.completed_bytes=',
  'd.left_bytes=',
  'd.down.rate=',
  'd.up.rate=',
  'd.ratio=',
  'd.custom1=',
  'd.custom=addtime',
  'd.timestamp.started=',
  'd.message=',
  'd.free_diskspace=',
] as const;

type Row = [string, string, number, number, number, number, number, number, number, number, number, number, string, string, number, string, number];

/* `d.message` also carries tracker replies, which are often passing (timeouts, retries), so those aren't treated as errors. */
const isError = (message: string) => !!message && !/^Tracker:/i.test(message);

/** ruTorrent stores labels URL-encoded. */
function label(raw: string) {
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw) || undefined;
  } catch {
    return raw;
  }
}

export function rtorrentState(r: { state: number; active: number; complete: number; hashing: number; downSpeed: number; message: string }): ItemState {
  if (r.hashing) return 'checking';
  if (isError(r.message)) return 'error';
  if (!r.state || !r.active) return r.complete ? 'completed' : 'paused';
  if (r.complete) return 'seeding';
  return r.downSpeed > 0 ? 'downloading' : 'stalled';
}

export function toItem(row: Row): ClientItem {
  const [hash, name, state, active, complete, hashing, size, done, left, down, up, ratio, custom1, addtime, started, message] = row;
  const added = Number(addtime) || started;
  return {
    id: hash,
    name: name || hash,
    state: rtorrentState({ state, active, complete, hashing, downSpeed: down, message }),
    progress: size > 0 ? Math.min(1, done / size) : complete ? 1 : 0,
    size,
    downloaded: done,
    downSpeed: down,
    upSpeed: up,
    eta: down > 0 && left > 0 ? Math.round(left / down) : undefined,
    // rTorrent reports the ratio in thousandths.
    ratio: ratio / 1000,
    category: label(custom1),
    addedAt: added > 0 ? new Date(added * 1000).toISOString() : undefined,
    error: isError(message) ? message : undefined,
  };
}

/** The XML-RPC endpoint: the address as given, or /RPC2 when it has no path. */
export function rpcUrl(url: string) {
  const u = new URL(url);
  if (u.pathname === '' || u.pathname === '/') u.pathname = '/RPC2';
  return u.toString();
}

export function rtorrent(c: ClientConfig): ClientAdapter {
  const url = rpcUrl(c.url);
  const auth: Record<string, string> = c.username ? { Authorization: `Basic ${Buffer.from(`${c.username}:${c.password ?? ''}`).toString('base64')}` } : {};

  async function call<T extends XmlRpcValue>(method: string, ...params: XmlRpcValue[]): Promise<T> {
    const res = await requestRaw(url, {
      method: 'POST',
      service: 'rtorrent',
      headers: { ...auth, 'Content-Type': 'text/xml', Accept: 'text/xml' },
      rawBody: encodeCall(method, params),
    });
    if (res.status === 401 || res.status === 403) throw new UpstreamError('Unauthorised — check the username and password', res.status, 'rtorrent');
    if (res.status === 404) throw new UpstreamError('No XML-RPC endpoint at this address — use the /RPC2 address, or ruTorrent’s plugins/rpc/rpc.php', 404, 'rtorrent');
    if (!res.ok) throw new UpstreamError(`HTTP ${res.status}`, res.status, 'rtorrent');
    const text = await res.text();
    try {
      return decodeResponse(text) as T;
    } catch (err) {
      if (err instanceof XmlRpcFault) throw new UpstreamError(`rTorrent: ${err.message}`, undefined, 'rtorrent');
      throw new UpstreamError('rTorrent returned something other than XML-RPC — check the address', res.status, 'rtorrent');
    }
  }

  /** Several calls in one request; a failed call throws. */
  async function multicall(calls: { method: string; params: XmlRpcValue[] }[]) {
    const out = await call<XmlRpcValue[]>('system.multicall', calls.map((x) => ({ methodName: x.method, params: x.params })));
    return out.map((r) => {
      if (!Array.isArray(r)) {
        const f = r as { faultString?: string } | null;
        throw new UpstreamError(`rTorrent: ${f?.faultString ?? 'call failed'}`, undefined, 'rtorrent');
      }
      return r[0]!;
    });
  }

  return {
    version: () => call<string>('system.client_version'),
    async snapshot() {
      const [version, down, up, downLimit, upLimit, rows] = await multicall([
        { method: 'system.client_version', params: [] },
        { method: 'throttle.global_down.rate', params: [] },
        { method: 'throttle.global_up.rate', params: [] },
        { method: 'throttle.global_down.max_rate', params: [] },
        { method: 'throttle.global_up.max_rate', params: [] },
        { method: 'd.multicall2', params: ['', 'main', ...FIELDS] },
      ]);
      const list = (rows as Row[]) ?? [];
      const items = list.map(toItem);
      return {
        version: String(version),
        protocol: 'torrent' as const,
        downSpeed: Number(down) || 0,
        upSpeed: Number(up) || 0,
        downLimit: Number(downLimit) || undefined,
        upLimit: Number(upLimit) || undefined,
        paused: items.length > 0 && items.every((i) => i.state === 'paused' || i.state === 'completed'),
        // rTorrent only reports free space per download; the first one's disk stands for the rest.
        freeSpace: list.length ? Number(list[0]![16]) || undefined : undefined,
        items,
      };
    },
    async setPaused(paused) {
      await call('d.multicall2', '', 'main', paused ? 'd.stop=' : 'd.start=');
    },
    async item(id, action) {
      if (action === 'pause') {
        await call('d.stop', id);
        return;
      }
      if (action === 'resume') {
        // Started-but-paused torrents (paused in ruTorrent) need d.resume; stopped ones need d.start.
        const state = Number(await call('d.state', id));
        await call(state ? 'd.resume' : 'd.start', id);
        return;
      }
      if (action === 'remove') {
        await call('d.erase', id);
        return;
      }
      // rTorrent can't delete files itself, so find where they are, remove the torrent, then delete them.
      const [dir, name, multi, base] = await multicall([
        { method: 'd.directory', params: [id] },
        { method: 'd.name', params: [id] },
        { method: 'd.is_multi_file', params: [id] },
        { method: 'directory.default', params: [] },
      ]);
      const path = Number(multi) ? String(dir) : `${String(dir).replace(/\/+$/, '')}/${String(name)}`;
      const unsafe = !path.startsWith('/') || path.replace(/\/+$/, '') === String(base).replace(/\/+$/, '') || path.split('/').filter(Boolean).length < 2 || path.split('/').includes('..');
      await call('d.stop', id).catch(() => undefined);
      await call('d.erase', id);
      if (unsafe) throw new UpstreamError(`Removed the torrent but left its files: “${path}” doesn’t look safe to delete`, undefined, 'rtorrent');
      await call('execute.throw', '', 'rm', '-rf', '--', path).catch((err: Error) => {
        throw new UpstreamError(`Removed the torrent but couldn’t delete its files: ${err.message}`, undefined, 'rtorrent');
      });
    },
    async setLimits(down, up) {
      await call('throttle.global_down.max_rate.set', '', Math.max(0, Math.round(down)));
      await call('throttle.global_up.max_rate.set', '', Math.max(0, Math.round(up)));
    },
  };
}
