import { digestAuthorization, digestChallenge, newCnonce, type DigestChallenge } from '../../lib/digestAuth.js';
import { requestRaw, UpstreamError } from '../../lib/http.js';
import { decodeResponse, encodeCall, XmlRpcFault, type XmlRpcValue } from '../../lib/xmlrpc.js';
import type { ClientAdapter, ClientConfig, ClientItem, ItemState } from './types.js';

/*
 * rTorrent over XML-RPC (rTorrent 0.9.6 or later). Reached either through the
 * web server that fronts rTorrent's SCGI socket (usually at /RPC2) or through
 * ruTorrent's RPC plugin (…/rutorrent/plugins/rpc/rpc.php, which ruTorrent's own
 * address also leads to). An address with no path gets /RPC2. Signs in when a
 * username is given: with HTTP basic auth, or digest auth once the web server
 * asks for it.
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

/*
 * `d.message` also carries tracker replies, which are often passing (timeouts,
 * retries), and rTorrent can leave an old message in place once the problem is
 * gone. A torrent is only failed when the message isn't a tracker one and
 * rTorrent has stopped or paused it, which it does on a storage error.
 */
const failed = (r: { state: number; active: number; message: string }) => !!r.message && !/^Tracker:/i.test(r.message) && (!r.state || !r.active);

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
  if (failed(r)) return 'error';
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
    error: failed({ state, active, message }) ? message : undefined,
  };
}

/**
 * The XML-RPC endpoint: /RPC2 when the address has no path, ruTorrent's RPC
 * plugin when it's ruTorrent's own page, else the address as given.
 */
export function rpcUrl(url: string) {
  const u = new URL(url);
  if (u.pathname === '' || u.pathname === '/') u.pathname = '/RPC2';
  else if (/\/rutorrent(\/|\/index\.html)?$/i.test(u.pathname)) u.pathname = u.pathname.replace(/(\/index\.html|\/)?$/i, '/plugins/rpc/rpc.php');
  return u.toString();
}

const trim = (p: string) => p.replace(/\/+$/, '');

/** An absolute path, without `..`, at least two levels deep and not rTorrent's download folder itself. */
export function safeToDelete(path: string, downloadDir: string) {
  const parts = path.split('/').filter(Boolean);
  return path.startsWith('/') && !parts.includes('..') && !parts.includes('.') && parts.length >= 2 && trim(path) !== trim(downloadDir);
}

/**
 * What to delete for a torrent, worked out before anything is removed.
 * A multi-file torrent in its own folder (named after the torrent) loses the
 * whole folder; one whose files sit straight in a shared folder (ruTorrent's
 * "don't add torrent's name to path") loses only its own files, so the
 * folder and everything else in it stay.
 */
export function deletionPlan(t: { dir: string; name: string; multi: boolean; files: string[]; downloadDir: string }): { recursive: boolean; paths: string[] } | { unsafe: string } {
  const dir = trim(t.dir);
  if (!t.multi) {
    const path = `${dir}/${t.name}`;
    return t.name && !t.name.includes('/') && safeToDelete(path, t.downloadDir) ? { recursive: false, paths: [path] } : { unsafe: path };
  }
  const ownFolder = dir.split('/').at(-1) === t.name;
  if (ownFolder) return safeToDelete(dir, t.downloadDir) ? { recursive: true, paths: [dir] } : { unsafe: dir };
  if (!t.files.length) return { unsafe: dir };
  const paths = t.files.map((f) => `${dir}/${f.replace(/^\/+/, '')}`);
  const bad = paths.find((p) => !safeToDelete(p, t.downloadDir));
  return bad ? { unsafe: bad } : { recursive: false, paths };
}

