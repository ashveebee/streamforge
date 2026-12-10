import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import { cache } from '../server/lib/cache.js';
import { describe as describeService, isComplete, saveSettings } from '../server/settings.js';
import { appProbe, extraOverview, pooledSpokarr, SPOKARR_LOCKOUT_MS, SPOKARR_RETRY_MS, spokarrClient, spokarrDecide, spokarrSessionCookie, summariseSpokarr } from '../server/services/extraApps.js';

/*
 * A mock Spokarr: it signs in with a username and password, hands out a
 * session cookie, and refuses everything else (401) without a valid one.
 */

let sessions = new Set<string>();
let logins = 0;
let role = 'admin';
let lockedOut = false;
let seen: { method: string; path: string; cookie?: string; contentType?: string; body?: unknown }[] = [];

const requests = [
  { id: 'a1', status: 'pending', createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', book: { title: 'Older', authors: ['Ann'], cover: 'https://m.media-amazon.com/x.jpg' }, requestedBy: { id: 'u1', username: 'sam' } },
  { id: 'a2', status: 'pending', createdAt: '2026-12-02T10:00:00.000Z', book: { title: 'Newer', authors: ['Bo', 'Cy'], cover: 'http://insecure/x.jpg' } },
  { id: 'a3', status: 'downloading', progress: 40, eta: '5m', stalled: true, createdAt: '2026-12-03T10:00:00.000Z', updatedAt: '2026-12-05T10:00:00.000Z', book: { title: 'Busy' } },
  { id: 'a4', status: 'available', progress: 100, createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-02T10:00:00.000Z', book: { title: 'Done' } },
  { id: 'a5', status: 'not_found', message: { code: 'nothing_found', params: {} }, createdAt: '2026-11-03T10:00:00.000Z', updatedAt: '2026-11-04T10:00:00.000Z', book: { title: 'Lost' } },
];

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d: Buffer) => (raw += d));
  req.on('end', () => {
    const path = req.url!.split('?')[0]!;
    const body = raw ? JSON.parse(raw) : undefined;
    const token = req.headers.cookie?.match(/spokarr_session=([^;]+)/)?.[1];
    seen.push({ method: req.method!, path, cookie: token, contentType: req.headers['content-type'], body });
    const send = (status: number, out?: unknown, headers: Record<string, string> = {}) =>
      void res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(out === undefined ? '' : JSON.stringify(out));

    if (req.method === 'GET' && path === '/api/health') return send(200, { ok: true, version: '1.4.0' });
    if (req.method === 'POST' && path === '/api/auth/login') {
      if (lockedOut) return send(429, { error: 'login_rate_limited', params: {} });
      const b = body as { username?: string; password?: string };
      if (b?.username !== 'alex' || b.password !== 'secret') return send(401, { error: 'login_failed', params: {} });
      const t = `tok${++logins}`;
      sessions.add(t);
      return send(200, { user: { username: 'alex', role, permissions: { manageRequests: role === 'admin' } } }, { 'Set-Cookie': `spokarr_session=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000` });
    }
    if (req.method === 'POST' && path === '/api/auth/logout') {
      if (token) sessions.delete(token);
      return send(200, { ok: true });
    }
    if (!token || !sessions.has(token)) return send(401, { error: 'unauthorized', params: {} });
    if (req.method !== 'GET' && !req.headers['content-type']?.startsWith('application/json')) return send(415, { error: 'unsupported_media_type' });
    if (req.method === 'GET' && path === '/api/requests') return send(200, requests);
    const m = path.match(/^\/api\/requests\/([^/]+)\/(approve|decline)$/);
    if (req.method === 'POST' && m?.[1] === 'nope') return send(403, { error: 'forbidden', params: {} });
    if (req.method === 'POST' && m?.[1] === 'done') return send(409, { error: 'already_requested', params: {} });
    if (req.method === 'POST' && m) return send(200, { ok: true });
    send(404);
  });
});

let base = '';
before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  saveSettings('spokarr', { url: base, username: 'alex', apiKey: 'secret' });
});
after(() => server.close());
beforeEach(() => {
  cache.delete('');
  seen = [];
  role = 'admin';
  lockedOut = false;
});

