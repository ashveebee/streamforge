import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { cache } from '../server/lib/cache.js';
import { saveSettings } from '../server/settings.js';
import { appProbe, extraOverview, summariseTdarr, tdarrQueueFiles } from '../server/services/extraApps.js';

/* One mock server answers for all five apps; each request records its auth header. */

let seen: { path: string; headers: http.IncomingHttpHeaders; body?: unknown }[] = [];
let whisparrV3 = false;
let absAdmin = true;
let boDbDown = false;
let boLibStatsForbidden = false;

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
  // BookOrbit
  'GET /bo/api/v1/health': () => (boDbDown ? { __status: 503, __body: { status: 'error', info: { database: { status: 'down' } } } } : { status: 'ok', info: { database: { status: 'up' } } }),
  'GET /bo/api/v1/app-info': () => ({ version: 'v3.12.0', updateAvailable: false, latestVersion: 'v3.12.0' }),
  'GET /bo/api/v1/libraries': () => [{ id: 6, name: 'EBooks' }, { id: 7, name: 'Comics' }],
  'GET /bo/api/v1/libraries/overview': () => (boLibStatsForbidden
    ? 'forbidden'
    : [
        { libraryId: 6, totalBooks: 100, totalSizeBytes: 5_000_000_000, formatCounts: { epub: 60, m4b: 30, mp3: 10 }, lastScan: { status: 'completed', completedAt: '2026-12-09T00:00:00.000Z', missingCount: 0 } },
        { libraryId: 7, totalBooks: 20, totalSizeBytes: 900_000_000, formatCounts: { cbz: 20 } },
      ]),
  'GET /bo/api/v1/dashboard/widgets/library-overview': () => ({ totalBooks: 120, totalAuthors: 40, totalSeries: 12, totalStorageBytes: 5_900_000_000, booksAddedThisYear: 5 }),
  'GET /bo/api/v1/dashboard/scrollers/continue-reading': () => ({ books: [{ id: 11, title: 'Dune', authors: ['Herbert'], seriesName: null, readingProgress: 42.5, readStatus: { status: 'reading' } }, { id: 12, title: 'Spawn', authors: ['McFarlane'], seriesName: 'Spawn', readingProgress: 10, readStatus: { status: 'reading' } }] }),
  // autobrr
  'GET /autobrr/api/config': () => ({ version: '1.68.0' }),
  'GET /autobrr/api/irc': () => [{ name: 'Net', enabled: true, connected: true, healthy: false, connection_errors: ['timeout'], channels: [{ name: '#a', enabled: true }] }],
  'GET /autobrr/api/release/stats': () => ({ total_count: 100, filtered_count: 10, filter_rejected_count: 90, push_approved_count: 7, push_rejected_count: 2, push_error_count: 1 }),
  'GET /autobrr/api/release': () => ({ data: [{ id: 1, torrent_name: 'X', filter: 'TV', indexer: { name: 'Idx' }, timestamp: '2026-12-01T00:00:00Z', action_status: [{ status: 'PUSH_APPROVED' }] }] }),
  'GET /autobrr/api/filters': () => [{ id: 1, name: 'TV', enabled: true }, { id: 2, name: 'Old', enabled: false }],
};

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d: Buffer) => (raw += d));
  req.on('end', () => {
    const path = req.url!.split('?')[0]!;
    const body = raw ? JSON.parse(raw) : undefined;
    seen.push({ path, headers: req.headers, body });
    const fn = routes[`${req.method} ${path}`];
    const out = fn?.(body);
    if (!fn || out === undefined) return void res.writeHead(404).end();
    if (out === 'forbidden') return void res.writeHead(403).end();
    if (out && typeof out === 'object' && '__status' in out) {
      const { __status, __body } = out as { __status: number; __body: unknown };
      return void res.writeHead(__status, { 'Content-Type': 'application/json' }).end(JSON.stringify(__body));
    }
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
  saveSettings('bookorbit', { url: `${base}/bo`, apiKey: 'bok_testkey' });
  saveSettings('autobrr', { url: `${base}/autobrr`, apiKey: 'bk' });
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

  test('BookOrbit checks the key with app-info after the public health call', async () => {
    fresh();
    const r = await appProbe('bookorbit')!();
    assert.equal(r.version, '3.12.0');
    assert.deepEqual(r.issues, []);
    assert.deepEqual(seen.map((s) => s.path), ['/bo/api/v1/health', '/bo/api/v1/app-info']);
    assert.equal(seen[1]?.headers.authorization, 'Bearer ' + 'bok_testkey');
  });

  test('BookOrbit turns a 503 health reply into a database issue', async () => {
    fresh();
    boDbDown = true;
    const r = await appProbe('bookorbit')!();
    boDbDown = false;
    assert.ok(r.issues.some((i) => i.level === 'error' && /database is not up/.test(i.message)));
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

  test('BookOrbit: totals, per-library stats and what is being read', async () => {
    fresh();
    const d = await extraOverview('bookorbit');
    assert.ok(d.kind === 'bookorbit');
    assert.deepEqual(d.stats, { books: 120, authors: 40, series: 12, storageBytes: 5_900_000_000 });
    assert.deepEqual(d.libraries[0], { id: '6', name: 'EBooks', books: 100, sizeBytes: 5_000_000_000, formats: ['epub', 'm4b', 'mp3'], moreFormats: 0, lastScan: { status: 'completed', at: '2026-12-09T00:00:00.000Z', missing: 0 } });
    assert.deepEqual(d.libraries[1]?.formats, ['cbz']);
    assert.equal(d.reading[0]?.title, 'Dune');
    assert.equal(d.reading[0]?.progress, 0.425);
    assert.equal(d.reading[1]?.series, 'Spawn');
  });

  test('BookOrbit leaves per-library counts unavailable when the key lacks manage_libraries', async () => {
    fresh();
    boLibStatsForbidden = true;
    const d = await extraOverview('bookorbit');
    boLibStatsForbidden = false;
    assert.ok(d.kind === 'bookorbit');
    assert.equal(d.libraries[0]?.books, undefined);
    assert.equal(d.libraries[0]?.sizeBytes, undefined);
    assert.equal(d.stats.books, 120);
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
});
