import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';

/*
 * Leaving soon from start to finish, against stand-ins for Plex, Radarr and
 * Sonarr: what goes on the shelf, what is really deleted and what isn't. The
 * same stand-ins check the other features that read those apps.
 */

const DAY = 86_400_000;
const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString();
const sec = (daysAgo: number) => Math.floor((Date.now() - daysAgo * DAY) / 1000);

const movie = (id: number, title: string, over = {}) => ({ id, title, tmdbId: 100 + id, hasFile: true, monitored: true, sizeOnDisk: id * 1e9, added: iso(900), path: `/movies/${title}`, movieFile: { dateAdded: iso(900) }, ...over });
let movies = [movie(1, 'Old One'), movie(2, 'Seen Lately'), movie(3, 'Seen Long Ago'), movie(4, 'Other Disk', { path: '/spare/Other Disk' })];
const series = [
  { id: 1, title: 'New Season', tvdbId: 501, monitored: true, added: iso(900), path: '/movies/New Season', statistics: { sizeOnDisk: 9e9 } },
  { id: 2, title: 'Old Show', tvdbId: 502, monitored: true, added: iso(900), path: '/movies/Old Show', statistics: { sizeOnDisk: 8e9 } },
];
const files: Record<string, { dateAdded: string }[]> = { 1: [{ dateAdded: iso(900) }, { dateAdded: iso(1) }], 2: [{ dateAdded: iso(900) }] };
// More than one page, with the play that matters at the very end.
const plays = [{ type: 'movie', ratingKey: 'm2', title: 'Seen Lately', viewedAt: sec(3), accountID: 5 }, ...Array.from({ length: 5200 }, () => ({ type: 'movie', ratingKey: 'x', title: 'Rewatched', viewedAt: sec(10), accountID: 5 })), { type: 'movie', ratingKey: 'm3', title: 'Seen Long Ago', viewedAt: sec(800), accountID: 5 }];
let historyWorks = true;
let moviesFull = true;
const deleted: string[] = [];
let deleteWorks = true;
let moreHistory: object[] = [];
let onDelete: (() => void) | undefined;

const plexMovies = () => movies.map((m) => ({ ratingKey: `m${m.id}`, type: 'movie', title: m.title, thumb: `/library/metadata/${m.id}/thumb/1700000000`, duration: m.id * 40 * 60_000, Genre: [{ tag: 'Drama' }], Guid: [{ id: `tmdb://${m.tmdbId}` }] }));
const plexShows = series.map((s) => ({ ratingKey: `s${s.id}`, type: 'show', title: s.title, Guid: [{ id: `tvdb://${s.tvdbId}` }, { id: `tmdb://${600 + s.id}` }] }));
const episodes = [1, 2, 3].map((n) => ({ id: n, seasonNumber: n === 3 ? 2 : 1, episodeNumber: n, hasFile: n === 1, monitored: true, airDateUtc: iso(100), lastSearchTime: n === 3 ? undefined : iso(1) }));

