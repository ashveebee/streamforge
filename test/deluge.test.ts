import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import { deluge, delugeItem, delugeUrl, type DelugeTorrent } from '../server/services/clients/deluge.js';
import type { ClientConfig } from '../server/services/clients/types.js';

/* ------------------------------ a mock Deluge Web UI ----------------------------- */

const PASSWORD = 'deluge';
let sessions: Set<string>;
let connected: boolean;
let calls: { method: string; params: unknown[] }[];
let torrents: Record<string, DelugeTorrent & { paused?: boolean }>;
let config: { max_download_speed: number; max_upload_speed: number };
let v1: boolean;

const t = (name: string, over: Partial<DelugeTorrent> = {}): DelugeTorrent => ({
  name,
  state: 'Downloading',
  progress: 50,
  total_wanted: 1000,
  total_done: 500,
  download_payload_rate: 100,
  upload_payload_rate: 10,
  eta: 60,
  ratio: 0.1,
  label: 'tv',
  time_added: 1_700_000_000,
  message: 'OK',
  is_finished: false,
  ...over,
});

function exec(method: string, params: unknown[], sid: string | undefined): unknown {
  calls.push({ method, params });
  if (method === 'auth.login') return params[0] === PASSWORD;
  if (!sid || !sessions.has(sid)) throw { message: 'Not authenticated', code: 1 };
  switch (method) {
    case 'web.connected':
      return connected;
    case 'web.get_hosts':
      return [['abc123', '127.0.0.1', 58846, 'localclient']];
    case 'web.connect':
      connected = true;
      return null;
  }
  if (!connected) throw { message: 'Not connected to a daemon', code: 2 };
  switch (method) {
    case 'web.update_ui':
      return { connected: true, stats: { download_rate: 1234, upload_rate: 56, free_space: 9e11 }, torrents };
    case 'core.get_config_values':
      return config;
    case 'core.set_config':
      Object.assign(config, params[0]);
      return null;
    case 'daemon.get_version':
      if (v1) throw { message: 'Unknown method', code: 2 };
      return '2.1.1';
    case 'daemon.info':
      return '1.3.15';
    case 'core.pause_torrents':
    case 'core.resume_torrents':
      if (v1) throw { message: 'Unknown method', code: 2 };
      for (const id of params[0] as string[]) torrents[id]!.state = method.includes('pause') ? 'Paused' : 'Downloading';
      return null;
    case 'core.pause_torrent':
    case 'core.resume_torrent':
      for (const id of params[0] as string[]) torrents[id]!.state = method.includes('pause') ? 'Paused' : 'Downloading';
      return null;
    case 'core.pause_all_torrents':
      for (const x of Object.values(torrents)) x.state = 'Paused';
      return null;
    case 'core.resume_all_torrents':
      for (const x of Object.values(torrents)) x.state = 'Downloading';
      return null;
    case 'core.remove_torrent': {
      const ok = !!torrents[params[0] as string];
      delete torrents[params[0] as string];
      return ok;
    }
  }
  throw { message: 'Unknown method', code: 2 };
}

