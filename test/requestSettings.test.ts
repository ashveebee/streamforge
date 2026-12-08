import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { db } from '../server/lib/db.js';
import { autoApproves, canChoose, isBlocked, matchRule, quotaFor, setBlocked, updateRequestSettings, type RouteRule } from '../server/services/requests.js';

const sam = { id: 'u-sam', name: 'Sam', isAdmin: false };
const kim = { id: 'u-kim', name: 'Kim', isAdmin: false };
const admin = { id: 'u-admin', name: 'Alex', isAdmin: true };

const base = { autoApprove: 'admins' as const, autoApproveSeries: undefined, allow4k: 'none' as const, trusted: [], quota: { movies: 0, seasons: 0, days: 7 }, chooseOptions: 'everyone' as const, rules: [], people: {}, blocklist: [] };

let n = 0;
function addRequest(user: { id: string; name: string }, type: 'movie' | 'tv', opts: { seasons?: number[]; status?: string; daysAgo?: number } = {}) {
  db.prepare('INSERT INTO requests (type, tmdb_id, title, seasons, status, user_id, user_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    type,
    1000 + n++,
    `Title ${n}`,
    JSON.stringify(opts.seasons ?? []),
    opts.status ?? 'pending',
    user.id,
    user.name,
    Date.now() - (opts.daysAgo ?? 0) * 86_400_000,
  );
}

beforeEach(() => {
  db.exec('DELETE FROM requests');
  updateRequestSettings(base);
});

describe('quotas', () => {
  test('counts movies and seasons inside the window, ignoring declined and failed', () => {
    updateRequestSettings({ quota: { movies: 3, seasons: 5, days: 7 } });
    addRequest(sam, 'movie');
    addRequest(sam, 'movie', { status: 'declined' });
    addRequest(sam, 'movie', { status: 'failed' });
    addRequest(sam, 'movie', { daysAgo: 8 });
    addRequest(sam, 'tv', { seasons: [1, 2] });
    // A series request with no seasons listed still counts as one.
    addRequest(sam, 'tv', { seasons: [] });
    addRequest(kim, 'movie');
    const q = quotaFor(sam);
    assert.equal(q.exempt, false);
    assert.deepEqual(q.movies, { used: 1, limit: 3 });
    assert.deepEqual(q.seasons, { used: 3, limit: 5 });
  });

  test('admins and trusted people have no limit unless given their own', () => {
    updateRequestSettings({ quota: { movies: 2, seasons: 2, days: 7 }, trusted: [kim.id] });
    assert.equal(quotaFor(admin).exempt, true);
    assert.equal(quotaFor(admin).movies.limit, 0);
    assert.equal(quotaFor(kim).exempt, true);
    updateRequestSettings({ people: { [kim.id]: { quota: { movies: 1, seasons: 0 } } } });
    assert.equal(quotaFor(kim).exempt, false);
    assert.deepEqual(quotaFor(kim).movies, { used: 0, limit: 1 });
    assert.equal(quotaFor(kim).seasons.limit, 0);
  });
});

describe('approval and choices', () => {
  test('admins always; otherwise the setting, with series on their own when set', () => {
    assert.ok(autoApproves(admin, 'movie'));
    assert.ok(!autoApproves(sam, 'movie'));
    updateRequestSettings({ autoApprove: 'trusted', trusted: [sam.id] });
    assert.ok(autoApproves(sam, 'movie'));
    assert.ok(!autoApproves(kim, 'movie'));
    updateRequestSettings({ autoApprove: 'everyone', autoApproveSeries: 'admins' });
    assert.ok(autoApproves(kim, 'movie'));
    assert.ok(!autoApproves(kim, 'tv'));
  });

  test('a person’s own override wins', () => {
    updateRequestSettings({ autoApprove: 'everyone', people: { [sam.id]: { autoApprove: 'none' }, [kim.id]: { autoApprove: 'tv' } } });
    assert.ok(!autoApproves(sam, 'movie'));
    assert.ok(!autoApproves(sam, 'tv'));
    assert.ok(autoApproves(kim, 'tv'));
    assert.ok(!autoApproves(kim, 'movie'));
  });

  test('choosing options', () => {
    updateRequestSettings({ chooseOptions: 'admins' });
    assert.ok(canChoose(admin));
    assert.ok(!canChoose(sam));
    updateRequestSettings({ people: { [sam.id]: { choose: true } } });
    assert.ok(canChoose(sam));
  });

  test('blocklist', () => {
    setBlocked({ type: 'movie', tmdbId: 55, title: 'Nope' }, true);
    assert.ok(isBlocked('movie', 55));
    assert.ok(!isBlocked('tv', 55));
    setBlocked({ type: 'movie', tmdbId: 55, title: 'Nope' }, false);
    assert.ok(!isBlocked('movie', 55));
  });
});

describe('routing rules', () => {
  const rule = (over: Partial<RouteRule>): RouteRule => ({ id: over.name ?? 'r', name: 'r', type: 'any', genres: [], keywords: [], languages: [], target: {}, ...over });
  const anime = { title: 'Frieren', genres: ['Animation', 'Fantasy'], originalLanguage: { name: 'Japanese' } };
  const film = { title: 'Heat', genres: ['Crime'], originalLanguage: { name: 'English' } };

  test('first match wins; genres and languages compare case-insensitively', async () => {
    updateRequestSettings({
      rules: [
        rule({ name: 'anime', type: 'tv', genres: ['animation'], languages: ['japanese'], target: { instance: 'sonarr-anime' } }),
        rule({ name: 'cartoons', genres: ['Animation'], target: { rootFolder: '/kids' } }),
      ],
    });
    assert.equal((await matchRule('tv', 1, anime, false))?.name, 'anime');
    assert.equal((await matchRule('movie', 1, anime, false))?.name, 'cartoons');
    assert.equal(await matchRule('movie', 2, film, false), undefined);
  });

  test('4K-only rules and per-person rules', async () => {
    updateRequestSettings({
      rules: [
        rule({ name: 'uhd', is4k: true, genres: ['Crime'], target: { profileId: 9 } }),
        rule({ name: 'kim', users: [kim.id], target: { tags: ['kim'] } }),
      ],
    });
    assert.equal((await matchRule('movie', 2, film, true))?.name, 'uhd');
    assert.equal(await matchRule('movie', 2, film, false), undefined);
    assert.equal((await matchRule('movie', 2, film, false, kim.id))?.name, 'kim');
    assert.equal(await matchRule('movie', 2, film, false, sam.id), undefined);
  });

  test('a rule with no conditions at all never matches', async () => {
    updateRequestSettings({ rules: [rule({ name: 'empty' })] });
    assert.equal(await matchRule('movie', 2, film, false), undefined);
  });
});