const fake = http.createServer((req, res) => {
  const u = new URL(req.url!, 'http://x');
  const json = (body: unknown) => res.setHeader('Content-Type', 'application/json').end(JSON.stringify(body));
  const box = (body: object) => json({ MediaContainer: body });
  const p = u.pathname;
  if (req.method === 'DELETE') {
    if (!deleteWorks) {
      onDelete?.();
      return res.writeHead(500).end();
    }
    deleted.push(p);
    movies = movies.filter((m) => p !== `/radarr/api/v3/movie/${m.id}`);
    onDelete?.();
    return json({});
  }
  if (p === '/library/sections') return box({ Directory: [{ key: '1', type: 'movie' }, { key: '2', type: 'show' }] });
  if (p === '/library/sections/1/all') return box({ Metadata: plexMovies() });
  if (p === '/library/sections/2/all') return box({ Metadata: plexShows });
  if (p === '/accounts') return box({ Account: [{ id: 5, name: 'Ana' }] });
  if (p === '/status/sessions') return box({ Metadata: [] });
  if (p === '/status/sessions/history/all' && historyWorks) {
    const at = Number(u.searchParams.get('X-Plex-Container-Start'));
    return box({ totalSize: plays.length, Metadata: plays.slice(at, at + Number(u.searchParams.get('X-Plex-Container-Size'))) });
  }
  if (p.endsWith('/diskspace')) return json([{ path: '/', freeSpace: 1, totalSpace: 100 }, { path: '/movies', freeSpace: moviesFull ? 5 : 60, totalSpace: 100 }, { path: '/spare', freeSpace: 90, totalSpace: 100 }]);
  if (p === '/radarr/api/v3/movie') return json(movies);
  if (p.startsWith('/radarr/api/v3/movie/')) return json(movies.find((m) => p.endsWith(`/${m.id}`)));
  if (p === '/sonarr/api/v3/series') return json(series);
  if (p === '/sonarr/api/v3/episodefile') return json(files[u.searchParams.get('seriesId')!]);
  if (p === '/sonarr/api/v3/episode') return json(episodes);
  if (p === '/sonarr/api/v3/history/series') return json([...moreHistory, { eventType: 'grabbed', date: iso(2), episodeId: 1 }, { eventType: 'downloadFolderImported', date: iso(1), episodeId: 1 }]);
  if (p === '/sonarr/api/v3/queue') return json({ totalRecords: 1, records: [{ id: 1, seriesId: 2, title: 'r', status: 'downloading', size: 100, sizeleft: 40, seasonNumber: 2, episode: { seasonNumber: 2, episodeNumber: 3, title: 't' } }] });
  res.writeHead(500).end();
});
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
after(() => fake.close());
const url = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

const { cache } = await import('../server/lib/cache.js');
const { db } = await import('../server/lib/db.js');
const { addServer, mediaServer } = await import('../server/services/mediaServers.js');
const { setMainServer } = await import('../server/services/mainServer.js');
const { addInstance } = await import('../server/services/instances.js');
const { keepLeaving, leavingSettings, leavingShelf, leavingStatus, previewLeaving, runLeaving, updateLeaving } = await import('../server/services/leaving.js');
const { keepItem } = await import('../server/services/reclaim.js');
const { unseenMovies } = await import('../server/services/unseen.js');
const { titleArt } = await import('../server/services/history.js');
const { titleJourneys } = await import('../server/services/journey.js');

const srv = addServer({ type: 'plex', name: 'Plex', url, apiKey: 'k' });
setMainServer('plex', srv.id);
const radarr = addInstance({ kind: 'radarr', name: 'Radarr', url: `${url}/radarr`, apiKey: 'k' });
const sonarr = addInstance({ kind: 'sonarr', name: 'Sonarr', url: `${url}/sonarr`, apiKey: 'k' });
const ctx = { token: '', deviceId: 't', userId: '' };
const settings = { ...leavingSettings(), enabled: true, kinds: 'both' as const, whenFull: null };
const titles = () => leavingShelf().items.map((i) => i.title).sort();
const due = () => db.prepare("UPDATE leaving SET leaves_at = 1 WHERE status = 'leaving'").run();
const idle = async () => {
  while (leavingStatus().running) await new Promise((r) => setTimeout(r, 10));
};

test('new seasons and recent plays keep a title off the shelf, history from years ago doesn’t', async () => {
  assert.ok(mediaServer(srv.id));
  const all = await previewLeaving(settings);
  assert.deepEqual(all.items.map((i) => i.title).sort(), ['Old One', 'Old Show', 'Other Disk', 'Seen Long Ago']);
  // Sonarr gave no TMDB id here; Plex did, so watchlists still protect it.
  assert.equal(all.items.find((i) => i.title === 'Old Show')?.tmdbId, 602);
  db.prepare("INSERT INTO watchlist (user_id, type, tmdb_id, title, added_at) VALUES ('u', 'tv', 602, 'Old Show', 1)").run();
  assert.ok(!(await previewLeaving(settings)).items.some((i) => i.title === 'Old Show'));
});

test('with a disk limit, only titles on the full disk count', async () => {
  assert.deepEqual((await previewLeaving({ ...settings, whenFull: 90 })).items.map((i) => i.title).sort(), ['Old One', 'Seen Long Ago']);
});