export function rtorrent(c: ClientConfig): ClientAdapter {
  const url = rpcUrl(c.url);
  const basic = c.username ? `Basic ${Buffer.from(`${c.username}:${c.password ?? ''}`).toString('base64')}` : undefined;
  /*
   * How to sign in. Basic goes up front over HTTPS, as it always has; over
   * plain HTTP it waits until the server is known to want it, so a server
   * that asks for digest never sees the password itself. Once the server sends
   * a digest challenge every request answers it, counting up on its nonce.
   */
  let basicKnown = new URL(url).protocol === 'https:';
  let digest: { challenge: DigestChallenge; nc: number; cnonce: string } | undefined;
  const uri = (() => {
    const u = new URL(url);
    return u.pathname + u.search;
  })();

  async function post(body: string) {
    let sent: { scheme: 'none' | 'basic' } | { scheme: 'digest'; nonce: string } = { scheme: 'none' };
    let authorization: string | undefined;
    if (c.username && digest) {
      digest.nc += 1;
      authorization = digestAuthorization(digest.challenge, { method: 'POST', uri, username: c.username, password: c.password ?? '', nc: digest.nc, cnonce: digest.cnonce });
      sent = { scheme: 'digest', nonce: digest.challenge.nonce };
    } else if (basic && basicKnown) {
      authorization = basic;
      sent = { scheme: 'basic' };
    }
    const res = await requestRaw(url, {
      method: 'POST',
      service: 'rtorrent',
      insecureTls: c.skipTlsVerify,
      headers: { ...(authorization ? { Authorization: authorization } : {}), 'Content-Type': 'text/xml', Accept: 'text/xml' },
      rawBody: body,
    });
    return { res, sent };
  }

  async function call<T extends XmlRpcValue>(method: string, ...params: XmlRpcValue[]): Promise<T> {
    const body = encodeCall(method, params);
    let { res, sent } = await post(body);
    /*
     * Answer a 401 with what the server asks for: a digest challenge (its
     * first, a new nonce after one expired and is marked stale, or after the
     * server forgot ours in a restart), or else basic. After one retry only a
     * stale nonce is worth another, so wrong credentials still fail.
     */
    for (let tries = 0; res.status === 401 && c.username && tries < 2; tries++) {
      const challenge = digestChallenge(res.headers.get('www-authenticate'));
      if (challenge) {
        if (tries > 0 && !challenge.stale) break;
        // The nonce just sent, refused and not stale: the credentials are wrong.
        if (sent.scheme === 'digest' && sent.nonce === challenge.nonce && !challenge.stale) break;
        // Requests made at the same time share one count on a nonce, so it isn't reset when another request already took it.
        if (digest?.challenge.nonce !== challenge.nonce) digest = { challenge, nc: 0, cnonce: newCnonce() };
      } else {
        // No digest on offer (or no longer): basic, once.
        if (sent.scheme === 'basic') break;
        digest = undefined;
        basicKnown = true;
      }
      await res.body?.cancel().catch(() => undefined);
      ({ res, sent } = await post(body));
    }
    if (!res.ok) await res.body?.cancel().catch(() => undefined);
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
      // d.start alone leaves torrents paused in ruTorrent (started but inactive) paused; d.resume picks those up.
      await call('d.multicall2', '', 'main', ...(paused ? ['d.stop='] : ['d.start=', 'd.resume=']));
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
      // rTorrent can't delete files itself: work out what to delete first, and only remove the torrent once that's known to be safe.
      const [dir, name, multi, base, files] = await multicall([
        { method: 'd.directory', params: [id] },
        { method: 'd.name', params: [id] },
        { method: 'd.is_multi_file', params: [id] },
        { method: 'directory.default', params: [] },
        { method: 'f.multicall', params: [id, '', 'f.path='] },
      ]);
      const plan = deletionPlan({
        dir: String(dir),
        name: String(name),
        multi: !!Number(multi),
        files: ((files as string[][]) ?? []).map((f) => String(f[0] ?? '')),
        downloadDir: String(base),
      });
      if ('unsafe' in plan) throw new UpstreamError(`Nothing was removed: “${plan.unsafe}” doesn’t look safe to delete. Remove the torrent without its files instead.`, undefined, 'rtorrent');
      await call('d.stop', id).catch(() => undefined);
      await call('d.erase', id);
      // In the background, so rTorrent keeps answering while a large download is deleted.
      for (let i = 0; i < plan.paths.length; i += 100) {
        await call('execute.throw.bg', '', 'rm', plan.recursive ? '-rf' : '-f', '--', ...plan.paths.slice(i, i + 100)).catch((err: Error) => {
          throw new UpstreamError(`Removed the torrent but couldn’t delete its files: ${err.message}`, undefined, 'rtorrent');
        });
      }
    },
    async setLimits(down, up) {
      await call('throttle.global_down.max_rate.set', '', Math.max(0, Math.round(down)));
      await call('throttle.global_up.max_rate.set', '', Math.max(0, Math.round(up)));
    },
  };
}
