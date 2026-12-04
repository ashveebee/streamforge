import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startMockSilo, type MockSilo } from './helpers/mockSilo.js';

/*
 * Setup never leaves an unused key in Silo: two submissions at once make one
 * key, and a key made while another media server was set up is revoked.
 * Own file, so a fresh process and data directory.
 */

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), 'sf-silo-race-'));

let base = '';
let close: () => Promise<void>;
let servers: typeof import('../server/services/mediaServers.js');
let main: typeof import('../server/services/mainServer.js');

before(async () => {
  const express = (await import('express')).default;
  const { authRouter } = await import('../server/auth.js');
  servers = await import('../server/services/mediaServers.js');
  main = await import('../server/services/mainServer.js');
  const app = express();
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
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}

test('a key made while another media server was set up is revoked', async () => {
  let mock: MockSilo | undefined;
  mock = await startMockSilo({
    profiles: [{ id: '1', name: 'Alex', is_primary: true, pin: '1111' }],
    intercept: (req) => {
      // Just as Silo makes the key, someone finishes setting up Emby.
      if (req.method === 'POST' && req.url === '/api/v2/admin/api-keys' && !main.mediaReady()) {
        const srv = servers.addServer({ type: 'emby', name: 'Emby', url: 'http://emby.invalid', apiKey: 'x' });
        main.setMainServer('emby', srv.id);
      }
      return false;
    },
  });
  try {
    const start = await post('/silo/setup', { url: mock.url, username: 'admin', password: 'secret' });
    assert.equal(start.body.pinRequired, true);
    const r = await post('/silo/setup/pin', { setupId: start.body.setupId, pin: '1111' });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'already_configured');
    assert.equal(mock.log.filter((l) => l === 'POST /api/v2/admin/api-keys').length, 1);
    assert.ok(mock.log.includes('DELETE /api/v2/admin/api-keys/1'));
    assert.equal(mock.keys.size, 0, 'the unused key was revoked');
  } finally {
    await mock.close();
  }
});
