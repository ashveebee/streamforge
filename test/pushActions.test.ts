import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { pushBody } from '../server/services/notify.js';
import { createActionToken, forgetPushActions, RequestAlreadyDecided, resetPushActions, runPushAction } from '../server/services/pushActions.js';

describe('push actions', () => {
  let calls: [string, string, string][];
  const decide = async (id: string, d: string, by: string) => void calls.push([id, d, by]);
  beforeEach(() => {
    calls = [];
    resetPushActions();
  });

  test('a token decides its request once, as the device’s admin', async () => {
    const a = createActionToken('42', 'Alex');
    const b = createActionToken('42', 'Sam');
    assert.deepEqual(await runPushAction(a, 'approve', decide), { requestId: '42', by: 'Alex' });
    assert.deepEqual(calls, [['42', 'approve', 'Alex']]);
    // Every device's token for that request is spent.
    await assert.rejects(runPushAction(a, 'approve', decide), /expired or the request was already handled/);
    await assert.rejects(runPushAction(b, 'decline', decide), /already handled/);
    assert.equal(calls.length, 1);
  });

  test('tokens expire after a day; junk is refused', async () => {
    const now = Date.now();
    const a = createActionToken('7', 'Alex', now);
    await assert.rejects(runPushAction(a, 'decline', decide, now + 25 * 3600_000), /expired/);
    await assert.rejects(runPushAction('nope', 'decline', decide), /expired/);
    await assert.rejects(runPushAction(`pa_${'x'.repeat(32)}`, 'decline', decide), /expired/);
    assert.deepEqual(calls, []);
  });

  test('a failed decision keeps the token for another try', async () => {
    const a = createActionToken('9', 'Alex');
    await assert.rejects(runPushAction(a, 'approve', async () => Promise.reject(new Error('Seerr is down'))), /Seerr is down/);
    await runPushAction(a, 'approve', decide);
    assert.deepEqual(calls, [['9', 'approve', 'Alex']]);
  });

  test('a decision made elsewhere spends the buttons', async () => {
    const a = createActionToken('11', 'Alex');
    forgetPushActions('11');
    await assert.rejects(runPushAction(a, 'approve', decide), /already handled/);
    assert.deepEqual(calls, []);
  });

  test('a request found already decided spends its buttons for good', async () => {
    const a = createActionToken('13', 'Alex');
    await assert.rejects(runPushAction(a, 'approve', async () => Promise.reject(new RequestAlreadyDecided())), /already handled/);
    const b = createActionToken('14', 'Alex');
    const conflict = Object.assign(new Error('That request is already declined.'), { status: 409 });
    await assert.rejects(runPushAction(b, 'approve', async () => Promise.reject(conflict)), /already declined/);
    await assert.rejects(runPushAction(a, 'approve', decide), /expired or the request was already handled/);
    await assert.rejects(runPushAction(b, 'approve', decide), /expired or the request was already handled/);
    assert.deepEqual(calls, []);
  });

  test('a failed press doesn’t bring back buttons spent elsewhere meanwhile', async () => {
    const a = createActionToken('15', 'Alex');
    const failing = async () => {
      forgetPushActions('15');
      throw new Error('Seerr is down');
    };
    await assert.rejects(runPushAction(a, 'approve', failing), /Seerr is down/);
    await assert.rejects(runPushAction(a, 'approve', decide), /expired or the request was already handled/);
  });

  test('two presses at once decide only once', async () => {
    const a = createActionToken('12', 'Alex');
    const b = createActionToken('12', 'Sam');
    let release!: () => void;
    const slow = (id: string, d: string, by: string) => new Promise<void>((r) => (release = r)).then(() => void calls.push([id, d, by]));
    const first = runPushAction(a, 'approve', slow);
    await assert.rejects(runPushAction(b, 'decline', decide), /already handled/);
    release();
    await first;
    assert.deepEqual(calls, [['12', 'approve', 'Alex']]);
  });

  test('only request pushes get buttons, each with its own token', () => {
    assert.deepEqual(JSON.parse(pushBody({ title: 'Down', message: 'Sonarr' }, 'Alex')), { title: 'Down', body: 'Sonarr', url: '/' });
    const one = JSON.parse(pushBody({ title: 'New request', message: 'x', url: '/requests', request: { id: '5' } }, 'Alex'));
    const two = JSON.parse(pushBody({ title: 'New request', message: 'x', url: '/requests', request: { id: '5' } }, 'Sam'));
    assert.deepEqual(one.actions.map((a: { action: string }) => a.action), ['approve', 'decline']);
    assert.match(one.act, /^pa_/);
    assert.notEqual(one.act, two.act);
  });
});
