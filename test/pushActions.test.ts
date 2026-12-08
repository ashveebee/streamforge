import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { pushBody } from '../server/services/notify.js';
import { createActionToken, resetPushActions, runPushAction } from '../server/services/pushActions.js';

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

  test('only request pushes get buttons, each with its own token', () => {
    assert.deepEqual(JSON.parse(pushBody({ title: 'Down', message: 'Sonarr' }, 'Alex')), { title: 'Down', body: 'Sonarr', url: '/' });
    const one = JSON.parse(pushBody({ title: 'New request', message: 'x', url: '/requests', request: { id: '5' } }, 'Alex'));
    const two = JSON.parse(pushBody({ title: 'New request', message: 'x', url: '/requests', request: { id: '5' } }, 'Sam'));
    assert.deepEqual(one.actions.map((a: { action: string }) => a.action), ['approve', 'decline']);
    assert.match(one.act, /^pa_/);
    assert.notEqual(one.act, two.act);
  });
});
