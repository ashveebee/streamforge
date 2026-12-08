import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import type { NowPlaying } from '../server/services/jellyfin.js';
import { covers, enforce, evaluate, policyStatus, resetPolicyState, savePolicySettings, type StreamPolicy } from '../server/services/streamPolicy.js';

const policy = (over: Partial<StreamPolicy> = {}): StreamPolicy => ({
  id: 'p1', name: 'House rules', enabled: true, everyone: true, users: [], except: [], action: 'alert', message: '', graceSeconds: 60, ...over,
});
const stream = (sessionId: string, user: string, remoteAddress = '192.168.1.20') =>
  ({ sessionId, user: { id: `id-${user}`, name: user }, remoteAddress, item: { title: 'Pilot' }, device: 'TV' }) as unknown as NowPlaying;
const at = (h: number, m = 0, day = 3) => new Date(2026, 11, 6 + day, h, m); // 2026-12-06 is a Sunday

describe('covers', () => {
  test('everyone, minus exceptions; or the people named (by id or name)', () => {
    assert.ok(covers(policy(), stream('a', 'Sam')));
    assert.ok(!covers(policy({ except: [{ name: 'sam' }] }), stream('a', 'Sam')));
    assert.ok(covers(policy({ everyone: false, users: [{ id: 'id-Kid', name: 'Renamed' }] }), stream('a', 'Kid')));
    assert.ok(!covers(policy({ everyone: false, users: [{ name: 'Kid' }] }), stream('a', 'Sam')));
  });
});

describe('evaluate', () => {
  const order = (ids: string[]) => (id: string) => ids.indexOf(id);

  test('curfew flags every covered stream inside the window, overnight included', () => {
    const p = policy({ curfew: { from: '22:00', to: '06:00', days: 'every' } });
    const s = [stream('a', 'Kid'), stream('b', 'Sam')];
    assert.equal(evaluate(s, [p], at(23), order(['a', 'b'])).length, 2);
    assert.equal(evaluate(s, [p], at(5, 59), order(['a', 'b'])).length, 2);
    assert.equal(evaluate(s, [p], at(12), order(['a', 'b'])).length, 0);
  });

  test('a stream limit keeps the oldest streams', () => {
    const p = policy({ maxStreams: 1 });
    const v = evaluate([stream('new', 'Sam'), stream('old', 'Sam'), stream('x', 'Kid')], [p], at(12), order(['old', 'x', 'new']));
    assert.deepEqual(v.map((x) => [x.sessionId, x.breach]), [['new', 'streams']]);
  });

  test('the away-from-home limit only counts remote streams', () => {
    const p = policy({ maxRemote: 1 });
    const s = [stream('home', 'Sam'), stream('r1', 'Sam', '203.0.113.5'), stream('r2', 'Sam', '198.51.100.7')];
    assert.deepEqual(evaluate(s, [p], at(12), order(['home', 'r1', 'r2'])).map((x) => x.sessionId), ['r2']);
    assert.deepEqual(evaluate(s, [policy({ maxRemote: 0 })], at(12), order(['home', 'r1', 'r2'])).map((x) => x.sessionId), ['r1', 'r2']);
  });

  test('switched-off policies do nothing', () => {
    assert.deepEqual(evaluate([stream('a', 'Sam')], [policy({ enabled: false, maxRemote: 0, curfew: { from: '00:00', to: '00:00', days: 'every' } })], at(12), () => 0), []);
  });
});

describe('enforce', () => {
  let calls: [string, string, string | undefined][];
  const control = async (id: string, c: 'message' | 'stop', t?: string) => void calls.push([id, c, t]);
  beforeEach(() => {
    calls = [];
    resetPolicyState();
  });

  test('message, then stop after the grace period, once', async () => {
    savePolicySettings({ enabled: true, policies: [policy({ action: 'stop', graceSeconds: 60, curfew: { from: '21:00', to: '07:00', days: 'every' } })] });
    const s = [stream('a', 'Kid')];
    await enforce(s, at(22, 0), control, true);
    assert.deepEqual(calls.map((c) => c[1]), ['message']);
    assert.match(calls[0]![2]!, /switched off at this time/);
    await enforce(s, new Date(at(22, 0).getTime() + 30_000), control, true);
    assert.equal(calls.length, 1);
    await enforce(s, new Date(at(22, 0).getTime() + 61_000), control, true);
    assert.deepEqual(calls.map((c) => c[1]), ['message', 'stop']);
    await enforce(s, new Date(at(22, 0).getTime() + 90_000), control, true);
    assert.equal(calls.length, 2);
    assert.deepEqual(policyStatus().recent.map((e) => e.did), ['stopped', 'messaged', 'alerted']);
  });

  test('alert-only policies never touch the stream; Plex skips the message', async () => {
    savePolicySettings({ enabled: true, policies: [policy({ action: 'alert', maxStreams: 1 })] });
    await enforce([stream('a', 'Sam'), stream('b', 'Sam')], at(12), control, true);
    assert.deepEqual(calls, []);
    resetPolicyState();
    savePolicySettings({ policies: [policy({ action: 'stop', graceSeconds: 0, maxStreams: 1, message: 'One screen please' })] });
    await enforce([stream('a', 'Sam'), stream('b', 'Sam')], at(12), control, false);
    assert.deepEqual(calls, [['b', 'stop', 'One screen please']]);
  });

  test('a stop the media server refused is tried again on the next pass', async () => {
    savePolicySettings({ enabled: true, policies: [policy({ action: 'stop', graceSeconds: 0, maxStreams: 1 })] });
    let fail = true;
    const flaky = async (id: string, c: 'message' | 'stop', t?: string) => {
      if (fail) throw new Error('timeout');
      calls.push([id, c, t]);
    };
    const s = [stream('a', 'Sam'), stream('b', 'Sam')];
    await enforce(s, at(12), flaky, true);
    assert.deepEqual(calls, []);
    assert.ok(!policyStatus().recent.some((e) => e.did === 'stopped' || e.did === 'messaged'), 'nothing recorded as done');
    fail = false;
    await enforce(s, new Date(at(12).getTime() + 30_000), flaky, true);
    assert.deepEqual(calls.map((c) => [c[0], c[1]]), [['b', 'message'], ['b', 'stop']]);
  });

  test('a client that never takes messages is asked only a few times', async () => {
    savePolicySettings({ enabled: true, policies: [policy({ action: 'message', maxStreams: 1 })] });
    let tries = 0;
    const noMessages = async (_id: string, c: 'message' | 'stop') => {
      if (c === 'message') tries++;
      throw new Error('HTTP 400');
    };
    const s = [stream('a', 'Sam'), stream('b', 'Sam')];
    for (let i = 0; i < 6; i++) await enforce(s, new Date(at(12).getTime() + i * 30_000), noMessages, true);
    assert.equal(tries, 3);
  });

  test('switched off as a whole, nothing happens', async () => {
    savePolicySettings({ enabled: false, policies: [policy({ action: 'stop', graceSeconds: 0, maxStreams: 1 })] });
    await enforce([stream('a', 'Sam'), stream('b', 'Sam')], at(12), control, true);
    assert.deepEqual(calls, []);
  });
});
