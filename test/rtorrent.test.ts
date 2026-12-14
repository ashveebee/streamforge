import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import { decodeResponse, encodeCall, XmlRpcFault, type XmlRpcValue } from '../server/lib/xmlrpc.js';
import { deletionPlan, rpcUrl, rtorrent, rtorrentState } from '../server/services/clients/rtorrent.js';
import type { ClientConfig } from '../server/services/clients/types.js';

/* ------------------------------ a mock rTorrent ----------------------------- */

/** Encodes a value the way rTorrent (xmlrpc-c) does: i8 for integers, bare text never. */
function enc(v: XmlRpcValue): string {
  if (typeof v === 'number') return `<value><i8>${v}</i8></value>`;
  if (typeof v === 'string') return `<value><string>${v.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</string></value>`;
  if (Array.isArray(v)) return `<value><array><data>\n${v.map(enc).join('\n')}\n</data></array></value>`;
  if (v && typeof v === 'object') return `<value><struct>${Object.entries(v).map(([k, x]) => `<member><name>${k}</name>${enc(x)}</member>`).join('')}</struct></value>`;
  return '<value><nil/></value>';
}
const reply = (v: XmlRpcValue) => `<?xml version="1.0" encoding="UTF-8"?>\n<methodResponse>\n<params>\n<param>${enc(v)}</param>\n</params>\n</methodResponse>\n`;
const fault = (code: number, msg: string) => `<?xml version="1.0"?><methodResponse><fault>${enc({ faultCode: code, faultString: msg })}</fault></methodResponse>`;

interface Torrent {
  hash: string;
  name: string;
  state: number;
  active: number;
  complete: number;
  size: number;
  done: number;
  down: number;
  up: number;
  ratio: number;
  label: string;
  message: string;
  multi: number;
  dir: string;
  files?: string[];
}

/* Parses our own requests with the decoder under test, by wrapping a methodCall as a response. */
function parseCall(xml: string): { method: string; params: XmlRpcValue[] } {
  const method = /<methodName>([^<]*)<\/methodName>/.exec(xml)![1]!;
  const params = [...xml.matchAll(/<param>([\s\S]*?)<\/param>(?=<param>|<\/params>)/g)].map((m) => decodeResponse(`<methodResponse><params><param>${m[1]}</param></params></methodResponse>`));
  return { method, params };
}

let torrents: Torrent[];
let calls: { method: string; params: XmlRpcValue[] }[];
let limits: { down: number; up: number };
let auth: string | undefined;
/** When set, the mock server wants digest auth with these credentials and issues nonces itself. */
let digestUser: { username: string; password: string; algorithm: 'MD5' | 'SHA-256'; nonce: string; staleNonces: Set<string> } | undefined;
let authHeaders: (string | undefined)[];

