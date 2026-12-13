import assert from 'node:assert/strict';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { requestRaw, UpstreamError } from '../server/lib/http.js';
import { rtorrent } from '../server/services/clients/rtorrent.js';
import type { ClientConfig } from '../server/services/clients/types.js';

/* A throwaway self-signed certificate for localhost, valid until 2126. Test-only: never trusted anywhere. */
const KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgUKX+nA3B7nnRaFgT
50zR0Uupoda8Ak5L59tzUG0wUT6hRANCAAQYiSLPCsqFXsbz74NE0yl97jcm4LEe
wWQM2jbXmuY/IoqDHHbJSmXlG0WXehdoYSJh84kRrufP53rPK6AcUutw
-----END PRIVATE KEY-----`;
const CERT = `-----BEGIN CERTIFICATE-----
MIIBnDCCAUGgAwIBAgIUMvbQWG7Byhk3UhdWrfYKib62qzowCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJbG9jYWxob3N0MCAXDTI2MTIxMzA4NTAwMVoYDzIxMjYxMTE5
MDg1MDAxWjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwWTATBgcqhkjOPQIBBggqhkjO
PQMBBwNCAAQYiSLPCsqFXsbz74NE0yl97jcm4LEewWQM2jbXmuY/IoqDHHbJSmXl
G0WXehdoYSJh84kRrufP53rPK6AcUutwo28wbTAdBgNVHQ4EFgQU8H0DjoLwddZP
ZwIHmsk4+5eWWkAwHwYDVR0jBBgwFoAU8H0DjoLwddZPZwIHmsk4+5eWWkAwDwYD
VR0TAQH/BAUwAwEB/zAaBgNVHREEEzARgglsb2NhbGhvc3SHBH8AAAEwCgYIKoZI
zj0EAwIDSQAwRgIhAOwkfLyxtEalDGT3CYkeGE1szWd9PI4+oDCOKiZ3nDf2AiEA
yhx15+w2TjDugrwavmFQCnfNRbd1eWSkWK9+hgUgAGg=
-----END CERTIFICATE-----`;

const VERSION_REPLY = '<?xml version="1.0"?><methodResponse><params><param><value><string>0.9.8</string></value></param></params></methodResponse>';

describe('download clients with self-signed HTTPS certificates', () => {
  let server: https.Server;
  let base = '';
  before(async () => {
    server = https.createServer({ key: KEY, cert: CERT }, (req, res) => {
      req.resume();
      req.on('end', () => {
        if (req.url === '/moved') return res.writeHead(307, { Location: '/RPC2' }).end();
        if (req.url === '/away') return res.writeHead(302, { Location: 'https://example.invalid/RPC2' }).end();
        res.setHeader('Content-Type', 'text/xml');
        res.end(VERSION_REPLY);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((r) => server.close(() => r())));

  const client = (skipTlsVerify?: boolean): ClientConfig => ({ id: 'x', type: 'rtorrent', name: 'rt', url: base, skipTlsVerify, enabled: true, createdAt: '' });

  test('certificates are still checked by default', async () => {
    await assert.rejects(requestRaw(`${base}/RPC2`), (err: unknown) => err instanceof UpstreamError && /TLS error/.test(err.message));
    await assert.rejects(rtorrent(client()).version(), /TLS error/);
  });

  test('insecureTls accepts a self-signed certificate', async () => {
    const res = await requestRaw(`${base}/RPC2`, { method: 'POST', rawBody: 'x', insecureTls: true });
    assert.equal(res.status, 200);
    assert.match(await res.text(), /0\.9\.8/);
  });

  test('an rTorrent client with skipTlsVerify connects', async () => {
    assert.equal(await rtorrent(client(true)).version(), '0.9.8');
  });

  test('skipping verification for one client leaves the others checked', async () => {
    await rtorrent(client(true)).version();
    await assert.rejects(rtorrent(client(false)).version(), /TLS error/);
  });

  test('same-origin redirects are followed, others are not', async () => {
    const moved = await requestRaw(`${base}/moved`, { method: 'POST', rawBody: 'x', insecureTls: true });
    assert.equal(moved.status, 200);
    assert.match(await moved.text(), /0\.9\.8/);
    const away = await requestRaw(`${base}/away`, { insecureTls: true });
    assert.equal(away.status, 302);
  });
});
