import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { startMockSilo, type MockSilo } from './helpers/mockSilo.js';

/*
 * The setup routes end to end: StreamForge's real auth router, on a fresh
 * data directory, talking to the mock Silo over HTTP. Each test file runs in
 * its own process, so the data directory and module state are this file's.
 */

const dataDir = mkdtempSync(path.join(tmpdir(), 'sf-silo-setup-'));
process.env.DATA_DIR = dataDir;

let base = '';
let close: () => Promise<void>;
let mediaReady: () => boolean;
let describeServers: () => { type: string; url: string; apiKey?: string }[];

before(async () => {
  const express = (await import('express')).default;
  const { authRouter } = await import('../server/auth.js');
  ({ mediaReady } = await import('../server/services/mainServer.js'));
  ({ describeServers } = (await import('../server/services/mediaServers.js')) as unknown as { describeServers: typeof describeServers });
  const app = express();
  app.set('trust proxy', false);
  app.use(express.json());
  app.use('/api/auth', authRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth`;
  close = () => new Promise((r) => server.close(() => r()));
});
after(() => close?.());

async function post(p: string, body: unknown) {
  const res = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown>, headers: res.headers };
}

/** Every file under the data directory, read as text. */
function dataFiles() {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else out.push(readFileSync(f).toString('latin1'));
    }
  };
  walk(dataDir);
  return out.join('\n');
}

describe('Silo first-run setup routes', () => {
  let mock: MockSilo;
  before(async () => {
    mock = await startMockSilo({ profiles: [{ id: '1', name: 'Alex', is_primary: true, pin: '482915' }, { id: '2', name: 'Kids' }] });
  });
  after(() => mock.close());

  test('a wrong password answers 401 invalid_credentials', async () => {
    const r = await post('/silo/setup', { url: mock.url, username: 'admin', password: 'nope' });
    assert.equal(r.status, 401);
    assert.equal(r.body.error, 'invalid_credentials');
  });

  let setupId = '';
  test('a PIN-locked primary profile answers with the PIN step, and no Silo token reaches the browser', async () => {
    const r = await post('/silo/setup', { url: mock.url, username: 'admin', password: 'secret' });
    assert.equal(r.status, 200);
    assert.equal(r.body.pinRequired, true);
    assert.equal(r.body.profileName, 'Alex');
    setupId = String(r.body.setupId);
    const raw = JSON.stringify(r.body);
    assert.doesNotMatch(raw, /at_\d|rt_\d|pvt_/);
    assert.equal(r.headers.get('set-cookie'), null);
    assert.equal(mock.keys.size, 0);
  });

  test('a wrong PIN answers 403 pin_incorrect (not 401), and the setup stays open', async () => {
    const r = await post('/silo/setup/pin', { setupId, pin: '000000' });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, 'pin_incorrect');
    assert.equal(mock.pinChecks.get('1'), 1);
  });

  test('the right PIN finishes setup: one key, made as the primary profile, and the admin is signed in', async () => {
    const r = await post('/silo/setup/pin', { setupId, pin: '482915' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok((r.body.user as { isAdmin?: boolean }).isAdmin);
    assert.ok(r.headers.get('set-cookie'));
    assert.equal(mock.keys.size, 1);
    assert.ok(mediaReady());
    const srv = describeServers().find((s) => s.type === 'silo');
    assert.equal(srv?.url, mock.url);
  });

  test('neither the password nor the PIN is stored anywhere in the data directory', () => {
    const all = dataFiles();
    assert.doesNotMatch(all, /482915/);
    assert.doesNotMatch(all, /secret/);
    assert.doesNotMatch(all, /pvt_1_/);
  });

  test('14. retrying setup after it worked creates no second key', async () => {
    const again = await post('/silo/setup', { url: mock.url, username: 'admin', password: 'secret' });
    assert.equal(again.status, 409);
    assert.equal(again.body.error, 'already_configured');
    const pinAgain = await post('/silo/setup/pin', { setupId, pin: '482915' });
    assert.equal(pinAgain.status, 409);
    assert.equal(mock.keys.size, 1);
    assert.equal(mock.log.filter((l) => l === 'POST /api/v2/admin/api-keys').length, 1);
  });
});
