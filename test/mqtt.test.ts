import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { encodeLength, MqttClient, publishPacket, readPackets, topicMatches } from '../server/lib/mqtt.js';
import { entities, handleCommand, slug, type HaState } from '../server/services/homeassistant.js';

/* ------------------------------ a tiny broker ------------------------------ */

interface Seen {
  connect?: { clientId: string; username?: string; password?: string; will?: string };
  published: { topic: string; payload: string; retain: boolean }[];
  subscribed: string[];
}

function parseConnect(body: Buffer) {
  let o = 0;
  const s = () => {
    const n = body.readUInt16BE(o);
    const v = body.subarray(o + 2, o + 2 + n).toString();
    o += 2 + n;
    return v;
  };
  s(); // "MQTT"
  o += 1;
  const flags = body[o++]!;
  o += 2;
  const clientId = s();
  const will = flags & 0x04 ? `${s()}=${s()}` : undefined;
  const username = flags & 0x80 ? s() : undefined;
  const password = flags & 0x40 ? s() : undefined;
  return { clientId, will, username, password };
}

let broker: net.Server;
let port: number;
const seen: Seen = { published: [], subscribed: [] };
let sockets: net.Socket[] = [];
before(async () => {
  broker = net.createServer((sock) => {
    sockets.push(sock);
    let buf = Buffer.alloc(0);
    sock.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      const { packets, rest } = readPackets(buf);
      buf = Buffer.from(rest);
      for (const p of packets) {
        if (p.type === 1) {
          seen.connect = parseConnect(p.body);
          sock.write(Buffer.from([0x20, 2, 0, seen.connect.password === 'wrong' ? 4 : 0]));
        } else if (p.type === 3) {
          const n = p.body.readUInt16BE(0);
          seen.published.push({ topic: p.body.subarray(2, 2 + n).toString(), payload: p.body.subarray(2 + n).toString(), retain: !!(p.flags & 1) });
        } else if (p.type === 8) {
          let o = 2;
          while (o < p.body.length) {
            const n = p.body.readUInt16BE(o);
            seen.subscribed.push(p.body.subarray(o + 2, o + 2 + n).toString());
            o += 3 + n;
          }
          sock.write(Buffer.from([0x90, 3, p.body[0]!, p.body[1]!, 0]));
        } else if (p.type === 12) sock.write(Buffer.from([0xd0, 0]));
      }
    });
    sock.on('error', () => undefined);
  });
  await new Promise<void>((r) => broker.listen(0, '127.0.0.1', r));
  port = (broker.address() as AddressInfo).port;
});
after(() => {
  for (const s of sockets) s.destroy();
  broker.close();
});

/* ---------------------------------- tests ---------------------------------- */

describe('MQTT encoding', () => {
  test('remaining length uses variable-length bytes', () => {
    assert.deepEqual([...encodeLength(0)], [0]);
    assert.deepEqual([...encodeLength(127)], [127]);
    assert.deepEqual([...encodeLength(128)], [0x80, 1]);
    assert.deepEqual([...encodeLength(16_383)], [0xff, 0x7f]);
    assert.deepEqual([...encodeLength(2_097_152)], [0x80, 0x80, 0x80, 1]);
  });

  test('readPackets splits a stream and keeps a partial packet', () => {
    const a = publishPacket('a/b', 'x'.repeat(200), true);
    const b = publishPacket('c', 'y');
    const both = Buffer.concat([a, b]);
    const { packets, rest } = readPackets(both.subarray(0, both.length - 2));
    assert.equal(packets.length, 1);
    assert.equal(packets[0]!.flags & 1, 1, 'retain flag');
    assert.equal(rest.length, b.length - 2);
  });

  test('topic filters', () => {
    assert.ok(topicMatches('streamforge/+/set', 'streamforge/downloads_paused/set'));
    assert.ok(!topicMatches('streamforge/+/set', 'streamforge/a/b/set'));
    assert.ok(topicMatches('streamforge/#', 'streamforge/a/b'));
    assert.ok(!topicMatches('a/b', 'a'));
  });
});

describe('MqttClient against a broker', () => {
  test('connects with credentials and a will, publishes, subscribes and receives', async () => {
    const c = new MqttClient({ url: `mqtt://127.0.0.1:${port}`, clientId: 'sf-test', username: 'ha', password: 'pw', will: { topic: 'sf/status', payload: 'offline', retain: true } });
    await c.connect();
    assert.deepEqual(seen.connect, { clientId: 'sf-test', username: 'ha', password: 'pw', will: 'sf/status=offline' });
    c.publish('sf/state', '{"streams":2}', true);
    c.subscribe(['sf/+/set']);
    const got = new Promise<[string, string]>((r) => c.once('message', (t, p) => r([t, p])));
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(seen.published.at(-1), { topic: 'sf/state', payload: '{"streams":2}', retain: true });
    assert.deepEqual(seen.subscribed, ['sf/+/set']);
    sockets.at(-1)!.write(publishPacket('sf/downloads_paused/set', 'ON'));
    assert.deepEqual(await got, ['sf/downloads_paused/set', 'ON']);
    c.end();
  });

  test('reports a refused sign-in and a bad address', async () => {
    await assert.rejects(new MqttClient({ url: `mqtt://127.0.0.1:${port}`, clientId: 'x', username: 'ha', password: 'wrong' }).connect(), /wrong username or password/);
    await assert.rejects(new MqttClient({ url: 'http://127.0.0.1:1', clientId: 'x' }).connect(), /mqtt:\/\//);
  });
});

describe('Home Assistant discovery', () => {
  const state: HaState = {
    streams: 1, transcodes: 0, bandwidth_mbps: 8, now_playing: 'Alex: Film', download_speed: 1, upload_speed: 2, downloads_paused: 'OFF', downloads_active: 3,
    pending_requests: null, services_offline: 0, services: { sonarr: 'online', client_ab12: 'offline' }, storage: { media: 71.5 },
  };

  test('lists sensors, a switch, buttons, one binary sensor per service and a sensor per volume', () => {
    const list = entities(state, { services: { sonarr: 'Sonarr', client_ab12: 'qBittorrent' }, storage: { media: '/media' } }, 'sf');
    const ids = list.map((e) => `${e.component}.${e.id}`);
    for (const id of ['sensor.streams', 'switch.downloads_paused', 'button.cleanup', 'binary_sensor.service_sonarr', 'binary_sensor.service_client_ab12', 'sensor.storage_media']) assert.ok(ids.includes(id), id);
    assert.ok(!ids.includes('sensor.pending_requests'), 'no requests sensor without a request system');
    assert.equal(new Set(ids).size, ids.length, 'ids are unique');
    const sw = list.find((e) => e.id === 'downloads_paused')!.config;
    assert.equal(sw.command_topic, 'sf/downloads_paused/set');
    assert.equal(list.find((e) => e.id === 'storage_media')!.config.name, '/media used');
  });

  test('slugs are safe for topics and template keys', () => {
    assert.equal(slug('Radarr 4K'), 'radarr_4k');
    assert.equal(slug("x'];{{"), 'x');
    assert.equal(slug('///'), 'x');
  });

  test('commands go to the right action; unknown topics do nothing', async () => {
    assert.equal(await handleCommand('streamforge/downloads_paused/set', 'ON'), 'paused');
    assert.equal(await handleCommand('streamforge/downloads_paused/set', 'OFF'), 'resumed');
    assert.equal(await handleCommand('streamforge/nope/press', ''), undefined);
    assert.equal(await handleCommand('other/cleanup/press', ''), undefined);
  });
});
