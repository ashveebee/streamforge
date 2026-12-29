import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import {
  cleanHaulMessage,
  haul,
  haulItem,
  haulQuotas,
  haulUrl,
  packageHosters,
  type HaulAccount,
  type HaulPackage,
} from '../server/services/clients/haul.js';
import type { ClientConfig } from '../server/services/clients/types.js';

/* ------------------------------ a mock Haul API ----------------------------- */

const TOKEN = 'haul-test-token';
let calls: { method: string; url: string; body?: unknown; contentType?: string }[];
let packages: HaulPackage[];
let accounts: HaulAccount[];
let settings: { version: string; speedLimitKib: number; doneDir: string };
let storage: { label: string; path: string; total: number; free: number }[];
let singlePackage405: boolean;
let deleteFilesError: { status: number; message: string } | undefined;

const pkg = (id: number, name: string, over: Partial<HaulPackage> = {}): HaulPackage => ({
  id,
  name,
  targetDir: name,
  folder: `/downloads/done/${name}`,
  source: 'quasarr',
  category: 'tv',
  status: 'downloading',
  speed: 12_500_000,
  eta: 40,
  createdAt: 1_700_000_000_000,
  downloads: [
    { id: id * 10 + 1, name: 'part1.rar', pluginId: 'ddownload', status: 'finished', size: 500_000_000, bytesDone: 500_000_000 },
    { id: id * 10 + 2, name: 'part2.rar', pluginId: 'ddownload', status: 'downloading', size: 500_000_000, bytesDone: 0 },
  ],
  ...over,
});

let server: http.Server;
let base: string;

before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        return res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }));
      }
      const parsed = raw ? JSON.parse(raw) : undefined;
      calls.push({ method: req.method ?? 'GET', url: req.url ?? '', body: parsed, contentType: req.headers['content-type'] });

      const json = (status: number, body: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));

      if (req.method === 'GET' && req.url === '/api/settings') return json(200, settings);
      if (req.method === 'PUT' && req.url === '/api/settings') {
        Object.assign(settings, parsed);
        return json(200, settings);
      }
      if (req.method === 'GET' && req.url === '/api/stats') {
        return json(200, { speedLimitKib: settings.speedLimitKib, slow: false, storage });
      }
      if (req.method === 'GET' && req.url === '/api/accounts') return json(200, accounts);
      if (req.method === 'GET' && req.url === '/api/packages') return json(200, packages);

      const single = /^\/api\/packages\/(\d+)$/.exec(req.url ?? '');
      if (single) {
        const id = Number(single[1]);
        if (req.method === 'GET') {
          if (singlePackage405) return res.writeHead(405).end();
          const hit = packages.find((p) => p.id === id);
          return hit ? json(200, hit) : json(404, { code: 'server_api_notFound', message: 'not found' });
        }
        if (req.method === 'DELETE') {
          packages = packages.filter((p) => p.id !== id);
          return res.writeHead(204).end();
        }
      }

      const pkgAction = /^\/api\/packages\/(\d+)\/(pause|resume)$/.exec(req.url ?? '');
      if (pkgAction && req.method === 'POST') {
        const hit = packages.find((p) => p.id === Number(pkgAction[1]));
        if (hit) hit.status = pkgAction[2] === 'pause' ? 'paused' : 'downloading';
        return res.writeHead(204).end();
      }

      if (req.method === 'POST' && req.url === '/api/downloads/pause-all') {
        for (const p of packages) if (p.status === 'downloading' || p.status === 'queued') p.status = 'paused';
        return res.writeHead(204).end();
      }
      if (req.method === 'POST' && req.url === '/api/downloads/resume-all') {
        for (const p of packages) if (p.status === 'paused') p.status = 'downloading';
        return res.writeHead(204).end();
      }
      if (req.method === 'POST' && req.url === '/api/files/delete') {
        if (deleteFilesError) return json(deleteFilesError.status, { message: deleteFilesError.message });
        return res.writeHead(204).end();
      }

      res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

