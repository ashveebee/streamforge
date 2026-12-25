import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import { HttpError } from '../server/lib/handle.js';
import { quasarr, quasarrItem, QuasarrSpeedTracker, quasarrUrl, type DdlDownload } from '../server/services/clients/quasarr.js';
import type { ClientConfig } from '../server/services/clients/types.js';

/* ---------------------------- a mock Quasarr DDL API --------------------------- */

const API_KEY = 'quasarr-test-key';
let calls: { method: string; url: string; apiKey?: string }[];
let downloads: DdlDownload[];
let downloaderConnected: boolean;
let rootBody: unknown;

const dl = (id: string, title: string, over: Partial<DdlDownload> = {}): DdlDownload => ({
  id,
  title,
  category: 'tv',
  state: 'downloading',
  stage: 'downloading',
  progress: { total_bytes: 1_000_000_000, downloaded_bytes: 200_000_000, percent: 20, eta_seconds: 80 },
  interaction_required: false,
  interaction: null,
  error: null,
  created_at: '2026-12-25T10:00:00Z',
  ...over,
});

let server: http.Server;
let base: string;

before(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    // Match Quasarr's real rule: reject API keys in query params.
    if (u.searchParams.has('apikey')) {
      return res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { code: 'api_key_in_query', message: 'Use X-Api-Key header' } }));
    }
    const key = req.headers['x-api-key'] as string | undefined;
    if (key !== API_KEY) {
      return res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { code: 'forbidden', message: 'Wrong API key' } }));
    }
    calls.push({ method: req.method ?? 'GET', url: req.url ?? '', apiKey: key });
    const json = (status: number, body: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));

    if (req.method === 'GET' && u.pathname === '/api/v1') return json(200, rootBody);
    if (req.method === 'GET' && u.pathname === '/api/v1/downloads') {
      return json(200, { items: downloads, total: downloads.length, offset: 0, limit: 500, downloader_connected: downloaderConnected });
    }
    const del = /^\/api\/v1\/downloads\/([^/]+)$/.exec(u.pathname);
    if (req.method === 'DELETE' && del) {
      const id = decodeURIComponent(del[1]!);
      downloads = downloads.filter((d) => d.id !== id);
      return res.writeHead(204).end();
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

beforeEach(() => {
  calls = [];
  downloaderConnected = true;
  rootBody = { api: 'ddl', api_version: '1.0.0', server: { name: 'Quasarr', version: '9.1.9' } };
  downloads = [
    dl('Quasarr_tv_0123456789abcdef0123456789abcdef', 'Synthetic.Show.S01E01.1080p'),
    dl('Quasarr_movies_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'Synthetic.Movie.2026.2160p', {
      category: 'movies',
      state: 'awaiting_interaction',
      stage: 'link_decryption',
      progress: { total_bytes: 5_000_000_000, downloaded_bytes: null, percent: null, eta_seconds: null },
      interaction_required: true,
      interaction: { type: 'captcha', url: 'http://quasarr.invalid:8080/captcha', automatic_solving: 'unavailable' },
    }),
    dl('Quasarr_tv_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'Synthetic.Extracting.S01E02', {
      state: 'extracting',
      stage: 'extraction',
      progress: { total_bytes: 800_000_000, downloaded_bytes: 800_000_000, percent: 100, eta_seconds: null },
    }),
    dl('Quasarr_tv_cccccccccccccccccccccccccccccccc', 'Synthetic.Failed.S01E03', {
      state: 'failed',
      stage: 'link_resolution',
      progress: { total_bytes: null, downloaded_bytes: null, percent: null, eta_seconds: null },
      error: { code: 'link_resolution_failed', message: 'No working mirror found' },
    }),
  ];
});

const cfg = (over: Partial<ClientConfig> = {}): ClientConfig => ({
  id: 'q1',
  type: 'quasarr',
  name: 'Quasarr',
  url: base,
  apiKey: API_KEY,
  enabled: true,
  createdAt: '',
  ...over,
});

/* ------------------------------------ tests ------------------------------------ */