test('nothing is deleted while history can’t be read, and removing stops once there’s room', async () => {
  updateLeaving({ ...settings, whenFull: 90 });
  await idle();
  assert.deepEqual(titles(), ['Old One', 'Seen Long Ago']);
  due();
  historyWorks = false;
  await runLeaving();
  assert.deepEqual(deleted, []);
  assert.ok(leavingStatus().lastError);

  historyWorks = true;
  let refused = '';
  onDelete = () => {
    moviesFull = false;
    const { id } = db.prepare("SELECT id FROM leaving WHERE status = 'removing'").get() as { id: number };
    try {
      keepLeaving(id, 'Ana');
    } catch (err) {
      refused = (err as Error).message;
    }
  };
  await runLeaving();
  onDelete = undefined;
  assert.equal(deleted.length, 1);
  assert.match(refused, /Too late/);
  assert.deepEqual(leavingStatus().history.map((h) => h.status).sort(), ['removed', 'rescued']);
  updateLeaving({ enabled: false });
});

test('kept means kept, until an admin takes it off the keep list', async () => {
  moviesFull = true;
  cache.delete(`${radarr.id}:`);
  updateLeaving({ ...settings, kinds: 'movies' });
  await idle();
  const item = leavingShelf().items.find((i) => i.title === 'Other Disk')!;
  keepLeaving(item.id, 'Ana');
  db.prepare("UPDATE leaving SET decided_at = 1 WHERE status = 'kept'").run();
  await runLeaving({ fill: true });
  assert.ok(!titles().includes('Other Disk'));
  keepItem(`${radarr.id}:movie:4`, false);
  await runLeaving({ fill: true });
  assert.ok(titles().includes('Other Disk'));
  updateLeaving({ enabled: false });
});

test('switched off during a removal that fails: the title gets a new countdown later', async () => {
  updateLeaving({ ...settings, kinds: 'movies' });
  await idle();
  const before = deleted.length;
  due();
  deleteWorks = false;
  onDelete = () => void updateLeaving({ enabled: false });
  await runLeaving();
  onDelete = undefined;
  deleteWorks = true;
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM leaving WHERE status IN ('leaving', 'removing')").get() as { n: number }).n, 0);
  updateLeaving({ ...settings, kinds: 'movies' });
  await idle();
  assert.equal(deleted.length, before);
  assert.ok(leavingShelf().items.length && leavingShelf().items.every((i) => Date.parse(i.leavesAt) > Date.now() + DAY));
  updateLeaving({ enabled: false });
});

test('on Plex, unseen movies know the whole history, their length and their poster', async () => {
  cache.delete('plex:');
  const list = await unseenMovies({ id: '5', name: 'Ana' });
  assert.ok(!list.some((m) => m.title === 'Seen Long Ago' || m.title === 'Seen Lately'));
  const m = list.find((x) => x.title === 'Other Disk')!;
  assert.deepEqual([m.minutes, m.genres, m.poster?.tag], [160, ['Drama'], '1700000000']);
  assert.equal((await titleArt(ctx))('Other Disk', 'Movie').poster?.tag, '1700000000');
  assert.deepEqual((await titleArt(ctx))('Other Disk', 'Series'), {});
});

test('a season’s journey ignores other seasons’ downloads and what’s already in', async () => {
  const add = db.prepare("INSERT INTO requests (type, tmdb_id, tvdb_id, title, seasons, status, user_id, user_name, created_at, instance, arr_id) VALUES ('tv', 602, 502, 'Old Show', ?, 'approved', 'u', 'Ana', 1, ?, 2)");
  add.run('[1]', sonarr.id);
  add.run('[2]', sonarr.id);
  const [two, one] = await titleJourneys('tv', 602, { mayRead: () => true, apps: false });
  assert.equal(two?.steps.find((s) => s.id === 'downloading')?.percent, 60);
  // One episode of two is in, and nothing was found for the other.
  assert.equal(one?.stuck?.code, 'no_release');
  assert.equal(one?.steps.find((s) => s.id === 'imported')?.state, 'waiting');
  // An episode that came in, was deleted and was then grabbed again counts from the new grab.
  moreHistory = [{ eventType: 'downloadFolderImported', date: iso(5), episodeId: 2 }, { eventType: 'grabbed', date: iso(1), episodeId: 2 }, { eventType: 'downloadFailed', date: iso(0.5), episodeId: 2 }];
  const again = await titleJourneys('tv', 602, { mayRead: () => true, apps: false });
  assert.equal(again[1]?.stuck?.code, 'download_failed');
});
