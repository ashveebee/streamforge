import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import { cache } from '../server/lib/cache.js';
import { describe as describeService, isComplete, saveSettings, setEnabled } from '../server/settings.js';
import { SHOKO_RETRY_MS, shokoClient, shokoLinkFile, shokoOverview, shokoProbe, shokoRescanFile, shokoRunImport, shokoSearchSeries, shokoSeriesEpisodes } from '../server/services/shoko.js';

/*
 * A mock Shoko Server, answering as 5.x and 6.x do: POST /api/auth trades a
 * username and password for an API key, sent back in the `apikey` header.
 * Shoko 6 moved the missing-episodes list, so the mock can answer as either.
 */

let keys = new Set<string>();
let logins = 0;
let admin = true;
let state = 'Started';
let v5 = false;
let seen: { method: string; path: string; query: URLSearchParams; key?: string; body?: unknown }[] = [];

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d: Buffer) => (raw += d));
  req.on('end', () => {
    const url = new URL(req.url!, 'http://x');
    const path = url.pathname;
    const body = raw ? JSON.parse(raw) : undefined;
    const key = req.headers.apikey as string | undefined;
    seen.push({ method: req.method!, path, query: url.searchParams, key, body });
    const send = (status: number, out?: unknown) => void res.writeHead(status, { 'Content-Type': 'application/json' }).end(out === undefined ? '' : JSON.stringify(out));

    if (path === '/api/v3/Init/Version') return send(200, { Server: { Version: '6.0.1', ReleaseChannel: 'Stable' } });
    if (path === '/api/v3/Init/Status') return send(200, { State: state, StartupMessage: state === 'Failed' ? 'Database is locked' : null });
    if (req.method === 'POST' && path === '/api/auth') {
      const b = body as { user?: string; pass?: string; device?: string };
      if (b?.user !== 'Default' || b.pass !== '') return send(401);
      const k = `key${++logins}`;
      keys.add(k);
      return send(200, { apikey: k });
    }
    if (!key || !keys.has(key)) return send(401);
    if (path === '/api/v3/User/Current') return send(200, { ID: 1, Username: 'Default', IsAdmin: admin });
    if (path === '/api/v3/Dashboard/Stats')
      return send(200, { FileCount: 120, SeriesCount: 14, GroupCount: 12, FileSize: 5_000_000, WatchedHours: 41.6, MissingEpisodes: 9, MissingEpisodesCollecting: 2, UnrecognizedFiles: 2, SeriesWithMissingLinks: 1, EpisodesWithMultipleFiles: 0, FilesWithDuplicateLocations: 0 });
    if (path === '/api/v3/Queue') return send(200, { WaitingCount: 3, BlockedCount: 1, TotalCount: 4, ThreadCount: 2, CurrentlyExecuting: [{ Title: 'Hashing file', Type: 'HashFileJob' }] });
    if (path === '/api/v3/Dashboard/RecentlyAddedEpisodes')
      return send(200, { Total: 1, List: [{ IDs: { ID: 50, ShokoSeries: 7, ShokoEpisode: 50 }, Title: 'Arrival', Number: 1, Type: 'Episode', AirDate: '2026-12-01', SeriesTitle: 'Comet Town' }] });
    const missing = { Total: 2, List: [{ IDs: { ID: 7, AniDB: 1007 }, Name: 'Comet Town', EpisodeCount: 1 }, { IDs: { ID: 8, AniDB: 1008 }, Name: 'Harbor Lights', EpisodeCount: 5 }] };
    if (path === '/api/v3/MissingEpisodes/Series') return v5 ? send(404) : send(200, missing);
    if (path === '/api/v3/ReleaseManagement/MissingEpisodes/Series') return v5 ? send(200, missing) : send(404);
    if (path === '/api/v3/File' && url.searchParams.get('include_only') === 'Unrecognized')
      return send(200, { Total: 2, List: [{ ID: 301, Size: 1000, Created: '2026-12-02T00:00:00Z', Locations: [{ RelativePath: 'Anime\\Comet Town\\ct-02.mkv', IsAccessible: true }] }, { ID: 302, Size: 2000, Locations: [] }] });
    if (path === '/api/v3/Series/Search') return send(200, [{ IDs: { ID: 7, AniDB: 1007 }, Name: 'Comet Town', Sizes: { Local: { Episodes: 1 }, Total: { Episodes: 12 } } }]);
    if (path === '/api/v3/Series/7/Episode')
      return send(200, { Total: 2, List: [{ IDs: { ID: 50 }, Name: 'Arrival', Size: 1, AniDB: { Type: 'Episode', EpisodeNumber: 1 } }, { IDs: { ID: 51 }, Name: '', Size: 0, AniDB: { Type: 'Special', EpisodeNumber: 1, Title: 'Recap' } }] });
    if (req.method === 'POST' && /^\/api\/v3\/File\/\d+\/(Rescan|Link)$/.test(path)) return admin ? send(200) : send(403);
    if (path === '/api/v3/Action/RunImport') return admin ? send(200) : send(403);
    send(404);
  });
});

