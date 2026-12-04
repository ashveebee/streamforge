import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { startMockSilo, type MockSilo } from './helpers/mockSilo.js';
import * as silo from '../server/services/silo.js';
import * as siloSetup from '../server/services/siloSetup.js';
import { UpstreamError } from '../server/lib/http.js';

const PIN_PROFILES = () => [
  { id: '1', name: 'Alex', is_primary: true, pin: '4321' },
  { id: '2', name: 'Kids' },
];

let mock: MockSilo;
afterEach(async () => {
  siloSetup._reset();
  await mock?.close();
});

/** Runs start() and expects the PIN step. */
async function startPin(m: MockSilo) {
  const r = await siloSetup.start(m.url, 'Silo', 'admin', 'secret');
  assert.equal(r.step, 'pin');
  return r as Extract<siloSetup.StartResult, { step: 'pin' }>;
}

async function rejectsWith(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof silo.SiloSetupError, `expected SiloSetupError ${code}, got ${String(err)}`);
    assert.equal(err.code, code);
    return true;
  });
}

describe('account authentication', () => {
  test('1. a Silo admin signs in and keeps the access and refresh tokens', async () => {
    mock = await startMockSilo();
    const r = await siloSetup.start(mock.url, 'Silo', 'admin', 'secret');
    assert.equal(r.step, 'ready');
    if (r.step !== 'ready') return;
    assert.equal(r.ctx.auth.accessToken, 'at_1');
    assert.equal(r.ctx.auth.refreshToken, 'rt_1');
    assert.ok(r.ctx.accessExpires && r.ctx.accessExpires > Date.now());
  });

  test('2. a wrong password is reported as one (401), and nothing else is', async () => {
    mock = await startMockSilo();
    await assert.rejects(siloSetup.start(mock.url, 'Silo', 'admin', 'wrong'), (err: unknown) => err instanceof UpstreamError && err.status === 401);
    assert.deepEqual(mock.log, ['POST /api/v2/auth/login']);
  });

  test('a non-admin account is refused, and its Silo session ended', async () => {
    mock = await startMockSilo({ role: 'user' });
    await rejectsWith(siloSetup.start(mock.url, 'Silo', 'admin', 'secret'), 'forbidden');
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(mock.loggedOut, ['at_1']);
  });
});

describe('primary profile', () => {
  test('3. the profile flagged is_primary is used, not the first one listed', async () => {
    mock = await startMockSilo({ profiles: [{ id: 'k', name: 'Kids' }, { id: 'p', name: 'Alex', is_primary: true }] });
    const r = await siloSetup.start(mock.url, 'Silo', 'admin', 'secret');
    assert.equal(r.step, 'ready');
    if (r.step === 'ready') assert.deepEqual(r.ctx.profile, { id: 'p' });
  });

  test('4. a primary profile without a PIN goes straight to the key, as that profile', async () => {
    mock = await startMockSilo();
    const r = await siloSetup.start(mock.url, 'Silo', 'admin', 'secret');
    assert.equal(r.step, 'ready');
    if (r.step !== 'ready') return;
    const key = await siloSetup.createKey(r.ctx);
    assert.equal(key.key, 'sa_mock_1');
    assert.deepEqual(mock.keys.get('1')?.scopes, []);
    assert.equal(mock.pinChecks.size, 0);
  });

  test('5. a primary profile with a PIN asks for it, and names the profile', async () => {
    mock = await startMockSilo({ profiles: PIN_PROFILES() });
    const r = await startPin(mock);
    assert.equal(r.profileName, 'Alex');
    assert.match(r.setupId, /^[\w-]{20,}$/);
    // Nothing was tried yet: no PIN check, no key.
    assert.equal(mock.pinChecks.size, 0);
    assert.equal(mock.keys.size, 0);
  });

  test('9. profiles but none flagged primary is an error, not a guess', async () => {
    mock = await startMockSilo({ profiles: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] });
    await rejectsWith(siloSetup.start(mock.url, 'Silo', 'admin', 'secret'), 'no_primary_profile');
    assert.equal(mock.keys.size, 0);
  });

  test('10. with several profiles and a PIN-locked primary, setup never falls back to another profile', async () => {
    mock = await startMockSilo({ profiles: [{ id: 'free', name: 'No PIN' }, { id: '1', name: 'Alex', is_primary: true, pin: '4321' }, { id: '3', name: 'Guest' }] });
    const r = await startPin(mock);
    const ctx = await siloSetup.submitPin(r.setupId, '4321');
    assert.deepEqual(ctx.profile, { id: '1', token: 'pvt_1_1' });
    await siloSetup.createKey(ctx);
    assert.equal(mock.keys.size, 1);
  });

  test('an account with no profiles creates the key without a profile', async () => {
    mock = await startMockSilo({ profiles: [] });
    const r = await siloSetup.start(mock.url, 'Silo', 'admin', 'secret');
    assert.equal(r.step, 'ready');
    if (r.step !== 'ready') return;
    assert.equal(r.ctx.profile, undefined);
    assert.equal((await siloSetup.createKey(r.ctx)).key, 'sa_mock_1');
  });
});

