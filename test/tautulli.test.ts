import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { db } from '../server/lib/db.js';
import { beforeRecording, playFromTautulli, startTautulliImport, tautulliStatus, type TautulliRow } from '../server/services/tautulli.js';

const row = (over: Partial<TautulliRow> = {}): TautulliRow => ({
  id: 1,
  started: 1_600_000_000,
  stopped: 1_600_003_000,
  duration: 3000,
  paused_counter: 600,
  user_id: 42,
  user: 'alexp',
  friendly_name: 'Alex',
  rating_key: 777,
  title: 'Pilot',
  grandparent_title: 'Copper Valley',
  parent_media_index: 1,
  media_index: 2,
  media_type: 'episode',
  player: 'Living Room TV',
  product: 'Plex for Android (TV)',
  transcode_decision: 'transcode',
  ...over,
});

describe('playFromTautulli', () => {
  test('maps an episode play', () => {
    const p = playFromTautulli(row(), { plexMain: true })!;
    assert.equal(p.id, 'tautulli:1');
    assert.equal(p.user_id, '42');
    assert.equal(p.user_name, 'Alex');
    assert.equal(p.title, 'Copper Valley · S01E02 Pilot');
    assert.equal(p.series, 'Copper Valley');
    assert.equal(p.type, 'Episode');
    assert.equal(p.method, 'Transcode');
    assert.equal(p.watched_ms, 2_400_000, 'pauses are left out');
    assert.equal(p.item_id, '777');
    assert.equal(p.server, null);
  });

  test('prefers play_duration, maps direct play and copy', () => {
    assert.equal(playFromTautulli(row({ play_duration: 100 }), { plexMain: true })!.watched_ms, 100_000);
    assert.equal(playFromTautulli(row({ transcode_decision: 'direct play' }), { plexMain: true })!.method, 'DirectPlay');
    assert.equal(playFromTautulli(row({ transcode_decision: 'copy' }), { plexMain: true })!.method, 'DirectStream');
  });

  test('movies keep their full title; Plex ids are dropped when Plex isn’t the media server', () => {
    const p = playFromTautulli(row({ media_type: 'movie', full_title: 'Ember & Ash', grandparent_title: '' }), { plexMain: false })!;
    assert.equal(p.title, 'Ember & Ash');
    assert.equal(p.series, null);
    assert.equal(p.item_id, null);
    assert.equal(p.server, 'tautulli');
  });

  test('skips plays with no start or user', () => {
    assert.equal(playFromTautulli(row({ started: 0 }), { plexMain: true }), undefined);
    assert.equal(playFromTautulli(row({ user_id: '' }), { plexMain: true }), undefined);
  });
});

test('beforeRecording keeps only plays from before StreamForge recorded that person', () => {
  const plays = [playFromTautulli(row({ id: 1, started: 100 }), { plexMain: true })!, playFromTautulli(row({ id: 2, started: 300 }), { plexMain: true })!, playFromTautulli(row({ id: 3, user_id: 9, friendly_name: 'Sam', started: 300 }), { plexMain: true })!];
  const kept = beforeRecording(plays, { byId: new Map([['42', 200_000]]), byName: new Map() });
  assert.deepEqual(kept.map((p) => p.id), ['tautulli:1', 'tautulli:3']);
  const byName = beforeRecording(plays, { byId: new Map(), byName: new Map([['sam', 200_000]]) });
  assert.deepEqual(byName.map((p) => p.id), ['tautulli:1', 'tautulli:2']);
});

describe('import from a mock Tautulli', () => {
  let server: http.Server;
  let url: string;
  const all = Array.from({ length: 1500 }, (_, i) => row({ id: i + 1, started: 1_600_000_000 + i * 60 }));
  before(async () => {
    server = http.createServer((req, res) => {
      const u = new URL(req.url!, 'http://x');
      if (u.searchParams.get('apikey') !== 'secretkey1') return res.end(JSON.stringify({ response: { result: 'error', message: 'Invalid apikey', data: {} } }));
      if (u.searchParams.get('cmd') === 'get_tautulli_info') return res.end(JSON.stringify({ response: { result: 'success', data: { tautulli_version: 'v2.14.0' } } }));
      const start = Number(u.searchParams.get('start'));
      const length = Number(u.searchParams.get('length'));
      res.end(JSON.stringify({ response: { result: 'success', data: { recordsFiltered: all.length, data: all.slice(start, start + length) } } }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => server.close());

  const wait = async () => {
    while (tautulliStatus().running) await new Promise((r) => setTimeout(r, 10));
    return tautulliStatus();
  };

  test('imports every page once, and again adds nothing', async () => {
    startTautulliImport(url, 'secretkey1');
    const s = await wait();
    assert.equal(s.error, undefined);
    assert.equal(s.read, 1500);
    assert.equal(s.total, 1500);
    assert.equal(s.imported, 1500);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM plays WHERE id LIKE 'tautulli:%'").get() as { n: number }).n, 1500);
    startTautulliImport(url, 'secretkey1');
    const again = await wait();
    assert.equal(again.imported, 0);
    assert.equal(again.skipped, 1500);
  });

  test('reports a bad key', async () => {
    startTautulliImport(url, 'wrong-key');
    const s = await wait();
    assert.match(s.error ?? '', /Invalid apikey/);
  });
});