let base = '';
before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  saveSettings('shoko', { url: base, username: 'Default' });
  setEnabled('shoko', true);
});
after(() => server.close());
beforeEach(() => {
  cache.delete('');
  seen = [];
  admin = true;
  state = 'Started';
  v5 = false;
});

const authCalls = () => seen.filter((x) => x.path === '/api/auth').length;

describe('Shoko settings', () => {
  test('needs an address and a username; the password may be blank', () => {
    assert.equal(isComplete('shoko', { url: base }), false);
    assert.equal(isComplete('shoko', { url: base, username: 'Default' }), true);
    assert.equal(isComplete('shoko', { url: base, username: 'Default', apiKey: 'pw' }), true);
  });

  test('shows the username but no part of the password', () => {
    saveSettings('shoko', { url: base, username: 'Default', apiKey: 'CorrectHorse2024' });
    const d = describeService('shoko') as Record<string, unknown>;
    assert.equal(d.username, 'Default');
    assert.equal(d.apiKeyHint, '••••');
    assert.equal(JSON.stringify(d).includes('CorrectHorse'), false);
    saveSettings('shoko', { url: base, username: 'Default' });
  });
});

describe('Shoko sign-in', () => {
  test('signs in as the StreamForge device once, then sends the API key', async () => {
    const r = await shokoProbe();
    assert.equal(r.version, '6.0.1');
    assert.deepEqual(r.issues.map((i) => i.message), ['Shoko couldn’t recognise 2 files']);
    assert.deepEqual(seen.find((s) => s.path === '/api/auth')?.body, { user: 'Default', pass: '', device: 'StreamForge' });
    assert.match(seen.find((s) => s.path === '/api/v3/Dashboard/Stats')?.key ?? '', /^key\d+$/);
    seen = [];
    await shokoProbe();
    assert.equal(authCalls(), 0);
  });

  test('signs in again when the key is refused', async () => {
    await shokoProbe();
    keys = new Set();
    seen = [];
    await shokoProbe();
    assert.equal(authCalls(), 1);
  });

  test('a wrong password says so, and isn’t retried for a while', async () => {
    let now = 0;
    const c = shokoClient({ url: base, username: 'Default', apiKey: 'nope' }, () => now);
    await assert.rejects(c.get('/api/v3/User/Current'), /Sign-in failed/);
    await assert.rejects(c.get('/api/v3/User/Current'), /Sign-in failed/);
    assert.equal(authCalls(), 1);
    now += SHOKO_RETRY_MS + 1;
    await assert.rejects(c.get('/api/v3/User/Current'), /Sign-in failed/);
    assert.equal(authCalls(), 2);
    c.allowRetry();
    await assert.rejects(c.get('/api/v3/User/Current'), /Sign-in failed/);
    assert.equal(authCalls(), 3);
  });

  test('warns when the user isn’t an admin', async () => {
    admin = false;
    const r = await shokoProbe();
    assert.ok(r.issues.some((i) => /isn’t an admin/.test(i.message)));
  });

  test('reports a Shoko that is still starting or failed, without signing in', async () => {
    state = 'Failed';
    const r = await shokoProbe(shokoClient({ url: base, username: 'Default' }));
    assert.deepEqual(r.issues, [{ level: 'error', message: 'Shoko failed to start: Database is locked' }]);
    assert.equal(authCalls(), 0);
    state = 'Waiting';
    assert.equal((await shokoProbe(shokoClient({ url: base, username: 'Default' }))).issues[0]?.message, 'Shoko hasn’t been set up yet');
  });
});