beforeEach(() => {
  calls = [];
  singlePackage405 = false;
  deleteFilesError = undefined;
  settings = { version: '0.2.5', speedLimitKib: 0, doneDir: '/downloads/done' };
  storage = [
    { label: 'tmp', path: '/downloads/tmp', total: 500_000_000_000, free: 100_000_000_000 },
    { label: 'fertig', path: '/downloads/done', total: 50_000_000_000_000, free: 22_000_000_000_000 },
  ];
  accounts = [
    { id: 1, pluginId: '1fichier', pluginName: '1fichier', enabled: true, status: 'valid', premium: true, trafficLeft: null, error: 'Premium' },
    { id: 2, pluginId: 'ddownload', pluginName: 'ddownload', enabled: true, status: 'valid', premium: true, trafficLeft: 200_000_000_000, error: null },
    { id: 3, pluginId: 'real-debrid', pluginName: 'Real-Debrid', enabled: true, status: 'valid', premium: true, trafficLeft: null, error: null },
  ];
  packages = [
    pkg(1, 'Show.S01E01'),
    pkg(2, 'Movie.2026', {
      status: 'extracting',
      speed: 0,
      eta: null,
      category: 'movies',
      downloads: [{ id: 21, name: 'm.rar', pluginId: 'rapidgator', status: 'finished', size: 2_000_000_000, bytesDone: 2_000_000_000 }],
    }),
    pkg(3, 'Done.Release', {
      status: 'finished',
      speed: 0,
      eta: null,
      category: null,
      downloads: [{ id: 31, name: 'd.mkv', pluginId: '1fichier', status: 'finished', size: 1_000_000_000, bytesDone: 1_000_000_000 }],
    }),
    pkg(4, 'Broken.Release', {
      status: 'failed',
      speed: 0,
      eta: null,
      extractError: 'CRC error',
      downloads: [{ id: 41, name: 'b.rar', pluginId: 'katfile', status: 'failed', size: null, bytesDone: 100, error: 'Offline' }],
    }),
  ];
});

const cfg = (over: Partial<ClientConfig> = {}): ClientConfig => ({
  id: 'h1',
  type: 'haul',
  name: 'Haul',
  url: base,
  apiKey: TOKEN,
  enabled: true,
  createdAt: '',
  ...over,
});

/* ------------------------------------ tests ------------------------------------ */

describe('haul helpers', () => {
  test('haulUrl strips trailing slashes and /api', () => {
    assert.equal(haulUrl('http://haul:8080'), 'http://haul:8080');
    assert.equal(haulUrl('http://haul:8080/'), 'http://haul:8080');
    assert.equal(haulUrl('http://haul:8080/api'), 'http://haul:8080');
    assert.equal(haulUrl('http://haul:8080/api/'), 'http://haul:8080');
    assert.equal(haulUrl('https://example.invalid/haul/api'), 'https://example.invalid/haul');
  });

  test('cleanHaulMessage unwraps Haul bilingual markers', () => {
    const raw = '\x02Katfile: Download-Limit\x1fKatfile: download limit reached\x03';
    assert.equal(cleanHaulMessage(raw), 'Katfile: download limit reached');
    assert.equal(cleanHaulMessage('Plain error'), 'Plain error');
    assert.equal(cleanHaulMessage(null), undefined);
  });

  test('packageHosters prioritizes active downloading hosters and falls back to URL hostname', () => {
    const out = packageHosters([
      { id: 1, name: 'a.rar', pluginId: '1fichier', status: 'queued', size: 10, bytesDone: 0 },
      { id: 2, name: 'b.rar', pluginId: 'rapidgator', status: 'downloading', size: 10, bytesDone: 5 },
      { id: 3, name: 'c.rar', pluginId: null, url: 'https://www.example.invalid/file', status: 'queued', size: 10, bytesDone: 0 },
    ]);
    assert.deepEqual(out, ['rapidgator', '1fichier', 'example.invalid']);
  });

  test('haulItem maps states, hosters, sizes, speeds and errors', () => {
    const dl = haulItem(pkg(1, 'Show.S01E01'));
    assert.equal(dl.id, '1');
    assert.equal(dl.state, 'downloading');
    assert.equal(dl.progress, 0.5);
    assert.equal(dl.size, 1_000_000_000);
    assert.equal(dl.downloaded, 500_000_000);
    assert.equal(dl.downSpeed, 12_500_000);
    assert.equal(dl.upSpeed, 0);
    assert.equal(dl.eta, 40);
    assert.equal(dl.category, 'tv');
    assert.deepEqual(dl.hosters, ['ddownload']);
    assert.equal(dl.addedAt, new Date(1_700_000_000_000).toISOString());

    assert.equal(haulItem(pkg(2, 'Ext', { status: 'extracting' })).state, 'checking');
    assert.equal(haulItem(pkg(3, 'Fin', { status: 'finished' })).progress, 1);
    assert.equal(haulItem(pkg(4, 'Col', { status: 'collected' })).state, 'queued');
    assert.equal(haulItem(pkg(5, 'Unk', { status: 'something_new' })).state, 'queued');

    const limitedQueue = haulItem(
      pkg(8, 'Waiting', {
        status: 'queued',
        speed: 0,
        downloads: [
          {
            id: 81,
            name: 'k.rar',
            pluginId: 'katfile',
            status: 'queued',
            size: 1000,
            bytesDone: 0,
            error: '\x02Katfile: Limit\x1fKatfile: download limit reached\x03',
          },
        ],
      }),
    );
    assert.equal(limitedQueue.state, 'queued');
    assert.equal(limitedQueue.error, 'Katfile: download limit reached');
    assert.deepEqual(limitedQueue.hosters, ['katfile']);
  });

  test('haulQuotas shows finite accounts, hides unlimited healthy accounts, and surfaces dynamic hoster limits', () => {
    const pkgs: HaulPackage[] = [
      pkg(10, 'Kat.Wait', {
        status: 'queued',
        speed: 0,
        downloads: [
          {
            id: 101,
            name: 'k.rar',
            pluginId: 'katfile',
            status: 'queued',
            size: 1000,
            bytesDone: 0,
            error: '\x02Katfile: Download-Limit\x1fKatfile: download limit reached (3072 Mb of 2050 Mb)\x03',
          },
        ],
      }),
      pkg(11, 'RG.Fast', {
        status: 'downloading',
        speed: 50_000_000,
        downloads: [{ id: 111, name: 'r.rar', pluginId: 'rapidgator', status: 'downloading', size: 1000, bytesDone: 500 }],
      }),
    ];
    const quotas = haulQuotas(accounts, pkgs);
    // 1fichier & Real-Debrid are unlimited and healthy -> omitted; rapidgator is downloading fine -> omitted.
    assert.deepEqual(
      quotas.map((q) => ({ hoster: q.hoster, status: q.status, remainingBytes: q.remainingBytes })),
      [
        { hoster: 'ddownload', status: 'ok', remainingBytes: 200_000_000_000 },
        { hoster: 'katfile', status: 'limited', remainingBytes: undefined },
      ],
    );
    assert.match(quotas[1]!.message ?? '', /download limit reached/);
  });
});