describe('quasarr helpers', () => {
  test('quasarrUrl normalizes trailing slashes and /api(/v1)', () => {
    assert.equal(quasarrUrl('http://quasarr:8080'), 'http://quasarr:8080');
    assert.equal(quasarrUrl('http://quasarr:8080/'), 'http://quasarr:8080');
    assert.equal(quasarrUrl('http://quasarr:8080/api'), 'http://quasarr:8080');
    assert.equal(quasarrUrl('http://quasarr:8080/api/v1'), 'http://quasarr:8080');
    assert.equal(quasarrUrl('http://quasarr:8080/api/v1/'), 'http://quasarr:8080');
  });

  test('quasarrItem maps states, CAPTCHA interactions and null progress without NaN', () => {
    const manualCaptcha = quasarrItem(downloads[1]!);
    assert.equal(manualCaptcha.state, 'stalled');
    assert.match(manualCaptcha.error ?? '', /CAPTCHA/);
    assert.equal(manualCaptcha.progress, 0);
    assert.equal(manualCaptcha.downloaded, 0);
    assert.equal(manualCaptcha.downSpeed, 0);

    const autoCaptcha = quasarrItem(
      dl('q_auto', 'Auto.Captcha', {
        state: 'awaiting_interaction',
        interaction: { type: 'captcha', automatic_solving: 'active' },
      }),
    );
    assert.equal(autoCaptcha.state, 'queued');
    assert.equal(autoCaptcha.error, undefined);

    assert.equal(quasarrItem(downloads[2]!).state, 'checking');
    const failed = quasarrItem(downloads[3]!);
    assert.equal(failed.state, 'error');
    assert.equal(failed.error, 'No working mirror found');
    assert.equal(failed.size, 0);
    assert.equal(failed.progress, 0);
  });

  test('QuasarrSpeedTracker derives byte-delta speeds with ETA fallback and hold window', () => {
    const tracker = new QuasarrSpeedTracker();
    const id = 'Quasarr_tv_1';

    // First sample: falls back to ETA-implied speed (800 MB / 80 s = 10 MB/s).
    const s1 = tracker.compute([dl(id, 'Show', { progress: { total_bytes: 1_000_000_000, downloaded_bytes: 200_000_000, percent: 20, eta_seconds: 80 } })], true, 10_000);
    assert.equal(s1.get(id), 10_000_000);

    // 5 seconds later, bytes unchanged (e.g. downloader cache window) and ETA absent: holds last speed.
    const s2 = tracker.compute([dl(id, 'Show', { progress: { total_bytes: 1_000_000_000, downloaded_bytes: 200_000_000, percent: 20, eta_seconds: null } })], true, 15_000);
    assert.equal(s2.get(id), 10_000_000);

    // 10 seconds after first sample, +150 MB arrived -> 15 MB/s (divided by full 10s, not 5s).
    const s3 = tracker.compute([dl(id, 'Show', { progress: { total_bytes: 1_000_000_000, downloaded_bytes: 350_000_000, percent: 35, eta_seconds: null } })], true, 20_000);
    assert.equal(s3.get(id), 15_000_000);

    // 20 seconds later with no byte progress and no ETA: drops cleanly to 0.
    const s4 = tracker.compute([dl(id, 'Show', { progress: { total_bytes: 1_000_000_000, downloaded_bytes: 350_000_000, percent: 35, eta_seconds: null } })], true, 40_000);
    assert.equal(s4.get(id), 0);

    // Prefers native speed_bytes_per_second if present.
    const s5 = tracker.compute([dl(id, 'Show', { progress: { total_bytes: 1_000_000_000, downloaded_bytes: 350_000_000, percent: 35, eta_seconds: 100, speed_bytes_per_second: 42_000_000 } })], true, 45_000);
    assert.equal(s5.get(id), 42_000_000);

    // Disconnected downloader reports 0 speed.
    const s6 = tracker.compute([dl(id, 'Show')], false, 50_000);
    assert.equal(s6.get(id), 0);
  });
});

describe('quasarr adapter', () => {
  test('authenticates with X-Api-Key, returns version and computes non-NaN speeds across snapshots', async () => {
    let clock = 100_000;
    const a = quasarr(cfg(), { now: () => clock });
    assert.equal(await a.version(), '9.1.9');
    assert.ok(calls.every((c) => c.apiKey === API_KEY && !c.url.includes('apikey=')));

    const first = await a.snapshot();
    assert.equal(first.version, '9.1.9');
    assert.equal(first.protocol, 'ddl');
    assert.deepEqual(first.capabilities, { pause: false, limits: false });
    assert.equal(first.downSpeed, 10_000_000);
    assert.equal(first.upSpeed, 0);
    assert.equal(first.items.length, 4);

    // Advance 5s and +100 MB downloaded -> 20 MB/s measured delta speed.
    clock += 5_000;
    downloads[0] = dl(downloads[0]!.id, downloads[0]!.title, {
      progress: { total_bytes: 1_000_000_000, downloaded_bytes: 300_000_000, percent: 30, eta_seconds: 35 },
    });
    const second = await a.snapshot();
    assert.equal(second.downSpeed, 20_000_000);
    assert.equal(second.items[0]!.downSpeed, 20_000_000);
  });

  test('keeps cached items visible with 0 speed when downloader_connected is false', async () => {
    downloaderConnected = false;
    const snap = await quasarr(cfg()).snapshot();
    assert.equal(snap.items.length, 4);
    assert.equal(snap.downSpeed, 0);
    assert.ok(snap.items.every((i) => i.downSpeed === 0));
  });

  test('rejects invalid API key or non-DDL endpoints', async () => {
    await assert.rejects(quasarr(cfg({ apiKey: 'bad' })).version(), /403/);
    rootBody = { status: true };
    await assert.rejects(quasarr(cfg()).version(), /Quasarr native DDL API/);
  });

  test('removes downloads with delete_data=false or true and rejects unsupported pause/limits', async () => {
    const a = quasarr(cfg());
    const id1 = downloads[0]!.id;
    const id2 = downloads[1]!.id;

    await a.item(id1, 'remove');
    assert.ok(calls.some((c) => c.method === 'DELETE' && c.url === `/api/v1/downloads/${id1}?delete_data=false`));

    await a.item(id2, 'remove-data');
    assert.ok(calls.some((c) => c.method === 'DELETE' && c.url === `/api/v1/downloads/${id2}?delete_data=true`));

    await assert.rejects(a.setPaused(true), (err: unknown) => err instanceof HttpError && err.status === 400);
    await assert.rejects(a.setLimits(1024, 0), (err: unknown) => err instanceof HttpError && err.status === 400);
    await assert.rejects(a.item(id1, 'pause'), (err: unknown) => err instanceof HttpError && err.status === 400);
  });
});
