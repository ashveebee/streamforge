import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { cache } from '../server/lib/cache.js';
import { saveSettings } from '../server/settings.js';
import { appProbe, extraOverview, summariseTdarr, tdarrQueueFiles } from '../server/services/extraApps.js';

/* One mock server answers for all the apps; each request records its auth. */

let seen: { path: string; query?: string; headers: http.IncomingHttpHeaders; body?: unknown }[] = [];
let whisparrV3 = false;
let absAdmin = true;
let subsonicNowPlaying = true;
let subsonicType = 'aurral';
let aurralQueueOk = true;

const routes: Record<string, (body: unknown) => unknown> = {
  // Whisparr
  'GET /whisparr/api/v3/system/status': () => ({ version: '3.0.0.1' }),
  'GET /whisparr/api/v3/health': () => [{ type: 'warning', message: 'Indexer down', source: 'IndexerStatusCheck' }],
  'GET /whisparr/api/v3/movie': () => (whisparrV3 ? undefined : [
    { monitored: true, hasFile: true, sizeOnDisk: 100 },
    { monitored: true, hasFile: false, isAvailable: true },
    { monitored: false, hasFile: false },
  ]),
  'GET /whisparr/api/v3/series': () => [{ monitored: true, statistics: { episodeFileCount: 4, episodeCount: 10, sizeOnDisk: 50 } }],
  'GET /whisparr/api/v3/queue': () => ({ totalRecords: 1, records: [{ title: 'A', status: 'downloading', size: 100, sizeleft: 25, timeleft: '00:01:00' }] }),
  // Tdarr
  'GET /tdarr/api/v2/status': () => ({ status: 'good', version: '2.45.01' }),
  'GET /tdarr/api/v2/get-nodes': () => ({ n1: { _id: 'n1', nodeName: 'Tower', workers: { w1: { file: '/media/tv/Show/S01E01.mkv', percentage: 50, workerType: 'transcodegpu' } } } }),
  'POST /tdarr/api/v2/scan-files': () => 'OK',
  'POST /tdarr/api/v2/cruddb': (b) => (b as { data: { collection: string } }).data.collection === 'LibrarySettingsJSONDB' ? [{ _id: 'tv', folder: '/media/tv' }, { _id: 'tv4k', folder: '/media/tv/4k' }] : ({ totalFileCount: 10, totalTranscodeCount: 3, sizeDiff: 1, table1Count: 2, table2Count: 5, table3Count: 1 }),
  // Unmanic
  'GET /unmanic/unmanic/api/v2/version/read': () => ({ version: '0.3.0' }),
  'GET /unmanic/unmanic/api/v2/workers/status': () => ({ workers_status: [{ id: 'W0', name: 'Worker-1', idle: false, paused: false, current_file: '/m/a.mkv', subprocess: { percent: '40' } }, { id: 'W1', name: 'Worker-2', idle: true, paused: false, subprocess: { percent: '' } }] }),
  'POST /unmanic/unmanic/api/v2/pending/tasks': () => ({ recordsTotal: 2, results: [{ id: 1, abspath: '/m/b.mkv', status: 'pending' }] }),
  'POST /unmanic/unmanic/api/v2/history/tasks': () => ({ recordsTotal: 3, successCount: 2, failedCount: 1, results: [{ id: 9, task_label: 'c.mkv', task_success: false, finish_time: 1_700_000_000 }] }),
  // Audiobookshelf
  'GET /abs/status': () => ({ isInit: true, serverVersion: '2.30.0' }),
  'GET /abs/api/libraries': () => ({ libraries: [{ id: 'L1', name: 'Books', mediaType: 'book' }] }),
  'GET /abs/api/libraries/L1/stats': () => ({ totalItems: 12, totalAuthors: 5, totalDuration: 7200, totalSize: 999 }),
  'GET /abs/api/users/online': () => (absAdmin ? { openSessions: [{ id: 's', displayTitle: 'Dune', displayAuthor: 'Herbert', currentTime: 30, duration: 120, user: { username: 'sam' }, deviceInfo: { clientName: 'Android' } }] } : 'forbidden'),
  // autobrr
  'GET /autobrr/api/config': () => ({ version: '1.68.0' }),
  'GET /autobrr/api/irc': () => [{ name: 'Net', enabled: true, connected: true, healthy: false, connection_errors: ['timeout'], channels: [{ name: '#a', enabled: true }] }],
  'GET /autobrr/api/release/stats': () => ({ total_count: 100, filtered_count: 10, filter_rejected_count: 90, push_approved_count: 7, push_rejected_count: 2, push_error_count: 1 }),
  'GET /autobrr/api/release': () => ({ data: [{ id: 1, torrent_name: 'X', filter: 'TV', indexer: { name: 'Idx' }, timestamp: '2026-12-01T00:00:00Z', action_status: [{ status: 'PUSH_APPROVED' }] }] }),
  'GET /autobrr/api/filters': () => [{ id: 1, name: 'TV', enabled: true }, { id: 2, name: 'Old', enabled: false }],
  // OpenSubsonic: the method is in the path, sign-in in the query
  'GET /rest/ping.view': () => ({ 'subsonic-response': { status: 'ok', version: '1.16.1', type: subsonicType, serverVersion: '3.4.0' } }),
  'GET /rest/getAlbumList2.view': () => ({ 'subsonic-response': { status: 'ok', version: '1.16.1', albumList2: { album: [{ id: 'a1', songCount: 12, duration: 3600 }, { id: 'a2', songCount: 8, duration: 1800 }] } } }),
  'GET /rest/getIndexes.view': () => ({ 'subsonic-response': { status: 'ok', version: '1.16.1', indexes: { index: [{ name: 'A', artist: [{ id: 'ar1', name: 'Ada' }, { id: 'ar2', name: 'Bo' }] }, { name: 'C', artist: [{ id: 'ar3', name: 'Cy' }] }] } } }),
  'GET /rest/getPlaylists.view': () => ({ 'subsonic-response': { status: 'ok', version: '1.16.1', playlists: { playlist: [{ id: 'p1', name: 'Road' }, { id: 'p2', name: 'Workout' }] } } }),
  'GET /rest/getNowPlaying.view': () => (subsonicNowPlaying ? { 'subsonic-response': { status: 'ok', version: '1.16.1', nowPlaying: { entry: [{ id: 't1', title: 'Cardigan Weather', artist: 'Mara Ellis', album: 'Northbound', username: 'sam', minutesAgo: 2 }, { id: 't2', title: 'Slow Signal', artist: 'Pia Lund', username: 'robin', minutesAgo: 0 }] } } } : { 'subsonic-response': { status: 'failed', error: { code: 10, message: 'not implemented' } } }),
  // Aurral's private queue surface (only an Aurral server, keyed, ever sees it).
  'GET /api/requests/page': () => (aurralQueueOk ? {
    view: 'queue',
    total: 5,
    items: [
      { id: 'q1', title: 'Cardigan Weather', artistName: 'Mara Ellis', albumName: 'Northbound', status: 'processing', statusLabel: 'Downloading', progressLabel: '64%', cause: { kind: 'playlist', name: 'Road Trip' } },
      { id: 'q4', title: 'Lanterns Over Kell', artistName: 'J. Okafor', status: 'blocked', statusLabel: 'Needs review', canReview: true, cause: { kind: 'playlist', name: 'Road Trip' } },
      { id: 'q5', title: 'Signal Fire', artistName: 'K. Mensah', status: 'failed', statusLabel: 'Failed', error: 'No usable source found', cause: { kind: 'playlist', name: null } },
    ],
    filters: [
      { id: 'downloading', label: 'Downloading', count: 1 },
      { id: 'review', label: 'Review', count: 1 },
      { id: 'failed', label: 'Failed', count: 1 },
    ],
  } : undefined),
};

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d: Buffer) => (raw += d));
  req.on('end', () => {
    const [path, query] = req.url!.split('?');
    const body = raw ? JSON.parse(raw) : undefined;
    seen.push({ path: path!, query, headers: req.headers, body });
    const fn = routes[`${req.method} ${path}`];
    const out = fn?.(body);
    if (!fn || out === undefined) return void res.writeHead(404).end();
    if (out === 'forbidden') return void res.writeHead(403).end();
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out));
  });
});

