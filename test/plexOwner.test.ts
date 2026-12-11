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
  if (req.url?.startsWith('/accounts')) return res.end(JSON.stringify({ MediaContainer: { Account: [{ id: 1, name: 'owner' }, { id: 2002, name: 'friend' }] } }));
  res.statusCode = 404;
  res.end();
});
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
process.env.PLEX_TV_URL = url;
const { ownerAccountId } = await import('../server/services/plex.js');
fake.unref();

test("the owner's plex.tv id comes from the owner's token", async () => {
  assert.equal(await ownerAccountId({ id: 'p-owner', name: 'Plex', url, apiKey: 'owner-token', type: 'plex' }), '1001');
});

test("a shared user's token gives no owner id", async () => {
  assert.equal(await ownerAccountId({ id: 'p-friend', name: 'Plex', url, apiKey: 'friend-token', type: 'plex' }), null);
});
