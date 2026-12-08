import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import { addClient, removeClient } from '../server/services/clients/index.js';
import { removeRule, rulesStatus, runRule, saveRule, type Rule } from '../server/services/rules.js';

/* A mock Transmission that keeps its speed limits (kB/s), and can go offline. */

let limits = { down: 5000, downOn: true, up: 0, upOn: false };
let offline = false;
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d: Buffer) => (raw += d));
  req.on('end', () => {
    if (offline) return void res.writeHead(503).end();
    const { method, arguments: a } = JSON.parse(raw) as { method: string; arguments: Record<string, unknown> };
    let out: unknown = {};
    if (method === 'session-get') out = { version: '4.0.0', 'speed-limit-down': limits.down, 'speed-limit-down-enabled': limits.downOn, 'speed-limit-up': limits.up, 'speed-limit-up-enabled': limits.upOn, 'download-dir': '/d' };
    else if (method === 'session-stats') out = { downloadSpeed: 0, uploadSpeed: 0 };
    else if (method === 'torrent-get') out = { torrents: [] };
    else if (method === 'free-space') out = { 'size-bytes': 1 };
    else if (method === 'session-set') {
      if ('speed-limit-down-enabled' in a) limits.downOn = !!a['speed-limit-down-enabled'];
      if ('speed-limit-down' in a) limits.down = Number(a['speed-limit-down']);
      if ('speed-limit-up-enabled' in a) limits.upOn = !!a['speed-limit-up-enabled'];
      if ('speed-limit-up' in a) limits.up = Number(a['speed-limit-up']);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ result: 'success', arguments: out }));
  });
});

let clientId = '';
before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/transmission/rpc`;
  clientId = addClient({ type: 'transmission', name: 'Mock', url }).id;
});
after(() => {
  removeClient(clientId);
  server.close();
});
beforeEach(() => {
  limits = { down: 5000, downOn: true, up: 0, upOn: false };
  offline = false;
});

/** Matches all day, every day: firing it limits downloads to 8 Mbit/s (1000 kB/s). */
const throttle = (over: Partial<Rule> = {}) => ({
  name: 'Throttle',
  condition: 'in_window' as const,
  value: 0,
  window: { from: '00:00', to: '00:00', days: 'every' as const },
  actions: ['limit_downloads' as const],
  clearActions: ['restore_limits' as const],
  limitMbps: 8,
  cooldownHours: 0,
  enabled: true,
  ...over,
});
const active = (id: string) => rulesStatus().rules.find((r) => r.id === id)?.state.active;

describe('rules that are in effect', () => {
  test('editing a firing rule undoes it first, so the client’s own limits come back', async () => {
    const r = await saveRule(throttle());
    await runRule(r.id, true);
    assert.equal(limits.down, 1000);
    assert.equal(active(r.id), true);
    await saveRule({ ...throttle({ window: { from: '01:00', to: '01:00', days: 'every' } }), id: r.id });
    assert.deepEqual([limits.down, limits.downOn], [5000, true]);
    assert.equal(active(r.id), undefined, 'the changed rule starts fresh');
    await removeRule(r.id);
  });

  test('switching off or removing a firing rule undoes it too', async () => {
    const r = await saveRule(throttle());
    await runRule(r.id, true);
    await saveRule({ ...throttle({ enabled: false }), id: r.id });
    assert.equal(limits.down, 5000);
    // Its match is forgotten, so switched back on it fires again.
    assert.equal(rulesStatus().rules.find((x) => x.id === r.id)?.state.matched, false);
    const r2 = await saveRule(throttle());
    await runRule(r2.id, true);
    assert.equal(limits.down, 1000);
    await removeRule(r2.id);
    assert.equal(limits.down, 5000);
    await removeRule(r.id);
  });

  test('edits wait for a check in progress, and checks wait for edits', async () => {
    const r = await saveRule(throttle());
    // Fire and edit at once: the edit runs after the firing and undoes it.
    const [, saved] = await Promise.all([runRule(r.id, true), saveRule({ ...throttle({ window: { from: '01:00', to: '01:00', days: 'every' } }), id: r.id })]);
    assert.deepEqual([limits.down, limits.downOn], [5000, true]);
    assert.equal(active(saved.id), undefined);
    await removeRule(r.id);
  });

  test('a client whose limits can’t be read is left alone, never reset to unlimited', async () => {
    const r = await saveRule(throttle());
    offline = true;
    await runRule(r.id, true);
    offline = false;
    assert.deepEqual([limits.down, limits.downOn], [5000, true], 'not touched while unknown');
    await removeRule(r.id);
    assert.deepEqual([limits.down, limits.downOn], [5000, true], 'and restoring leaves it as it was');
  });
});