let base = '';
before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  saveSettings('whisparr', { url: `${base}/whisparr`, apiKey: 'wk' });
  saveSettings('tdarr', { url: `${base}/tdarr` });
  saveSettings('unmanic', { url: `${base}/unmanic` });
  saveSettings('audiobookshelf', { url: `${base}/abs`, apiKey: 'ak' });
  saveSettings('autobrr', { url: `${base}/autobrr`, apiKey: 'bk' });
  saveSettings('opensubsonic', { url: base, apiKey: 'ak', serverName: 'Homelab Music' });
});
after(() => server.close());

const fresh = () => {
  cache.delete('');
  seen = [];
};

describe('health probes', () => {
  test('Whisparr probes like an *arr with its key', async () => {
    fresh();
    const r = await appProbe('whisparr')!();
    assert.equal(r.version, '3.0.0.1');
    assert.equal(r.issues[0]?.message, 'Indexer down');
    assert.equal(seen[0]?.headers['x-api-key'], 'wk');
  });

  test('Tdarr without a key sends none', async () => {
    fresh();
    const r = await appProbe('tdarr')!();
    assert.equal(r.version, '2.45.01');
    assert.deepEqual(r.issues, []);
    assert.equal(seen[0]?.headers['x-api-key'], undefined);
  });

  test('a connection test uses the candidate settings', async () => {
    fresh();
    const r = await appProbe('autobrr', { url: `${base}/autobrr`, apiKey: 'other' })!();
    assert.equal(r.version, '1.68.0');
    assert.match(r.issues[0]!.message, /Net isn’t healthy: timeout/);
    assert.equal(seen[0]?.headers['x-api-token'], 'other');
  });

  test('Audiobookshelf checks the key with a library call', async () => {
    fresh();
    const r = await appProbe('audiobookshelf')!();
    assert.equal(r.version, '2.30.0');
    assert.deepEqual(seen.map((s) => s.path), ['/abs/status', '/abs/api/libraries']);
    assert.equal(seen[1]?.headers.authorization, 'Bearer ak');
  });

  test('Unmanic reads its version', async () => {
    fresh();
    assert.equal((await appProbe('unmanic')!()).version, '0.3.0');
  });

  test('OpenSubsonic signs in with the API key alone', async () => {
    fresh();
    const r = await appProbe('opensubsonic')!();
    assert.equal(r.version, '3.4.0');
    assert.equal(seen[0]?.path, '/rest/ping.view');
    const q = new URLSearchParams(seen[0]?.query);
    assert.equal(q.get('apiKey'), 'ak');
    for (const p of ['u', 'p', 't', 's']) assert.equal(q.get(p), null, p);
  });
});