describe('haul adapter', () => {
  test('reads version and snapshot with live speed, hosters, quotas and free space', async () => {
    settings.speedLimitKib = 50_000;
    const a = haul(cfg());
    assert.equal(await a.version(), '0.2.5');
    const snap = await a.snapshot();
    assert.equal(snap.version, '0.2.5');
    assert.equal(snap.protocol, 'ddl');
    assert.equal(snap.downSpeed, 12_500_000);
    assert.equal(snap.upSpeed, 0);
    assert.equal(snap.downLimit, 50_000 * 1024);
    assert.equal(snap.freeSpace, 22_000_000_000_000);
    assert.equal(snap.paused, false);
    assert.deepEqual(
      Object.fromEntries(snap.items.map((i) => [i.id, i.state])),
      { '1': 'downloading', '2': 'checking', '3': 'completed', '4': 'error' },
    );
    assert.deepEqual(snap.items[0]!.hosters, ['ddownload']);
    assert.equal(snap.quotas?.length, 1);
    assert.equal(snap.quotas?.[0]?.hoster, 'ddownload');
    assert.equal(snap.quotas?.[0]?.remainingBytes, 200_000_000_000);
  });

  test('rejects an invalid Bearer token', async () => {
    await assert.rejects(haul(cfg({ apiKey: 'wrong' })).version(), /401/);
  });

  test('pauses and resumes everything without a body or Content-Type', async () => {
    packages = [pkg(1, 'Show.S01E01'), pkg(3, 'Done', { status: 'finished', speed: 0 })];
    const a = haul(cfg());
    await a.setPaused(true);
    const pauseCall = calls.find((c) => c.url === '/api/downloads/pause-all');
    assert.ok(pauseCall);
    assert.equal(pauseCall.contentType, undefined);
    assert.equal((await a.snapshot()).paused, true);

    await a.setPaused(false);
    assert.equal(packages[0]!.status, 'downloading');
  });

  test('pauses, resumes and removes packages with and without files', async () => {
    const a = haul(cfg());
    await a.item('1', 'pause');
    assert.equal(packages.find((p) => p.id === 1)?.status, 'paused');
    await a.item('1', 'resume');
    assert.equal(packages.find((p) => p.id === 1)?.status, 'downloading');

    await a.item('1', 'remove');
    assert.equal(packages.find((p) => p.id === 1), undefined);
    assert.equal(calls.some((c) => c.url === '/api/files/delete'), false);

    await a.item('2', 'remove-data');
    assert.equal(packages.find((p) => p.id === 2), undefined);
    const delFiles = calls.find((c) => c.url === '/api/files/delete');
    assert.deepEqual(delFiles?.body, { paths: ['Movie.2026'] });
  });

  test('remove-data falls back to package list on Haul < 0.2.2 (405) and tolerates missing folders', async () => {
    singlePackage405 = true;
    deleteFilesError = { status: 400, message: 'No such file or directory' };
    const a = haul(cfg());
    await a.item('3', 'remove-data');
    assert.equal(packages.find((p) => p.id === 3), undefined);
    assert.deepEqual(calls.find((c) => c.url === '/api/files/delete')?.body, { paths: ['Done.Release'] });

    deleteFilesError = { status: 400, message: 'Currently extracting' };
    await assert.rejects(a.item('4', 'remove-data'), /Currently extracting/);
  });

  test('sets download speed limits in KiB/s', async () => {
    const a = haul(cfg());
    await a.setLimits(25 * 1024 * 1024, 999);
    assert.equal(settings.speedLimitKib, 25 * 1024);
    await a.setLimits(0, 0);
    assert.equal(settings.speedLimitKib, 0);
  });
});