describe('PIN verification', () => {
  test('6. the right PIN unlocks the profile and the key is created with its token', async () => {
    mock = await startMockSilo({ profiles: PIN_PROFILES() });
    const r = await startPin(mock);
    const ctx = await siloSetup.submitPin(r.setupId, '4321');
    assert.equal(ctx.profile?.token, 'pvt_1_1');
    const key = await siloSetup.createKey(ctx);
    assert.equal(key.key, 'sa_mock_1');
    assert.equal(mock.pinChecks.get('1'), 1);
    // The handle is single-use.
    await rejectsWith(siloSetup.submitPin(r.setupId, '4321'), 'setup_expired');
  });

  test('7. a wrong PIN is checked once, never retried, and the setup can try again', async () => {
    mock = await startMockSilo({ profiles: PIN_PROFILES() });
    const r = await startPin(mock);
    await rejectsWith(siloSetup.submitPin(r.setupId, '0000'), 'pin_incorrect');
    assert.equal(mock.pinChecks.get('1'), 1);
    assert.equal(mock.keys.size, 0);
    const ctx = await siloSetup.submitPin(r.setupId, '4321');
    assert.ok(ctx.profile?.token);
    assert.equal(mock.pinChecks.get('1'), 2);
  });

  test('8. five wrong PINs lock the profile; the lockout and Retry-After come through, and nothing is retried', async () => {
    mock = await startMockSilo({ profiles: PIN_PROFILES() });
    const r = await startPin(mock);
    for (let i = 0; i < 5; i++) await rejectsWith(siloSetup.submitPin(r.setupId, '0000'), 'pin_incorrect');
    await assert.rejects(siloSetup.submitPin(r.setupId, '4321'), (err: unknown) => {
      assert.ok(err instanceof silo.SiloSetupError);
      assert.equal(err.code, 'pin_locked');
      assert.equal(err.status, 429);
      assert.ok(err.retryAfter && err.retryAfter > 200 && err.retryAfter <= 300);
      return true;
    });
    assert.equal(mock.pinChecks.get('1'), 6);
    assert.equal(mock.keys.size, 0);
  });

  test('starting over ends the pending Silo session', async () => {
    mock = await startMockSilo({ profiles: PIN_PROFILES() });
    const r = await startPin(mock);
    siloSetup.cancel(r.setupId);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(mock.loggedOut, ['at_1']);
    await rejectsWith(siloSetup.submitPin(r.setupId, '4321'), 'setup_expired');
    assert.equal(mock.pinChecks.size, 0);
  });

  test('an unknown or expired handle is refused without calling Silo', async () => {
    mock = await startMockSilo({ profiles: PIN_PROFILES() });
    await rejectsWith(siloSetup.submitPin('nope', '4321'), 'setup_expired');
    assert.equal(mock.log.length, 0);
  });

  test('the PIN goes to Silo in the verify-pin body only', async () => {
    mock = await startMockSilo({ profiles: PIN_PROFILES() });
    const r = await startPin(mock);
    await siloSetup.createKey(await siloSetup.submitPin(r.setupId, '4321'));
    const withPin = mock.bodies.map((b, i) => [mock.log[i], b] as const).filter(([, b]) => b.includes('4321'));
    assert.deepEqual(withPin.map(([l]) => l), ['POST /api/v2/profiles/1/verify-pin']);
  });
});