describe('overviews', () => {
  test('Whisparr v2 counts movies', async () => {
    fresh();
    whisparrV3 = false;
    const d = await extraOverview('whisparr');
    assert.equal(d.kind, 'whisparr');
    assert.equal(d.kind === 'whisparr' && d.flavour, 'movies');
    assert.deepEqual(d.kind === 'whisparr' && d.stats, { items: 3, monitored: 2, downloaded: 1, missing: 1, sizeOnDisk: 100 });
    assert.equal(d.kind === 'whisparr' && d.queue.items[0]?.progress, 0.75);
  });

  test('Whisparr v3 falls back to sites and scenes', async () => {
    fresh();
    whisparrV3 = true;
    const d = await extraOverview('whisparr');
    assert.equal(d.kind === 'whisparr' && d.flavour, 'sites');
    assert.deepEqual(d.kind === 'whisparr' && d.stats, { items: 1, monitored: 1, downloaded: 4, missing: 6, sizeOnDisk: 50 });
  });

  test('Tdarr: workers, file names and statistics', async () => {
    fresh();
    const d = await extraOverview('tdarr');
    assert.ok(d.kind === 'tdarr');
    assert.deepEqual(d.workers[0], { node: 'Tower', file: 'S01E01.mkv', type: 'transcodegpu', progress: 0.5, status: undefined, eta: undefined });
    assert.equal(d.stats.savedBytes, 1024 ** 3);
    assert.equal(d.stats.queued, 2);
    assert.equal(d.stats.errors, 1);
    assert.deepEqual((seen.find((s) => s.path === '/tdarr/api/v2/cruddb')?.body as { data: { collection: string } }).data.collection, 'StatisticsJSONDB');
  });

  test('Tdarr queues files in the library whose folder holds them', async () => {
    fresh();
    const r = await tdarrQueueFiles(['/media/tv/Show/a.mkv', '/media/tv/4k/Show/b.mkv', '/elsewhere/c.mkv']);
    assert.deepEqual(r, { queued: 2, unmatched: ['/elsewhere/c.mkv'] });
    const scans = seen.filter((x) => x.path === '/tdarr/api/v2/scan-files').map((x) => (x.body as { data: { scanConfig: { dbID: string; arrayOrPath: string[] } } }).data.scanConfig);
    assert.deepEqual(scans.map((c) => [c.dbID, c.arrayOrPath]), [['tv', ['/media/tv/Show/a.mkv']], ['tv4k', ['/media/tv/4k/Show/b.mkv']]]);
  });

  test('Tdarr summary copes with empty answers', () => {
    const d = summariseTdarr({}, {});
    assert.deepEqual(d.workers, []);
    assert.equal(d.stats.files, 0);
  });

  test('Unmanic: busy and idle workers, pending and history', async () => {
    fresh();
    const d = await extraOverview('unmanic');
    assert.ok(d.kind === 'unmanic');
    assert.equal(d.workers[0]?.progress, 0.4);
    assert.equal(d.workers[0]?.file, 'a.mkv');
    assert.equal(d.workers[1]?.progress, undefined);
    assert.equal(d.pending.items[0]?.file, 'b.mkv');
    assert.equal(d.history.failed, 1);
    assert.equal(d.history.items[0]?.at, new Date(1_700_000_000_000).toISOString());
  });

  test('Audiobookshelf: library stats and listeners; no admin key leaves the list empty', async () => {
    fresh();
    absAdmin = true;
    let d = await extraOverview('audiobookshelf');
    assert.ok(d.kind === 'audiobookshelf');
    assert.deepEqual(d.libraries[0], { id: 'L1', name: 'Books', type: 'book', items: 12, authors: 5, hours: 2, size: 999 });
    assert.deepEqual(d.listening[0], { id: 's', title: 'Dune', author: 'Herbert', user: 'sam', device: 'Android', progress: 0.25 });
    fresh();
    absAdmin = false;
    d = await extraOverview('audiobookshelf');
    assert.ok(d.kind === 'audiobookshelf');
    assert.deepEqual(d.listening, []);
  });

  test('autobrr: stats, networks, filters and release status', async () => {
    fresh();
    const d = await extraOverview('autobrr');
    assert.ok(d.kind === 'autobrr');
    assert.equal(d.stats.approved, 7);
    assert.deepEqual(d.networks[0], { name: 'Net', enabled: true, healthy: false, channels: 1 });
    assert.deepEqual(d.filters, { total: 2, enabled: 1 });
    assert.equal(d.releases[0]?.status, 'approved');
    assert.equal(d.releases[0]?.indexer, 'Idx');
  });

  test('OpenSubsonic: library counts, the server label and what is playing', async () => {
    fresh();
    const d = await extraOverview('opensubsonic');
    assert.ok(d.kind === 'opensubsonic');
    assert.equal(d.serverName, 'Homelab Music');
    assert.deepEqual(d.stats, { artists: 3, albums: 2, songs: 20, playlists: 2, hours: 2 });
    assert.deepEqual(d.playing[0], { id: 'sam:t1', title: 'Cardigan Weather', artist: 'Mara Ellis', album: 'Northbound', user: 'sam', minutesAgo: 2 });
    assert.equal(d.playing[1]?.minutesAgo, 0);
  });

  test('OpenSubsonic with a username signs in with u and p, not the key', async () => {
    fresh();
    saveSettings('opensubsonic', { url: base, apiKey: 'pw', username: 'sam' });
    const r = await appProbe('opensubsonic')!();
    assert.equal(r.version, '3.4.0');
    const q = new URLSearchParams(seen[0]?.query);
    assert.equal(q.get('u'), 'sam');
    assert.equal(q.get('p'), 'pw');
    assert.equal(q.get('apiKey'), null);
    saveSettings('opensubsonic', { url: base, apiKey: 'ak', serverName: 'Homelab Music' });
  });

  test('OpenSubsonic degrades when the server refuses a call', async () => {
    fresh();
    subsonicNowPlaying = false;
    const d = await extraOverview('opensubsonic');
    subsonicNowPlaying = true;
    assert.ok(d.kind === 'opensubsonic');
    assert.deepEqual(d.playing, []);
    assert.equal(d.stats.albums, 2);
  });

  test('OpenSubsonic shows the Aurral queue read-only when the server is Aurral', async () => {
    fresh();
    const d = await extraOverview('opensubsonic');
    assert.ok(d.kind === 'opensubsonic');
    assert.ok(d.activity);
    assert.equal(d.activity.total, 5);
    assert.deepEqual(d.activity.counts.map((c) => c.id), ['downloading', 'review', 'failed']);
    assert.equal(d.activity.items[0]?.title, 'Cardigan Weather');
    assert.equal(d.activity.items[1]?.status, 'blocked');
    assert.equal(d.activity.items[2]?.error, 'No usable source found');
    const call = seen.find((s) => s.path === '/api/requests/page');
    assert.ok(call);
    assert.equal(call.headers['x-api-key'], 'ak');
    const q = new URLSearchParams(call.query);
    assert.equal(q.get('view'), 'queue');
    assert.equal(q.get('limit'), '50');
  });

  test('OpenSubsonic never reads the queue in username mode or from a non-Aurral server', async () => {
    fresh();
    saveSettings('opensubsonic', { url: base, apiKey: 'pw', username: 'sam' });
    const a = await extraOverview('opensubsonic');
    assert.ok(a.kind === 'opensubsonic');
    assert.equal(a.activity, undefined);
    assert.equal(seen.some((s) => s.path === '/api/requests/page'), false);
    saveSettings('opensubsonic', { url: base, apiKey: 'ak', serverName: 'Homelab Music' });
    subsonicType = 'navidrome';
    fresh();
    const b = await extraOverview('opensubsonic');
    assert.ok(b.kind === 'opensubsonic');
    assert.equal(b.activity, undefined);
    assert.equal(seen.some((s) => s.path === '/api/requests/page'), false);
    subsonicType = 'aurral';
  });

  test('OpenSubsonic hides the queue silently when the server refuses it', async () => {
    fresh();
    aurralQueueOk = false;
    const d = await extraOverview('opensubsonic');
    aurralQueueOk = true;
    assert.ok(d.kind === 'opensubsonic');
    assert.equal(d.activity, undefined);
    assert.equal(d.stats.albums, 2);
  });

  test('OpenSubsonic honours the extended-info switch', async () => {
    fresh();
    saveSettings('opensubsonic', { url: base, apiKey: 'ak', extendedInfo: false });
    const off = await extraOverview('opensubsonic');
    assert.ok(off.kind === 'opensubsonic');
    assert.equal(off.activity, undefined);
    assert.equal(seen.some((s) => s.path === '/api/requests/page'), false);
    saveSettings('opensubsonic', { url: base, apiKey: 'ak', extendedInfo: true });
    fresh();
    const on = await extraOverview('opensubsonic');
    assert.ok(on.kind === 'opensubsonic');
    assert.ok(on.activity);
  });
});
