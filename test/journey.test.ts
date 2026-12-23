import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildJourney, whyRejected, type JourneyFacts } from '../server/services/journeySteps.js';

const now = Date.parse('2026-06-01T12:00:00Z');
const H = 3600_000;
const request = { status: 'approved' as const, createdAt: now - 5 * H, decidedAt: now - 4 * H };
const app: NonNullable<JourneyFacts['app']> = { name: 'Radarr', added: now - 4 * H, monitored: true, complete: false, released: true, history: [] };
const states = (f: JourneyFacts) => Object.fromEntries(buildJourney(f).steps.map((s) => [s.id, s.state]));

test('a request waiting for approval stops there', () => {
  const j = buildJourney({ now, request: { status: 'pending', createdAt: now } });
  assert.equal(j.stuck?.code, 'waiting_approval');
  assert.equal(j.steps.filter((s) => s.state === 'done').length, 1);
});

test('an app that couldn’t be asked isn’t the same as one that lost the title', () => {
  assert.equal(buildJourney({ now, request, app: undefined }).stuck, undefined);
  assert.equal(buildJourney({ now, request, app: null }).stuck?.code, 'gone');
});

test('not out yet, not monitored and nothing found each say so', () => {
  assert.equal(buildJourney({ now, request, app: { ...app, released: false } }).stuck?.code, 'not_released');
  assert.equal(buildJourney({ now, request, app: { ...app, monitored: false } }).stuck?.code, 'unmonitored');
  assert.equal(buildJourney({ now, request, app: { ...app, lastSearch: now - H } }).stuck?.code, 'no_release');
});

test('a download shows how far it is, and a stalled one is a problem', () => {
  const history = [{ type: 'grabbed' as const, at: now - 2 * H, detail: 'Heat.1995' }];
  const f = { now, request, app: { ...app, history, queue: { phase: 'downloading', percent: 40 } } };
  assert.equal(states(f).downloading, 'current');
  assert.equal(buildJourney(f).steps.find((s) => s.id === 'downloading')?.percent, 40);
  const stalled = { ...f, app: { ...f.app, queue: { phase: 'stalled', message: 'No peers' } } };
  assert.equal(states(stalled).downloading, 'problem');
  assert.deepEqual(buildJourney(stalled).stuck, { code: 'stalled', detail: 'No peers' });
});

test('a failed grab that was replaced isn’t stuck any more', () => {
  const history = [{ type: 'grabbed' as const, at: now - 3 * H }, { type: 'failed' as const, at: now - 2 * H }];
  assert.equal(buildJourney({ now, request, app: { ...app, history } }).stuck?.code, 'download_failed');
  const again = [...history, { type: 'grabbed' as const, at: now - H }];
  assert.equal(buildJourney({ now, request, app: { ...app, history: again } }).stuck, undefined);
});

test('everything done once it’s in the library', () => {
  const j = buildJourney({ now, request: { ...request, status: 'available', availableAt: now }, app: { ...app, complete: true } });
  assert.ok(j.done);
  assert.ok(j.steps.every((s) => s.state === 'done'));
  assert.equal(buildJourney({ now, request, app: { ...app, complete: true } }).stuck?.code, 'waiting_library');
});

test('rejections are grouped by reason, most common first', () => {
  const r = whyRejected([
    { rejected: true, rejections: ['Bluray-2160p is not wanted in profile'] },
    { rejected: true, rejections: ['WEBDL-720p is not wanted in profile', 'Not enough seeders: 0. Minimum seeders: 1'] },
    { rejected: false, rejections: [] },
  ]);
  assert.equal(r.accepted, 1);
  assert.deepEqual(r.reasons.map((x) => [x.kind, x.count]), [['quality', 2], ['seeders', 1]]);
});