describe('expiry', () => {
  test('11. an expired access token is refreshed once, and the key still gets made', async () => {
    mock = await startMockSilo({ profiles: PIN_PROFILES() });
    const r = await startPin(mock);
    const ctx = await siloSetup.submitPin(r.setupId, '4321');
    mock.expireAccessToken();
    const key = await siloSetup.createKey(ctx);
    assert.equal(key.key, 'sa_mock_1');
    assert.equal(ctx.auth.accessToken, 'at_2');
    assert.equal(ctx.auth.refreshToken, 'rt_2');
    assert.equal(mock.log.filter((l) => l === 'POST /api/v2/auth/refresh').length, 1);
  });

  test('11b. an expired access token at the PIN step renews the session but does not resend the PIN', async () => {
    mock = await startMockSilo({ profiles: PIN_PROFILES() });
    const r = await startPin(mock);
    mock.expireAccessToken();
    await rejectsWith(siloSetup.submitPin(r.setupId, '4321'), 'session_renewed');
    // Silo's auth gate refused it, so Silo counted no attempt, and none was resent.
    assert.equal(mock.pinChecks.get('1') ?? 0, 0);
    assert.equal(mock.log.filter((l) => l.endsWith('/verify-pin')).length, 1);
    const ctx = await siloSetup.submitPin(r.setupId, '4321');
    assert.ok(ctx.profile?.token);
  });

  test('12. an expired profile token asks for the PIN again under a new handle', async () => {
    mock = await startMockSilo({ profiles: PIN_PROFILES() });
    const r = await startPin(mock);
    const ctx = await siloSetup.submitPin(r.setupId, '4321');
    mock.expireProfileTokens();
    let again: siloSetup.PinRequiredAgain | undefined;
    await assert.rejects(siloSetup.createKey(ctx), (err: unknown) => {
      assert.ok(err instanceof siloSetup.PinRequiredAgain);
      again = err;
      return true;
    });
    assert.equal(again!.profileName, 'Alex');
    assert.notEqual(again!.setupId, r.setupId);
    assert.equal(mock.keys.size, 0);
    const ctx2 = await siloSetup.submitPin(again!.setupId, '4321');
    assert.equal((await siloSetup.createKey(ctx2)).key, 'sa_mock_1');
  });

  test('a refused refresh ends the setup', async () => {
    mock = await startMockSilo({ profiles: PIN_PROFILES() });
    const r = await startPin(mock);
    const ctx = await siloSetup.submitPin(r.setupId, '4321');
    mock.expireAccessToken();
    ctx.auth.refreshToken = 'stale';
    await rejectsWith(siloSetup.createKey(ctx), 'setup_expired');
  });
});

describe('API key', () => {
  test('13. Silo refusing the key is reported as a refusal, never as a wrong password', async () => {
    mock = await startMockSilo({
      intercept: (req, res) => {
        if (req.method !== 'POST' || req.url !== '/api/v2/admin/api-keys') return false;
        res.writeHead(403, { 'content-type': 'application/problem+json' });
        res.end(JSON.stringify({ type: 'https://siloserver.org/docs/api/v2/problems/permission_denied', title: 'Permission denied', status: 403, detail: 'Demo servers cannot create keys', instance: 'urn:silo:request:1' }));
        return true;
      },
    });
    const r = await siloSetup.start(mock.url, 'Silo', 'admin', 'secret');
    if (r.step !== 'ready') throw new Error('expected ready');
    await assert.rejects(siloSetup.createKey(r.ctx), (err: unknown) => {
      assert.ok(err instanceof silo.SiloSetupError);
      assert.equal(err.code, 'key_refused');
      assert.match(err.message, /Demo servers cannot create keys/);
      return true;
    });
  });

  test('13b. a server error from key creation is passed on without a 401 status', async () => {
    mock = await startMockSilo({
      intercept: (req, res) => {
        if (req.method !== 'POST' || req.url !== '/api/v2/admin/api-keys') return false;
        res.writeHead(500, { 'content-type': 'text/html' });
        res.end('<html>' + 'x'.repeat(1000) + '</html>');
        return true;
      },
    });
    const r = await siloSetup.start(mock.url, 'Silo', 'admin', 'secret');
    if (r.step !== 'ready') throw new Error('expected ready');
    await assert.rejects(siloSetup.createKey(r.ctx), (err: unknown) => {
      assert.ok(err instanceof UpstreamError);
      assert.equal(err.status, undefined);
      assert.doesNotMatch(err.message, /<html>/);
      return true;
    });
  });

  test('revokeKey deletes a key setup could not use', async () => {
    mock = await startMockSilo({ profiles: PIN_PROFILES() });
    const r = await startPin(mock);
    const ctx = await siloSetup.submitPin(r.setupId, '4321');
    const { id } = await siloSetup.createKey(ctx);
    assert.equal(mock.keys.size, 1);
    assert.equal(await siloSetup.revokeKey(ctx, id), true);
    assert.equal(mock.keys.size, 0);
  });
});

describe('profile list reads', () => {
  let calls = 0;
  beforeEach(() => (calls = 0));

  test('a 429 on the profile list is retried', async () => {
    mock = await startMockSilo({
      intercept: (req, res) => {
        if (req.url !== '/api/v2/profiles' || calls++ > 0) return false;
        res.writeHead(429, { 'retry-after': '0', 'content-type': 'application/problem+json' });
        res.end(JSON.stringify({ type: 'https://siloserver.org/docs/api/v2/problems/rate_limited', title: 'Rate limited', status: 429, detail: 'Slow down', instance: 'x' }));
        return true;
      },
    });
    const r = await siloSetup.start(mock.url, 'Silo', 'admin', 'secret');
    assert.equal(r.step, 'ready');
    assert.equal(mock.log.filter((l) => l === 'GET /api/v2/profiles').length, 2);
  });
});