/** Checks a digest Authorization header the way a web server does; 'stale' when the answer is right for an expired nonce. */
function checkDigest(header: string | undefined, method: string): 'ok' | 'stale' | 'no' {
  const d = digestUser!;
  if (!header?.startsWith('Digest ')) return 'no';
  const p = Object.fromEntries([...header.slice(7).matchAll(/([\w*]+)=("(?:[^"\\]|\\.)*"|[^,\s]*)/g)].map((m) => [m[1], m[2]!.replace(/^"|"$/g, '')]));
  const h = (s: string) => createHash(d.algorithm === 'MD5' ? 'md5' : 'sha256').update(s).digest('hex');
  const ha1 = h(`${d.username}:${p.realm}:${d.password}`);
  const expected = h(`${ha1}:${p.nonce}:${p.nc}:${p.cnonce}:${p.qop}:${h(`${method}:${p.uri}`)}`);
  const username = p.username ?? (p['username*'] && decodeURIComponent(p['username*'].replace(/^UTF-8''/i, '')));
  if (username !== d.username || p.realm !== 'rt' || p.uri !== '/RPC2' || p.response !== expected || p.qop !== 'auth' || p.algorithm !== d.algorithm || p.opaque !== 'op') return 'no';
  if (d.staleNonces.has(p.nonce!)) return 'stale';
  return p.nonce === d.nonce ? 'ok' : 'no';
}

function field(t: Torrent, f: string): XmlRpcValue {
  const map: Record<string, XmlRpcValue> = {
    'd.hash=': t.hash,
    'd.name=': t.name,
    'd.state=': t.state,
    'd.is_active=': t.active,
    'd.complete=': t.complete,
    'd.hashing=': 0,
    'd.size_bytes=': t.size,
    'd.completed_bytes=': t.done,
    'd.left_bytes=': t.size - t.done,
    'd.down.rate=': t.down,
    'd.up.rate=': t.up,
    'd.ratio=': t.ratio,
    'd.custom1=': t.label,
    'd.custom=addtime': '1700000000',
    'd.timestamp.started=': 1690000000,
    'd.message=': t.message,
    'd.free_diskspace=': 500 * 1024 ** 3,
  };
  if (!(f in map)) throw new XmlRpcFault(`Command "${f}" does not exist.`, -506);
  return map[f]!;
}

function exec(method: string, params: XmlRpcValue[]): XmlRpcValue {
  calls.push({ method, params });
  const byHash = () => {
    const t = torrents.find((x) => x.hash === params[0]);
    if (!t) throw new XmlRpcFault('Could not find info-hash.', -501);
    return t;
  };
  switch (method) {
    case 'system.client_version':
      return '0.9.8';
    case 'system.multicall':
      return (params[0] as { methodName: string; params: XmlRpcValue[] }[]).map((c) => {
        try {
          return [exec(c.methodName, c.params)];
        } catch (err) {
          return { faultCode: (err as XmlRpcFault).code, faultString: (err as Error).message };
        }
      });
    case 'throttle.global_down.rate':
      return torrents.reduce((n, t) => n + t.down, 0);
    case 'throttle.global_up.rate':
      return torrents.reduce((n, t) => n + t.up, 0);
    case 'throttle.global_down.max_rate':
      return limits.down;
    case 'throttle.global_up.max_rate':
      return limits.up;
    case 'throttle.global_down.max_rate.set':
      limits.down = params[1] as number;
      return 0;
    case 'throttle.global_up.max_rate.set':
      limits.up = params[1] as number;
      return 0;
    case 'd.multicall2': {
      assert.equal(params[0], '');
      assert.equal(params[1], 'main');
      const fields = params.slice(2) as string[];
      if (fields.every((f) => /^d\.(stop|start|resume)=$/.test(f))) {
        for (const t of torrents)
          for (const f of fields) {
            if (f === 'd.stop=') t.state = 0;
            if (f === 'd.start=') t.state = 1;
            if (f === 'd.resume=' && t.state) t.active = 1;
          }
        return torrents.map(() => fields.map(() => 0));
      }
      return torrents.map((t) => fields.map((f) => field(t, f)));
    }
    case 'd.state':
      return byHash().state;
    case 'd.stop':
      byHash().state = 0;
      return 0;
    case 'd.start':
      Object.assign(byHash(), { state: 1, active: 1 });
      return 0;
    case 'd.resume':
      byHash().active = 1;
      return 0;
    case 'd.erase':
      byHash();
      torrents = torrents.filter((t) => t.hash !== params[0]);
      return 0;
    case 'd.directory':
      return byHash().dir;
    case 'd.name':
      return byHash().name;
    case 'd.is_multi_file':
      return byHash().multi;
    case 'directory.default':
      return '/downloads';
    case 'f.multicall': {
      assert.deepEqual(params.slice(1), ['', 'f.path=']);
      const t = byHash();
      return (t.files ?? [t.name]).map((f) => [f]);
    }
    case 'execute.throw.bg':
      return 0;
    default:
      throw new XmlRpcFault(`Method '${method}' not defined`, -506);
  }
}

let server: http.Server;
let base: string;
before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url !== '/RPC2') return res.writeHead(404).end('not found');
      authHeaders.push(req.headers.authorization);
      if (auth && req.headers.authorization !== auth) return res.writeHead(401).end();
      if (digestUser) {
        const result = checkDigest(req.headers.authorization, req.method!);
        if (result !== 'ok') {
          const challenge = `Digest realm="rt", nonce="${digestUser.nonce}", opaque="op", qop="auth", algorithm=${digestUser.algorithm}${result === 'stale' ? ', stale=true' : ''}`;
          return res.writeHead(401, { 'WWW-Authenticate': `Basic realm="rt", ${challenge}` }).end();
        }
      }
      const { method, params } = parseCall(body);
      res.setHeader('Content-Type', 'text/xml');
      try {
        res.end(reply(exec(method, params)));
      } catch (err) {
        res.end(fault((err as XmlRpcFault).code ?? -500, (err as Error).message));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  auth = undefined;
  digestUser = undefined;
  authHeaders = [];
  calls = [];
  limits = { down: 0, up: 1024 * 1024 };
  torrents = [
    { hash: 'AAA', name: 'Show.S01E01', state: 1, active: 1, complete: 0, size: 1000, done: 250, down: 50, up: 10, ratio: 120, label: 'tv%20shows', message: '', multi: 1, dir: '/downloads/Show.S01E01' },
    { hash: 'BBB', name: 'movie.mkv', state: 1, active: 1, complete: 1, size: 2000, done: 2000, down: 0, up: 30, ratio: 1500, label: '', message: '', multi: 0, dir: '/downloads/movies' },
    { hash: 'CCC', name: 'Broken', state: 0, active: 0, complete: 0, size: 500, done: 0, down: 0, up: 0, ratio: 0, label: '', message: 'Storage error: [File not found]', multi: 1, dir: '/downloads/Broken' },
  ];
});

