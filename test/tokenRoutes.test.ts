import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import express from 'express';
import { requireAuth, requireCsrfHeader } from '../server/auth.js';
import { createToken } from '../server/services/tokens.js';
import type { Session } from '../server/lib/sessions.js';

/* requireAuth used inside a router mounted below /api, as authRouter uses it. */

let base = '';
let server: http.Server;
let secret = '';
before(async () => {
  const owner: Session = { id: 's', userId: 'u1', userName: 'Alex', isAdmin: false, token: 'jf', deviceId: 'd', createdAt: 0, expiresAt: Date.now() + 1e6, lastValidatedAt: Date.now(), method: 'local' };
  secret = createToken(owner, { kind: 'api', name: 'HA', readOnly: false }).secret;
  const app = express();
  app.use(express.json());
  app.use('/api', requireCsrfHeader);
  const auth = express.Router();
  auth.post('/mfa/setup', requireAuth, (_req, res) => res.json({ reached: true }));
  app.use('/api/auth', auth);
  const settings = express.Router();
  settings.post('/backup/restore', requireAuth, (_req, res) => res.json({ reached: true }));
  app.use('/api/settings', settings);
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const post = (path: string, auth: string) => fetch(base + path, { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: '{}' });

describe('API tokens through mounted routers', () => {
  test('an account route under /api/auth is refused', async () => {
    const r = await post('/api/auth/mfa/setup', `Bearer ${secret}`);
    assert.equal(r.status, 403);
  });

  test('a case-changed path to a blocked route is refused', async () => {
    const r = await post('/api/Settings/Backup/restore', `Bearer ${secret}`);
    assert.equal(r.status, 403);
  });

  test('a malformed bearer header gets no CSRF pass', async () => {
    const r = await post('/api/auth/mfa/setup', 'Bearer sf_x');
    assert.equal(r.status, 403);
    assert.match((await r.json() as { message: string }).message, /Missing request header/);
  });
});