describe('Shoko overview', () => {
  test('shows stats, the queue, what was added, what is missing and unrecognised files', async () => {
    const d = await shokoOverview();
    assert.equal(d.canManage, true);
    assert.deepEqual(d.stats, { series: 14, groups: 12, files: 120, size: 5_000_000, watchedHours: 42, missingEpisodes: 9, missingCollecting: 2, unrecognised: 2, missingLinks: 1, multipleFiles: 0, duplicates: 0 });
    assert.deepEqual(d.queue, { waiting: 3, blocked: 1, total: 4, running: ['Hashing file'] });
    assert.deepEqual(d.recent, [{ key: '50-0', seriesId: 7, series: 'Comet Town', title: 'Arrival', number: 1, type: 'Episode', airDate: '2026-12-01' }]);
    // Most missing first.
    assert.deepEqual(d.missing.items.map((s) => [s.title, s.count]), [['Harbor Lights', 5], ['Comet Town', 1]]);
    assert.deepEqual(d.unrecognised.items, [
      { id: 301, name: 'ct-02.mkv', path: 'Anime\\Comet Town\\ct-02.mkv', size: 1000, at: '2026-12-02T00:00:00Z' },
      { id: 302, name: '', path: '', size: 2000, at: undefined },
    ]);
    const files = seen.find((s) => s.path === '/api/v3/File');
    assert.equal(files?.query.get('sortOrder'), '-CreatedAt');
  });

  test('finds the missing episodes where Shoko 5 keeps them', async () => {
    v5 = true;
    const d = await shokoOverview();
    assert.equal(d.missing.total, 2);
  });
});

describe('Shoko actions', () => {
  test('rescans, links and imports', async () => {
    assert.deepEqual(await shokoRescanFile(301), { ok: true });
    const rescan = seen.find((s) => s.path === '/api/v3/File/301/Rescan');
    assert.equal(rescan?.method, 'POST');
    assert.equal(rescan?.query.get('priority'), 'true');
    await shokoLinkFile(301, [50, 51]);
    assert.deepEqual(seen.find((s) => s.path === '/api/v3/File/301/Link')?.body, { EpisodeIDs: [50, 51] });
    await shokoRunImport();
    assert.ok(seen.some((s) => s.path === '/api/v3/Action/RunImport'));
  });

  test('a refusal says to use an admin', async () => {
    admin = false;
    await assert.rejects(shokoRescanFile(301), /Sign in with a Shoko admin/);
  });

  test('searches series and lists their episodes', async () => {
    assert.deepEqual(await shokoSearchSeries('comet'), [{ id: 7, anidbId: 1007, title: 'Comet Town', local: 1, total: 12 }]);
    assert.equal(seen.find((s) => s.path === '/api/v3/Series/Search')?.query.get('query'), 'comet');
    assert.deepEqual(await shokoSeriesEpisodes(7), [
      { id: 50, type: 'Episode', number: 1, title: 'Arrival', hasFile: true },
      { id: 51, type: 'Special', number: 1, title: 'Recap', hasFile: false },
    ]);
    const q = seen.find((s) => s.path === '/api/v3/Series/7/Episode')?.query;
    assert.equal(q?.get('includeMissing'), 'True');
    assert.equal(q?.get('pageSize'), '0');
  });
});
