import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

/* The Plex owner: account 1 in the server's history, their plex.tv id everywhere else. */

// One stand-in for both plex.tv and the Plex server: the token says whose it is.
const plexTv: Record<string, number> = { 'owner-token': 1001, 'friend-token': 2002 };
const fake = http.createServer((req, res) => {
  const token = String(req.headers['x-plex-token']);
  res.setHeader('Content-Type', 'application/json');
  if (req.url?.startsWith('/api/v2/user')) return res.end(JSON.stringify({ id: plexTv[token], username: 'x' }));
  if (req.url?.startsWith('/status/sessions/history/all')) {
    const at = Math.floor(Date.now() / 1000);
    return res.end(JSON.stringify({ MediaContainer: { Metadata: [{ type: 'movie', title: 'Heat', viewedAt: at, accountID: 1 }, { type: 'movie', title: 'Ran', viewedAt: at, accountID: 2002 }, { type: 'movie', title: 'Up', viewedAt: at, accountID: 3003 }] } }));
  }
  if (req.url?.startsWith('/accounts')) return res.end(JSON.stringify({ MediaContainer: { Account: [{ id: 1, name: 'owner' }, { id: 2002, name: 'friend' }] } }));
  res.statusCode = 404;
  res.end();
});
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
process.env.PLEX_TV_URL = url;
const { ownerAccountId } = await import('../server/services/plex.js');
const { plexHistoryPlays } = await import('../server/services/plexUsers.js');
const { knownViewers } = await import('../server/services/streamPolicy.js');
const { db } = await import('../server/lib/db.js');

const addPlay = (id: string, userId: string, userName: string, at: number, server = 'p-owner') =>
  db.prepare("INSERT INTO plays (id, user_id, user_name, item_id, title, method, started_at, last_seen, watched_ms, server) VALUES (?, ?, ?, 'i', 'T', 'DirectPlay', ?, ?, 120000, ?)").run(id, userId, userName, at, at, server);
fake.unref();

test("the owner's plex.tv id comes from the owner's token", async () => {
  assert.equal(await ownerAccountId({ id: 'p-owner', name: 'Plex', url, apiKey: 'owner-token', type: 'plex' }), '1001');
});

test("a shared user's token gives no owner id", async () => {
  assert.equal(await ownerAccountId({ id: 'p-friend', name: 'Plex', url, apiKey: 'friend-token', type: 'plex' }), null);
});

test("Plex history names each account as StreamForge recorded it, the owner included", async () => {
  addPlay('a', '1001', 'Owner Display', 1);
  addPlay('b', '2002', 'Friend Display', 1);
  const plays = await plexHistoryPlays({ id: 'p-owner', name: 'Plex', url, apiKey: 'owner-token', type: 'plex' }, 0);
  assert.deepEqual(
    plays.map((p) => [p.title, p.userId, p.user]),
    [
      ['Heat', '1001', 'Owner Display'],
      ['Ran', '2002', 'Friend Display'],
      // Not on the server's account list and never recorded: Plex's placeholder stays.
      ['Up', '3003', 'Someone'],
    ],
  );
});

test('stream policies list each account once, under its latest name', () => {
  addPlay('c', '4004', 'carol', 10, 'other');
  addPlay('d', '4004', 'Carol King', 20, 'other');
  const carol = knownViewers().filter((v) => v.id === '4004');
  assert.deepEqual(carol, [{ id: '4004', name: 'Carol King' }]);
});