/** Another address for the same mock, so a Test gets its own client. */
const other = () => base.replace('127.0.0.1', 'localhost');
const loginCalls = () => seen.filter((x) => x.path === '/api/auth/login').length;

describe('Spokarr settings', () => {
  test('needs an address, a username and a password', () => {
    assert.equal(isComplete('spokarr', { url: base, apiKey: 'secret' }), false);
    assert.equal(isComplete('spokarr', { url: base, username: 'alex' }), false);
    assert.equal(isComplete('spokarr', { url: base, username: 'alex', apiKey: 'secret' }), true);
  });

  test('shows the username but no part of the password', () => {
    saveSettings('spokarr', { url: base, username: 'alex', apiKey: 'secret' });
    const d = describeService('spokarr') as Record<string, unknown>;
    assert.equal(d.username, 'alex');
    assert.equal(d.apiKeySet, true);
    assert.equal(d.apiKeyHint, '••••');
    assert.equal(JSON.stringify(d).includes('secret'), false);
    // Long passwords too: other services show a key's last four characters.
    saveSettings('spokarr', { url: base, username: 'alex', apiKey: 'CorrectHorse2024' });
    assert.equal(describeService('spokarr').apiKeyHint, '••••');
    saveSettings('spokarr', { url: base, username: 'alex', apiKey: 'secret' });
  });
});

describe('Spokarr sign-in', () => {
  test('reads the session cookie from Set-Cookie', () => {
    assert.equal(spokarrSessionCookie(['other=1; Path=/', 'spokarr_session=abc123; Path=/; HttpOnly']), 'abc123');
    assert.equal(spokarrSessionCookie(['other=1']), undefined);
  });

  test('the probe signs in once, then sends the cookie', async () => {
    const r = await appProbe('spokarr')!();
    assert.equal(r.version, '1.4.0');
    assert.equal(r.meta?.pending, 2);
    assert.deepEqual(r.issues.map((i) => i.message), ['A Spokarr download has stalled']);
    const login = seen.find((s) => s.path === '/api/auth/login');
    assert.deepEqual(login?.body, { username: 'alex', password: 'secret' });
    const list = seen.find((s) => s.path === '/api/requests');
    assert.match(list?.cookie ?? '', /^tok\d+$/);

    // The saved client keeps its session.
    seen = [];
    await appProbe('spokarr')!();
    assert.equal(seen.filter((s) => s.path === '/api/auth/login').length, 0);
  });

  test('signs in again when the session expires', async () => {
    await appProbe('spokarr')!();
    sessions = new Set();
    seen = [];
    await appProbe('spokarr')!();
    assert.deepEqual(
      seen.map((s) => `${s.method} ${s.path}`),
      ['GET /api/health', 'GET /api/requests', 'POST /api/auth/login', 'GET /api/requests'],
    );
  });

  test('a wrong password says so', async () => {
    await assert.rejects(appProbe('spokarr', { url: base, username: 'alex', apiKey: 'nope' })!(), /Sign-in failed/);
  });

  test('warns when the account can’t manage requests', async () => {
    role = 'user';
    const r = await appProbe('spokarr', { url: other(), username: 'alex', apiKey: 'secret' })!();
    assert.match(r.issues[0]!.message, /can’t manage requests/);
  });

  test('a refused sign-in isn’t retried until the wait is over', async () => {
    let t = 0;
    const c = spokarrClient({ url: base, username: 'alex', apiKey: 'wrong' }, () => t);
    await assert.rejects(c.get('/api/requests'), /Sign-in failed/);
    await assert.rejects(c.get('/api/requests'), /Sign-in failed/);
    await assert.rejects(c.get('/api/requests'), /Sign-in failed/);
    assert.equal(loginCalls(), 1);
    t += SPOKARR_RETRY_MS;
    await assert.rejects(c.get('/api/requests'), /Sign-in failed/);
    assert.equal(loginCalls(), 2);
    // A person pressing Test may try once more straight away.
    c.allowRetry();
    await assert.rejects(c.get('/api/requests'), /Sign-in failed/);
    assert.equal(loginCalls(), 3);
  });

  test('Spokarr’s lock is waited out, even by Test', async () => {
    let t = 0;
    lockedOut = true;
    const c = spokarrClient({ url: base, username: 'alex', apiKey: 'secret' }, () => t);
    await assert.rejects(c.get('/api/requests'), /15 minutes/);
    c.allowRetry();
    await assert.rejects(c.get('/api/requests'), /15 minutes/);
    t += SPOKARR_RETRY_MS;
    await assert.rejects(c.get('/api/requests'), /15 minutes/);
    assert.equal(loginCalls(), 1);
    lockedOut = false;
    t += SPOKARR_LOCKOUT_MS;
    assert.equal((await c.get<unknown[]>('/api/requests')).length, 5);
    assert.equal(loginCalls(), 2);
  });

  test('one client per account, kept when other apps’ settings change', async () => {
    const saved = pooledSpokarr({ url: base, username: 'alex', apiKey: 'secret' });
    assert.equal(pooledSpokarr({ url: base, username: 'alex', apiKey: 'secret' }), saved);
    assert.notEqual(pooledSpokarr({ url: other(), username: 'alex', apiKey: 'secret' }), saved);
    await appProbe('spokarr')!();
    saveSettings('tdarr', { url: 'http://tdarr:8265' });
    seen = [];
    const d = await extraOverview('spokarr');
    assert.equal(d.kind === 'spokarr' && d.canManage, true);
    assert.equal(loginCalls(), 0);
  });

  test('closing a client signs out of Spokarr', async () => {
    const c = spokarrClient({ url: base, username: 'alex', apiKey: 'secret' });
    await c.get('/api/requests');
    const token = seen.at(-1)!.cookie!;
    await c.close();
    assert.equal(sessions.has(token), false);
    assert.equal(seen.at(-1)?.path, '/api/auth/logout');
  });
});

