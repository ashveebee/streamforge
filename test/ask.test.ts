import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import type { Area } from '../server/access.js';
import { ask, askStatus, mayAsk, updateAsk } from '../server/services/ask/index.js';
import { pickPerson, toolsFor, type Asker } from '../server/services/ask/tools.js';
import { db } from '../server/lib/db.js';

const ctx = { token: '', deviceId: 't', userId: 'u1' };
const asker = (isAdmin: boolean, areas: Area[]): Asker => ({ id: 'u1', name: 'Ana', isAdmin, ctx, can: (a) => isAdmin || areas.includes(a) });
const names = (a: Asker) => toolsFor(a).map((t) => t.name);

test('people only get tools for what they can open', () => {
  assert.deepEqual(names(asker(false, [])), ['watch_history', 'requests', 'service_health']);
  assert.ok(!names(asker(false, ['now-playing', 'jellyfin', 'sonarr', 'system'])).includes('stream_problems'));
  assert.ok(names(asker(true, [])).includes('stream_problems'));
});

test('a member can’t ask for someone else’s requests or history', async () => {
  const add = db.prepare("INSERT INTO requests (type, tmdb_id, title, user_id, user_name, status, created_at) VALUES ('movie', ?, ?, ?, ?, 'pending', ?)");
  add.run(1, 'Mine', 'u1', 'Ana', 1);
  add.run(2, 'Theirs', 'u2', 'Ben', 1);
  const tools = toolsFor(asker(false, []));
  const r = (await tools.find((t) => t.name === 'requests')!.run({} as never)) as { requests: { title: string }[] };
  assert.deepEqual(r.requests.map((x) => x.title), ['Mine']);
  assert.ok(!('person' in tools.find((t) => t.name === 'watch_history')!.input.shape));
});

/* A stand-in for a local model: asks for a tool first, then answers with what it got. */
interface Sent {
  messages: { role: string; content: string }[];
  tools: { function: { name: string } }[];
}
const seen: { body: Sent; auth?: string }[] = [];
const model = createServer((req, res) => {
  let raw = '';
  req.on('data', (c: Buffer) => (raw += c.toString()));
  req.on('end', () => {
    const body = JSON.parse(raw) as Sent;
    seen.push({ body, auth: req.headers.authorization });
    const last = body.messages.at(-1)!;
    const message = last.role === 'tool' ? { role: 'assistant', content: `<think>hm</think>You asked for ${last.content.includes('Mine') ? 'Mine' : 'nothing'}.` } : { role: 'assistant', content: '', tool_calls: [{ id: '1', type: 'function', function: { name: 'requests', arguments: '{}' } }] };
    res.setHeader('content-type', 'application/json').end(JSON.stringify({ choices: [{ message }] }));
  });
}).listen(0);
after(() => model.close());

test('a local model looks things up and answers; keys are never shown', async () => {
  assert.equal(mayAsk(true), false);
  const s = updateAsk({ provider: 'local', localUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`, localModel: 'm', localKey: 'secret-key-123' });
  assert.ok(!JSON.stringify(s).includes('secret-key-123'));
  assert.equal(mayAsk(true), true);
  assert.equal(mayAsk(false), false);
  await assert.rejects(ask(asker(false, []), 'What did I request?'), /Only admins/);
  updateAsk({ members: true });
  const r = await ask(asker(false, []), 'What did I request?');
  assert.equal(r.answer, 'You asked for Mine.');
  assert.deepEqual(r.looked, ['requests']);
  assert.equal(seen[0]?.auth, 'Bearer secret-key-123');
  assert.ok(!seen[0]?.body.tools.some((t) => t.function.name === 'stream_problems'));
});

test('a saved key isn’t sent to a new address', () => {
  updateAsk({ localUrl: 'http://elsewhere.example/v1' });
  assert.equal(askStatus().localKeyHint, undefined);
});

test('an exact name wins over a longer one, and a vague one lists everybody it fits', () => {
  assert.deepEqual(pickPerson(['Daniel', 'Dan'], 'dan'), ['Dan']);
  assert.deepEqual(pickPerson(['Daniel', 'Danielle'], 'dan'), ['Daniel', 'Danielle']);
  assert.deepEqual(pickPerson(['Ana'], 'Ben'), []);
});
