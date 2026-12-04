import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startMockSilo } from './helpers/mockSilo.js';

/* Two setup submissions at once (a double-click, two tabs) make one key. Own file: a fresh process. */

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), 'sf-silo-concurrent-'));

let base = '';
let close: () => Promise<void>;

before(async () => {
  const express = (await import('express')).default;
  const { authRouter } = await import('../server/auth.js');
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth`;
  close = () => new Promise((r) => server.close(() => r()));
});
after(() => close?.());

test('two setups submitted at once create exactly one key', async () => {
  const mock = await startMockSilo();
  try {
    const submit = () =>
      fetch(`${base}/silo/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: mock.url, username: 'admin', password: 'secret' }) }).then(async (r) => ({ status: r.status, body: (await r.json()) as { error?: string } }));
    const results = await Promise.all([submit(), submit(), submit()]);
    const ok = results.filter((r) => r.status === 200);
    assert.equal(ok.length, 1, JSON.stringify(results));
    for (const r of results.filter((x) => x.status !== 200)) assert.ok(['setup_in_progress', 'already_configured'].includes(r.body.error ?? ''), JSON.stringify(r));
    assert.equal(mock.keys.size, 1);
  } finally {
    await mock.close();
  }
});