const client = (extra: Partial<ClientConfig> = {}) => rtorrent({ id: 'x', type: 'rtorrent', name: 'rt', url: base, enabled: true, createdAt: '', ...extra });

/* ---------------------------------- tests ---------------------------------- */

describe('xmlrpc', () => {
  test('round-trips values through encode and decode', () => {
    const v: XmlRpcValue = ['a & <b>', 42, -7, 2 ** 40, 1.5, true, false, null, [], {}, { k: ['x', { y: 1 }] }];
    const xml = encodeCall('m', v).replace(/^.*<params>/, '<methodResponse><params>').replace(/<\/methodCall>$/, '</methodResponse>');
    // Each param decodes back to itself.
    const decoded = [...xml.matchAll(/<param>([\s\S]*?)<\/param>(?=<param>|<\/params>)/g)].map((m) => decodeResponse(`<methodResponse><params><param>${m[1]}</param></params></methodResponse>`));
    assert.deepEqual(decoded, v);
  });

  test('reads untyped values as strings and decodes entities', () => {
    assert.equal(decodeResponse('<methodResponse><params><param><value>caf&#233; &amp; co</value></param></params></methodResponse>'), 'café & co');
    assert.equal(decodeResponse('<methodResponse><params><param><value><string/></value></param></params></methodResponse>'), '');
    assert.deepEqual(decodeResponse('<methodResponse><params><param><value><array><data><value/><value>x</value></data></array></value></param></params></methodResponse>'), ['', 'x']);
    assert.equal(decodeResponse('<methodResponse><params><param><value>a&#xFFFFFFF;b</value></param></params></methodResponse>'), 'a&#xFFFFFFF;b');
  });

  test('throws faults', () => {
    assert.throws(() => decodeResponse(fault(-506, 'nope')), (e: unknown) => e instanceof XmlRpcFault && e.code === -506 && e.message === 'nope');
  });

  test('rejects things that are not XML-RPC', () => {
    assert.throws(() => decodeResponse('<html><body>login</body></html>'));
  });
});