describe('Spokarr overview and decisions', () => {
  test('groups requests and keeps only https covers', async () => {
    const d = await extraOverview('spokarr');
    assert.equal(d.kind, 'spokarr');
    if (d.kind !== 'spokarr') return;
    assert.deepEqual(d.counts, { total: 5, pending: 2, active: 1, available: 1, failed: 1 });
    // Oldest pending request first.
    assert.deepEqual(d.pending.map((r) => r.id), ['a1', 'a2']);
    assert.equal(d.pending[0]!.cover, 'https://m.media-amazon.com/x.jpg');
    assert.equal(d.pending[0]!.user, 'sam');
    assert.equal(d.pending[1]!.cover, undefined);
    assert.equal(d.pending[1]!.author, 'Bo, Cy');
    assert.equal(d.active[0]!.progress, 0.4);
    assert.equal(d.active[0]!.stalled, true);
    // Newest change first.
    assert.deepEqual(d.recent.map((r) => r.id), ['a5', 'a4']);
    assert.equal(d.recent[0]!.problem, 'nothing_found');
    assert.equal(d.recent[1]!.progress, undefined);
    assert.equal(d.canManage, true);
  });

  test('approve and decline post JSON with the session', async () => {
    await spokarrDecide('a1', 'approve');
    await spokarrDecide('a2', 'decline');
    const posts = seen.filter((s) => s.method === 'POST' && s.path.startsWith('/api/requests/'));
    assert.deepEqual(posts.map((s) => s.path), ['/api/requests/a1/approve', '/api/requests/a2/decline']);
    assert.ok(posts.every((s) => s.contentType?.startsWith('application/json') && s.cookie));
  });

  test('a refusal names Spokarr, not an API key', async () => {
    await assert.rejects(spokarrDecide('nope', 'approve'), /isn’t allowed to do that/);
    await assert.rejects(spokarrDecide('done', 'decline'), /already acted on this request/);
  });

  test('summarise copes with missing books', () => {
    const d = summariseSpokarr([{ id: 'x', status: 'pending', asin: 'B000' }], false);
    assert.equal(d.pending[0]!.title, 'B000');
    assert.equal(d.canManage, false);
  });
});
