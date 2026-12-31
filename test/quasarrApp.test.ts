import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import {
  quasarrClient,
  quasarrOverview,
  quasarrProbe,
  quasarrRemoveDownload,
  quasarrRetryDownload,
  quasarrUrl,
  resolveInteractionUrl,
} from '../server/services/quasarr.js';

const API_KEY = 'quasarr-app-test-key';
let calls: { method: string; url: string; apiKey?: string }[];
let rootBody: unknown;
let healthBody: unknown;
let downloads: unknown[];
let sources: unknown[];

let server: http.Server;
let base: string;

before(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (u.searchParams.has('apikey')) {
      return res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { code: 'api_key_in_query' } }));
    }
    const key = req.headers['x-api-key'] as string | undefined;
    if (key !== API_KEY) {
      return res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { code: 'forbidden' } }));
    }
    calls.push({ method: req.method ?? 'GET', url: req.url ?? '', apiKey: key });
    const json = (status: number, body: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));

    if (req.method === 'GET' && u.pathname === '/api/v1') return json(200, rootBody);
    if (req.method === 'GET' && u.pathname === '/api/v1/health') return json(200, healthBody);
    if (req.method === 'GET' && u.pathname === '/api/v1/downloads') {
      return json(200, { items: downloads, total: downloads.length, offset: 0, limit: 500, downloader_connected: true });
    }
    if (req.method === 'GET' && u.pathname === '/api/v1/sources') return json(200, { items: sources });
    if (req.method === 'GET' && u.pathname === '/api/v1/categories') return json(200, { download: ['movies', 'tv'] });

    const del = /^\/api\/v1\/downloads\/([^/]+)$/.exec(u.pathname);
    if (req.method === 'DELETE' && del) {
      return res.writeHead(204).end();
    }
    const retry = /^\/api\/v1\/downloads\/([^/]+)\/retry$/.exec(u.pathname);
    if (req.method === 'POST' && retry) {
      return json(202, { download: { id: decodeURIComponent(retry[1]!), state: 'queued' } });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

beforeEach(() => {
  calls = [];
  rootBody = {
    api: 'ddl',
    api_version: '1.0.0',
    server: { name: 'Quasarr', version: '9.1.9' },
    capabilities: { interactions: { types: ['captcha'], automatic_captcha_solving: false } },
  };
  healthBody = {
    status: 'ok',
    checks: {
      haul: { ok: true },
      sources: { ok: true, configured: 2, with_issues: ['yy'] },
      movie_search_metadata: { ok: true },
      tv_search_metadata: { ok: true },
      automatic_captcha_solving: { ok: true, active: false },
    },
  };
  downloads = [
    {
      id: 'Quasarr_tv_cap1',
      title: 'Synthetic.Show.S01E01.1080p',
      category: 'tv',
      state: 'awaiting_interaction',
      stage: 'link_decryption',
      progress: { total_bytes: 1_500_000_000, downloaded_bytes: null, percent: null, eta_seconds: null },
      interaction_required: true,
      interaction: {
        type: 'captcha',
        url: `${base}/captcha?package_id=Quasarr_tv_cap1`,
        automatic_solving: 'unavailable',
        link_protections: ['filecrypt'],
        mirrors: ['ddownload', 'rapidgator'],
      },
      retryable: false,
      import_ready: false,
      source: { key: 'xx' },
      created_at: '2026-12-28T10:00:00Z',
    },
    {
      id: 'Quasarr_movies_fail1',
      title: 'Synthetic.Movie.2026.2160p',
      category: 'movies',
      state: 'failed',
      stage: 'link_resolution',
      progress: { total_bytes: null, downloaded_bytes: null, percent: null, eta_seconds: null },
      interaction_required: false,
      interaction: null,
      retryable: true,
      import_ready: false,
      error: { code: 'link_resolution_failed', message: 'No working mirror' },
      source: { key: 'yy' },
      created_at: '2026-12-28T09:00:00Z',
    },
  ];
  sources = [
    { key: 'xx', language: 'de', categories: [2000, 5000], requires_login: false, issue: null },
    { key: 'yy', language: 'en', categories: [5000], requires_login: true, issue: { operation: 'search', since: '2026-12-28T08:00:00Z' } },
  ];
});

describe('quasarr helpers', () => {
  test('quasarrUrl normalizes trailing slashes and /api(/v1)', () => {
    assert.equal(quasarrUrl('http://quasarr:8080/'), 'http://quasarr:8080');
    assert.equal(quasarrUrl('http://quasarr:8080/api/v1/'), 'http://quasarr:8080');
  });

  test('resolveInteractionUrl rewrites internal base URL to publicUrl', () => {
    assert.equal(
      resolveInteractionUrl('http://quasarr:8080/captcha?package_id=1', 'http://quasarr:8080', 'https://quasarr.example.invalid'),
      'https://quasarr.example.invalid/captcha?package_id=1',
    );
    assert.equal(
      resolveInteractionUrl('https://quasarr.example.invalid/captcha?package_id=1', 'http://quasarr:8080', 'https://quasarr.example.invalid'),
      'https://quasarr.example.invalid/captcha?package_id=1',
    );
  });
});

describe('quasarr app service', () => {
  test('probes version and reports source and downloader health issues', async () => {
    const c = quasarrClient({ url: base, apiKey: API_KEY });
    const probe = await quasarrProbe(c);
    assert.equal(probe.version, '9.1.9');
    assert.equal(probe.issues.length, 1);
    assert.match(probe.issues[0]!.message, /YY/);

    healthBody = { status: 'unavailable', checks: { haul: { ok: false } } };
    const down = await quasarrProbe(c);
    assert.equal(down.issues[0]?.level, 'error');
    assert.match(down.issues[0]?.message ?? '', /Haul is disconnected/);
  });

  test('returns full overview with CAPTCHAs, downloads, sources and rewritten public URL', async () => {
    const c = quasarrClient({ url: base, publicUrl: 'https://quasarr.example.invalid', apiKey: API_KEY });
    const d = await quasarrOverview(c);
    assert.equal(d.version, '9.1.9');
    assert.equal(d.webUrl, 'https://quasarr.example.invalid');
    assert.equal(d.downloaderConnected, true);
    assert.deepEqual(d.health.downloader, { name: 'Haul', ok: true });
    assert.equal(d.summary.captchas, 1);
    assert.equal(d.summary.failed, 1);
    assert.equal(d.summary.healthySources, 1);
    assert.equal(d.summary.issueSources, 1);
    assert.equal(d.captchas[0]!.interaction?.url, 'https://quasarr.example.invalid/captcha?package_id=Quasarr_tv_cap1');
    assert.deepEqual(d.captchas[0]!.interaction?.mirrors, ['ddownload', 'rapidgator']);
    assert.equal(d.downloads[1]!.retryable, true);
    assert.equal(d.downloads[1]!.error, 'No working mirror');
  });

  test('removes and retries downloads through /api/v1', async () => {
    const c = quasarrClient({ url: base, apiKey: API_KEY });
    await quasarrRemoveDownload('Quasarr_tv_cap1', false, c);
    assert.ok(calls.some((x) => x.method === 'DELETE' && x.url === '/api/v1/downloads/Quasarr_tv_cap1?delete_data=false'));

    await quasarrRetryDownload('Quasarr_movies_fail1', c);
    assert.ok(calls.some((x) => x.method === 'POST' && x.url === '/api/v1/downloads/Quasarr_movies_fail1/retry'));
  });
});