let server: http.Server;
let base: string;
before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (req.url !== '/json') return res.writeHead(404).end();
      const { method, params, id } = JSON.parse(body);
      const sid = /_session_id=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      let result: unknown = null;
      let error: unknown = null;
      try {
        result = exec(method, params, sid);
        if (method === 'auth.login' && result) {
          const s = `s${sessions.size + 1}`;
          sessions.add(s);
          headers['Set-Cookie'] = `_session_id=${s}; Path=/json`;
        }
      } catch (e) {
        error = e;
      }
      res.writeHead(200, headers).end(JSON.stringify({ id, result, error }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

beforeEach(() => {
  sessions = new Set();
  connected = false;
  calls = [];
  v1 = false;
  config = { max_download_speed: -1, max_upload_speed: 500 };
  torrents = {
    aaa: t('Show.S01E01'),
    bbb: t('Movie.2024', { state: 'Seeding', progress: 100, total_done: 1000, label: '' }),
    ccc: t('Done.Paused', { state: 'Paused', progress: 100, is_finished: true }),
    ddd: t('Broken', { state: 'Error', message: 'Tracker returned 404' }),
  };
});

const cfg = (over: Partial<ClientConfig> = {}): ClientConfig => ({ id: 'd1', type: 'deluge', name: 'Deluge', url: base, password: PASSWORD, enabled: true, createdAt: '', ...over });

/* ------------------------------------ tests ------------------------------------ */

describe('deluge helpers', () => {
  test('delugeUrl adds /json once', () => {
    assert.equal(delugeUrl('http://h:8112'), 'http://h:8112/json');
    assert.equal(delugeUrl('http://h:8112/'), 'http://h:8112/json');
    assert.equal(delugeUrl('http://h/deluge/json'), 'http://h/deluge/json');
    assert.equal(delugeUrl('http://h/deluge'), 'http://h/deluge/json');
  });

  test('delugeItem maps states', () => {
    assert.equal(delugeItem('x', t('a', { state: 'Paused', progress: 100 })).state, 'completed');
    assert.equal(delugeItem('x', t('a', { state: 'Paused', progress: 40 })).state, 'paused');
    assert.equal(delugeItem('x', t('a', { state: 'Allocating' })).state, 'checking');
    assert.equal(delugeItem('x', t('a', { state: 'Something new' })).state, 'queued');
    const e = delugeItem('x', t('a', { state: 'Error', message: 'bad' }));
    assert.equal(e.state, 'error');
    assert.equal(e.error, 'bad');
    const d = delugeItem('x', t('a', { eta: 0, ratio: -1, label: '' }));
    assert.equal(d.eta, undefined);
    assert.equal(d.ratio, undefined);
    assert.equal(d.category, undefined);
    assert.equal(d.progress, 0.5);
  });
});

describe('deluge adapter', () => {
  test('signs in, connects the daemon and reads a snapshot', async () => {
    const snap = await deluge(cfg()).snapshot();
    assert.equal(snap.version, '2.1.1');
    assert.equal(snap.downSpeed, 1234);
    assert.equal(snap.upSpeed, 56);
    assert.equal(snap.freeSpace, 9e11);
    assert.equal(snap.downLimit, undefined);
    assert.equal(snap.upLimit, 500 * 1024);
    assert.equal(snap.items.length, 4);
    assert.deepEqual(
      Object.fromEntries(snap.items.map((i) => [i.id, i.state])),
      { aaa: 'downloading', bbb: 'seeding', ccc: 'completed', ddd: 'error' },
    );
    assert.equal(snap.items.find((i) => i.id === 'aaa')!.category, 'tv');
    assert.ok(calls.some((c) => c.method === 'web.connect' && c.params[0] === 'abc123'));
  });

  test('a wrong password is reported clearly', async () => {
    await assert.rejects(deluge(cfg({ password: 'nope' })).snapshot(), /check the Web UI password/);
  });

  test('signs in again when the session expires', async () => {
    const a = deluge(cfg());
    await a.snapshot();
    sessions.clear();
    const snap = await a.snapshot();
    assert.equal(snap.items.length, 4);
    assert.equal(calls.filter((c) => c.method === 'auth.login').length, 2);
  });

  test('pauses, resumes and removes single torrents', async () => {
    const a = deluge(cfg());
    await a.item('aaa', 'pause');
    assert.equal(torrents.aaa!.state, 'Paused');
    await a.item('aaa', 'resume');
    assert.equal(torrents.aaa!.state, 'Downloading');
    await a.item('bbb', 'remove-data');
    assert.equal(torrents.bbb, undefined);
    assert.deepEqual(calls.find((c) => c.method === 'core.remove_torrent')!.params, ['bbb', true]);
    await assert.rejects(a.item('zzz', 'remove'), /did not remove/);
  });

  test('falls back to Deluge 1.3 method names', async () => {
    v1 = true;
    const a = deluge(cfg());
    assert.equal(await a.version(), '1.3.15');
    await a.item('aaa', 'pause');
    assert.equal(torrents.aaa!.state, 'Paused');
    assert.ok(calls.some((c) => c.method === 'core.pause_torrent'));
  });

  test('pauses everything and sets limits in KiB/s', async () => {
    const a = deluge(cfg());
    await a.setPaused(true);
    assert.ok(Object.values(torrents).every((x) => x.state === 'Paused'));
    assert.equal((await a.snapshot()).paused, true);
    await a.setPaused(false);
    await a.setLimits(2 * 1024 * 1024, 0);
    assert.deepEqual(config, { max_download_speed: 2048, max_upload_speed: -1 });
  });
});