describe('rtorrent', () => {
  test('adds /RPC2 only when the address has no path', () => {
    assert.equal(rpcUrl('http://host:8080'), 'http://host:8080/RPC2');
    assert.equal(rpcUrl('http://host/'), 'http://host/RPC2');
    assert.equal(rpcUrl('https://host/rutorrent/plugins/rpc/rpc.php'), 'https://host/rutorrent/plugins/rpc/rpc.php');
    assert.equal(rpcUrl('https://host/rpc'), 'https://host/rpc');
  });

  test('leads ruTorrent’s own page to its RPC plugin', () => {
    for (const u of ['http://h/rutorrent', 'http://h/rutorrent/', 'http://h/ruTorrent/index.html', 'http://h/apps/rutorrent/'])
      assert.match(rpcUrl(u), /\/(apps\/)?ru[tT]orrent\/plugins\/rpc\/rpc\.php$/);
  });

  test('maps states', () => {
    const s = (o: Partial<Parameters<typeof rtorrentState>[0]>) => rtorrentState({ state: 1, active: 1, complete: 0, hashing: 0, downSpeed: 0, message: '', ...o });
    assert.equal(s({ downSpeed: 5 }), 'downloading');
    assert.equal(s({}), 'stalled');
    assert.equal(s({ complete: 1 }), 'seeding');
    assert.equal(s({ active: 0 }), 'paused');
    assert.equal(s({ state: 0, complete: 1 }), 'completed');
    assert.equal(s({ hashing: 1 }), 'checking');
    assert.equal(s({ active: 0, message: 'Storage error: [disk full]' }), 'error');
    assert.equal(s({ state: 0, message: 'Storage error: [disk full]' }), 'error');
    // A message left over on a torrent that's running again isn't a failure.
    assert.equal(s({ complete: 1, message: 'Hash check on download completion found bad chunks' }), 'seeding');
    assert.equal(s({ downSpeed: 5, message: 'Tracker: [Timeout was reached]' }), 'downloading');
  });

  test('reports the version', async () => {
    assert.equal(await client().version(), '0.9.8');
  });

  test('takes a snapshot in one request', async () => {
    const snap = await client().snapshot();
    assert.equal(calls.filter((c) => c.method !== 'system.multicall').length, 6);
    assert.equal(snap.version, '0.9.8');
    assert.equal(snap.protocol, 'torrent');
    assert.equal(snap.downSpeed, 50);
    assert.equal(snap.upSpeed, 40);
    assert.equal(snap.downLimit, undefined);
    assert.equal(snap.upLimit, 1024 * 1024);
    assert.equal(snap.freeSpace, 500 * 1024 ** 3);
    assert.equal(snap.paused, false);
    const [a, b, c] = snap.items;
    assert.deepEqual(a, {
      id: 'AAA',
      name: 'Show.S01E01',
      state: 'downloading',
      progress: 0.25,
      size: 1000,
      downloaded: 250,
      downSpeed: 50,
      upSpeed: 10,
      eta: 15,
      ratio: 0.12,
      category: 'tv shows',
      addedAt: new Date(1700000000 * 1000).toISOString(),
      error: undefined,
    });
    assert.equal(b!.state, 'seeding');
    assert.equal(b!.ratio, 1.5);
    assert.equal(b!.category, undefined);
    assert.equal(c!.state, 'error');
    assert.equal(c!.error, 'Storage error: [File not found]');
  });

  test('sends basic auth and explains a refusal', async () => {
    auth = `Basic ${Buffer.from('alex:pw').toString('base64')}`;
    await assert.rejects(client().version(), /check the username and password/);
    const c = client({ username: 'alex', password: 'pw' });
    assert.equal(await c.version(), '0.9.8');
    // Once the server is known to want basic, it goes up front.
    authHeaders = [];
    assert.equal(await c.version(), '0.9.8');
    assert.deepEqual(authHeaders, [auth]);
    authHeaders = [];
    await assert.rejects(client({ username: 'alex', password: 'no' }).version(), /check the username and password/);
    assert.equal(authHeaders.length, 2);
  });

  for (const algorithm of ['MD5', 'SHA-256'] as const)
    test(`answers a ${algorithm} digest challenge, then keeps using digest`, async () => {
      digestUser = { username: 'alex', password: 'pw', algorithm, nonce: 'n1', staleNonces: new Set() };
      const c = client({ username: 'alex', password: 'pw' });
      assert.equal(await c.version(), '0.9.8');
      // Over plain HTTP the password isn't sent as basic before the server says what it wants.
      assert.equal(authHeaders[0], undefined);
      assert.match(authHeaders[1]!, /^Digest .*nc=00000001/);
      authHeaders = [];
      assert.equal(await c.version(), '0.9.8');
      // The next request goes straight out with digest, counting up on the same nonce.
      assert.equal(authHeaders.length, 1);
      assert.match(authHeaders[0]!, /^Digest .*nc=00000002/);
    });

  test('takes a new nonce when the old one expires or is forgotten', async () => {
    digestUser = { username: 'alex', password: 'pw', algorithm: 'MD5', nonce: 'n1', staleNonces: new Set() };
    const c = client({ username: 'alex', password: 'pw' });
    await c.version();
    digestUser.staleNonces.add('n1');
    digestUser.nonce = 'n2';
    authHeaders = [];
    assert.equal(await c.version(), '0.9.8');
    assert.equal(authHeaders.length, 2);
    assert.match(authHeaders[1]!, /nonce="n2".*nc=00000001/);
    // A restarted server that has forgotten the nonce, without saying it's stale.
    digestUser.staleNonces.clear();
    digestUser.nonce = 'n3';
    assert.equal(await c.version(), '0.9.8');
  });

  test('requests made at the same time share one count on the nonce', async () => {
    digestUser = { username: 'alex', password: 'pw', algorithm: 'MD5', nonce: 'n1', staleNonces: new Set() };
    const c = client({ username: 'alex', password: 'pw' });
    await Promise.all([c.version(), c.version(), c.version()]);
    const counts = authHeaders.filter(Boolean).map((h) => /nc=(\w+)/.exec(h!)![1]);
    assert.deepEqual([...counts].sort(), ['00000001', '00000002', '00000003']);
  });

  test('goes back to basic when the server stops asking for digest', async () => {
    digestUser = { username: 'alex', password: 'pw', algorithm: 'MD5', nonce: 'n1', staleNonces: new Set() };
    const c = client({ username: 'alex', password: 'pw' });
    await c.version();
    digestUser = undefined;
    auth = `Basic ${Buffer.from('alex:pw').toString('base64')}`;
    assert.equal(await c.version(), '0.9.8');
  });

  test('signs in with a username outside Latin-1', async () => {
    digestUser = { username: 'админ', password: 'pw', algorithm: 'SHA-256', nonce: 'n1', staleNonces: new Set() };
    assert.equal(await client({ username: 'админ', password: 'pw' }).version(), '0.9.8');
  });

  test('explains a digest refusal without retrying forever', async () => {
    digestUser = { username: 'alex', password: 'right', algorithm: 'SHA-256', nonce: 'n1', staleNonces: new Set() };
    const c = client({ username: 'alex', password: 'wrong' });
    await assert.rejects(c.version(), /check the username and password/);
    assert.equal(authHeaders.length, 2);
    authHeaders = [];
    await assert.rejects(c.version(), /check the username and password/);
    assert.equal(authHeaders.length, 1);
    // Without a username nothing is retried.
    authHeaders = [];
    await assert.rejects(client().version(), /check the username and password/);
    assert.equal(authHeaders.length, 1);
  });

  test('explains a wrong path', async () => {
    await assert.rejects(client({ url: `${base}/wrong` }).version(), /No XML-RPC endpoint/);
  });

  test('pauses and resumes everything', async () => {
    torrents[2]!.message = '';
    const c = client();
    await c.setPaused(true);
    assert.ok(torrents.every((t) => t.state === 0));
    assert.equal((await c.snapshot()).paused, true);
    await c.setPaused(false);
    assert.ok(torrents.every((t) => t.state === 1));
  });

  test('resume all also resumes torrents paused in ruTorrent', async () => {
    torrents[2]!.message = '';
    for (const t of torrents) Object.assign(t, { state: 1, active: 0 });
    const c = client();
    assert.equal((await c.snapshot()).paused, true);
    await c.setPaused(false);
    assert.ok(torrents.every((t) => t.state === 1 && t.active === 1));
    assert.equal((await c.snapshot()).paused, false);
  });

  test('pauses and resumes one torrent, whether stopped or paused in ruTorrent', async () => {
    const c = client();
    await c.item('AAA', 'pause');
    assert.equal(torrents[0]!.state, 0);
    await c.item('AAA', 'resume');
    assert.equal(calls.at(-1)!.method, 'd.start');
    torrents[0]!.active = 0;
    await c.item('AAA', 'resume');
    assert.equal(calls.at(-1)!.method, 'd.resume');
    assert.equal(torrents[0]!.active, 1);
  });

  test('removes a torrent and keeps its files', async () => {
    await client().item('AAA', 'remove');
    assert.deepEqual(torrents.map((t) => t.hash), ['BBB', 'CCC']);
    assert.ok(!calls.some((c) => c.method === 'execute.throw'));
  });

  test('removes a torrent with its files, in the background', async () => {
    await client().item('AAA', 'remove-data');
    await client().item('BBB', 'remove-data');
    const rm = calls.filter((c) => c.method === 'execute.throw.bg').map((c) => c.params);
    assert.deepEqual(rm, [
      ['', 'rm', '-rf', '--', '/downloads/Show.S01E01'],
      ['', 'rm', '-f', '--', '/downloads/movies/movie.mkv'],
    ]);
    assert.deepEqual(torrents.map((t) => t.hash), ['CCC']);
  });

  test('deletes only its own files from a shared folder', async () => {
    Object.assign(torrents[0]!, { dir: '/downloads/tv', files: ['Show.S01E01.mkv', 'Subs/en.srt'] });
    await client().item('AAA', 'remove-data');
    const rm = calls.filter((c) => c.method === 'execute.throw.bg').map((c) => c.params);
    assert.deepEqual(rm, [['', 'rm', '-f', '--', '/downloads/tv/Show.S01E01.mkv', '/downloads/tv/Subs/en.srt']]);
  });

  test('leaves the torrent alone when its files can’t safely be deleted', async () => {
    torrents[1]!.dir = '/';
    await assert.rejects(client().item('BBB', 'remove-data'), /Nothing was removed: “\/movie\.mkv”/);
    assert.ok(!calls.some((c) => c.method === 'execute.throw.bg' || c.method === 'd.erase' || c.method === 'd.stop'));
    assert.ok(torrents.some((t) => t.hash === 'BBB'));
  });

  test('plans deletions safely', () => {
    const base = { downloadDir: '/data', files: [] as string[] };
    assert.deepEqual(deletionPlan({ ...base, dir: '/data/Show', name: 'Show', multi: true }), { recursive: true, paths: ['/data/Show'] });
    assert.deepEqual(deletionPlan({ ...base, dir: '/data/tv', name: 'Show', multi: true, files: ['a.mkv'] }), { recursive: false, paths: ['/data/tv/a.mkv'] });
    assert.deepEqual(deletionPlan({ ...base, dir: '/data', name: 'Show', multi: true }), { unsafe: '/data' });
    assert.deepEqual(deletionPlan({ ...base, dir: '/data/tv', name: 'Show', multi: true, files: ['../x'] }), { unsafe: '/data/tv/../x' });
    assert.deepEqual(deletionPlan({ ...base, dir: '/data', name: 'movie.mkv', multi: false }), { recursive: false, paths: ['/data/movie.mkv'] });
    assert.deepEqual(deletionPlan({ ...base, dir: '/', name: 'movie.mkv', multi: false }), { unsafe: '/movie.mkv' });
    assert.deepEqual(deletionPlan({ ...base, dir: 'data', name: 'Show', multi: true }), { unsafe: 'data' });
  });

  test('sets global limits', async () => {
    await client().setLimits(2048.4, 0);
    assert.deepEqual(limits, { down: 2048, up: 0 });
  });

  test('turns faults into readable errors', async () => {
    await assert.rejects(client().item('ZZZ', 'pause'), /rTorrent: Could not find info-hash/);
  });
});
