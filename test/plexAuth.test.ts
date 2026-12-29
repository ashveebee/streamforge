import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';

let pins: Map<number, { id: number; code: string; authToken: string | null }>;
let nextId = 100;
let pollCalls: { id: number; code: string | null; clientId: string | undefined }[];

const server = http.createServer((req, res) => {
  const u = new URL(req.url ?? '/', 'http://127.0.0.1');
  res.setHeader('Content-Type', 'application/json');
  if (req.method === 'POST' && u.pathname === '/api/v2/pins') {
    const id = ++nextId;
    const pin = { id, code: `CODE-${id}`, authToken: null };
    pins.set(id, pin);
    return res.end(JSON.stringify(pin));
  }
  const m = /^\/api\/v2\/pins\/(\d+)$/.exec(u.pathname);
  if (req.method === 'GET' && m) {
    const id = Number(m[1]);
    const code = u.searchParams.get('code');
    pollCalls.push({ id, code, clientId: req.headers['x-plex-client-identifier'] as string | undefined });
    const pin = pins.get(id);
    if (!pin || pin.code !== code) return res.writeHead(404).end(JSON.stringify({ error: 'not found' }));
    return res.end(JSON.stringify(pin));
  }
  res.writeHead(404).end();
});

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.PLEX_TV_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

beforeEach(() => {
  pins = new Map();
  pollCalls = [];
});

describe('plexAuth PIN flow', () => {
  test('clientConfig returns stable clientId and product info', async () => {
    const { clientConfig } = await import('../server/services/plexAuth.js');
    const a = clientConfig();
    const b = clientConfig();
    assert.equal(a.clientId, b.clientId);
    assert.match(a.clientId, /^streamforge-[0-9a-f]{24}$/);
    assert.equal(a.product, 'StreamForge');
  });

  test('registerPin registers a browser-created PIN, includes forwardUrl, and polls with code', async () => {
    const { clientConfig, registerPin, pollPin, finishPin } = await import('../server/services/plexAuth.js');
    pins.set(555, { id: 555, code: 'BROWSER-CODE', authToken: null });

    const { handle, authUrl } = registerPin(555, 'BROWSER-CODE', 'https://sf.example.invalid/plex-done');
    const frag = new URLSearchParams(authUrl.split('#?')[1]);
    assert.equal(frag.get('clientID'), clientConfig().clientId);
    assert.equal(frag.get('code'), 'BROWSER-CODE');
    assert.equal(frag.get('forwardUrl'), 'https://sf.example.invalid/plex-done');

    assert.equal(await pollPin(handle), undefined);
    assert.equal(pollCalls[0]?.id, 555);
    assert.equal(pollCalls[0]?.code, 'BROWSER-CODE');
    assert.equal(pollCalls[0]?.clientId, clientConfig().clientId);

    pins.get(555)!.authToken = 'plex-secret-token';
    assert.equal(await pollPin(handle), 'plex-secret-token');

    finishPin(handle);
    await assert.rejects(pollPin(handle), /expired/);
  });

  test('startPin creates a PIN server-side as fallback and polls with code', async () => {
    const { startPin, pollPin, finishPin } = await import('../server/services/plexAuth.js');
    const { handle, authUrl } = await startPin('https://sf.example.invalid/plex-done');
    const frag = new URLSearchParams(authUrl.split('#?')[1]);
    const code = frag.get('code')!;
    assert.match(code, /^CODE-\d+$/);
    assert.equal(frag.get('forwardUrl'), 'https://sf.example.invalid/plex-done');

    const pin = [...pins.values()].find((p) => p.code === code)!;
    assert.equal(await pollPin(handle), undefined);
    pin.authToken = 'server-pin-token';
    assert.equal(await pollPin(handle), 'server-pin-token');
    finishPin(handle);
  });
});
