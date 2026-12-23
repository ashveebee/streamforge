import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { db, writePref } from '../server/lib/db.js';
import { keepLeaving, leavingShelf, mayLeave, runLeaving, updateLeaving } from '../server/services/leaving.js';
import type { OwnedTitle } from '../server/services/verifiedWatch.js';

const DAY = 86_400_000;
const now = Date.now();
const s = { unwatchedDays: 365, kinds: 'movies' as const, minSizeGb: 1 };
const none = { kept: new Set<string>(), wanted: new Set<string>() };
const title: OwnedTitle = { key: 'radarr:movie:1', kind: 'movie', instance: 'radarr', arrId: 1, tmdbId: 949, title: 'Heat', size: 20e9, added: now - 800 * DAY };

test('only old, unwatched titles nobody wants may leave', () => {
  assert.equal(mayLeave(title, s, none, now), true);
  assert.equal(mayLeave({ ...title, added: now - 10 * DAY }, s, none, now), false);
  assert.equal(mayLeave({ ...title, added: undefined }, s, none, now), false);
  assert.equal(mayLeave({ ...title, lastWatched: now - 100 * DAY }, s, none, now), false);
  assert.equal(mayLeave({ ...title, lastWatched: now - 500 * DAY }, s, none, now), true);
  assert.equal(mayLeave({ ...title, kind: 'series' }, s, none, now), false);
  assert.equal(mayLeave({ ...title, size: 1000 }, s, none, now), false);
  assert.equal(mayLeave(title, s, { ...none, kept: new Set([title.key]) }, now), false);
  assert.equal(mayLeave(title, s, { ...none, wanted: new Set(['movie:949']) }, now), false);
});

const add = (key: string, tmdb: number, leavesAt: number) =>
  Number(db.prepare("INSERT INTO leaving (key, kind, instance, arr_id, tmdb_id, title, year, size, poster, added_at, leaves_at) VALUES (?, 'movie', 'radarr', 1, ?, 'Heat', 1995, 1, NULL, ?, ?)").run(key, tmdb, now, leavesAt).lastInsertRowid);
const statusOf = (id: number) => (db.prepare('SELECT status FROM leaving WHERE id = ?').get(id) as { status: string }).status;

test('it’s off by default, and can’t be switched on when watching can’t be checked', () => {
  assert.deepEqual(leavingShelf(), { enabled: false, items: [] });
  assert.throws(() => updateLeaving({ enabled: true }), /can’t tell for sure/);
});

test('when watch history can’t be read, nothing that’s due is removed', async () => {
  writePref('leavingSoon', { enabled: true });
  const id = add('radarr:movie:9', 9, now - DAY);
  await runLeaving({ fill: true });
  assert.equal(statusOf(id), 'leaving');
});

test('keeping a title keeps its other copies too, and only once', () => {
  const a = add('radarr:movie:1', 949, now + DAY);
  const b = add('radarr-4k:movie:7', 949, now + DAY);
  keepLeaving(a, 'Ana');
  assert.equal(statusOf(a), 'kept');
  assert.equal(statusOf(b), 'kept');
  assert.equal(keepLeaving(a, 'Ben').title, 'Heat');
  assert.throws(() => keepLeaving(99999, 'Ana'), /isn’t on the shelf/);
});

test('switching it off empties the shelf', () => {
  const id = add('radarr:movie:3', 3, now + DAY);
  updateLeaving({ enabled: false });
  assert.equal(statusOf(id), 'rescued');
});

test('changing a setting after downtime still gives back the days that were missed', () => {
  writePref('leavingSoon', { enabled: true });
  writePref('leavingLastTick', now - 10 * DAY);
  // Came due while StreamForge was off, so nobody could press Keep.
  const id = add('radarr:movie:5', 5, now - DAY);
  updateLeaving({ enabled: true, shelf: 20 });
  const { leaves_at } = db.prepare('SELECT leaves_at FROM leaving WHERE id = ?').get(id) as { leaves_at: number };
  assert.ok(leaves_at > now + 8 * DAY);
});
