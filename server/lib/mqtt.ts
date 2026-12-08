import { EventEmitter } from 'node:events';
import net from 'node:net';
import tls from 'node:tls';

/*
 * A small MQTT 3.1.1 client: connect (with a last will), publish and
 * subscribe at QoS 0, keep-alive pings. Enough to talk to Home Assistant's
 * broker (Mosquitto, EMQX, …) without a dependency. Reconnecting is left to
 * the caller.
 */

export interface MqttOptions {
  /** mqtt://host:1883 or mqtts://host:8883 */
  url: string;
  clientId: string;
  username?: string;
  password?: string;
  keepaliveSeconds?: number;
  will?: { topic: string; payload: string; retain?: boolean };
  timeoutMs?: number;
  /** mqtts: accept self-signed certificates. */
  insecure?: boolean;
}

const CONNACK_ERRORS: Record<number, string> = {
  1: 'the broker doesn’t accept MQTT 3.1.1',
  2: 'the broker refused the client id',
  3: 'the broker is unavailable',
  4: 'wrong username or password',
  5: 'not authorised',
};

/* ------------------------------- encoding ------------------------------- */

export function encodeLength(n: number): Buffer {
  const out: number[] = [];
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    out.push(byte);
  } while (n > 0);
  return Buffer.from(out);
}

const str = (s: string | Buffer) => {
  const b = typeof s === 'string' ? Buffer.from(s, 'utf8') : s;
  const len = Buffer.alloc(2);
  len.writeUInt16BE(b.length);
  return Buffer.concat([len, b]);
};

const packet = (header: number, body: Buffer) => Buffer.concat([Buffer.from([header]), encodeLength(body.length), body]);

export function connectPacket(o: MqttOptions): Buffer {
  let flags = 0x02; // clean session
  const payload: Buffer[] = [str(o.clientId)];
  if (o.will) {
    flags |= 0x04 | (o.will.retain ? 0x20 : 0);
    payload.push(str(o.will.topic), str(o.will.payload));
  }
  if (o.username) {
    flags |= 0x80;
    payload.push(str(o.username));
    if (o.password !== undefined) {
      flags |= 0x40;
      payload.push(str(o.password));
    }
  }
  const keepalive = Buffer.alloc(2);
  keepalive.writeUInt16BE(o.keepaliveSeconds ?? 60);
  return packet(0x10, Buffer.concat([str('MQTT'), Buffer.from([4, flags]), keepalive, ...payload]));
}

export const publishPacket = (topic: string, payload: string | Buffer, retain = false) => packet(0x30 | (retain ? 1 : 0), Buffer.concat([str(topic), Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8')]));

export function subscribePacket(id: number, topics: string[]) {
  const pid = Buffer.alloc(2);
  pid.writeUInt16BE(id);
  return packet(0x82, Buffer.concat([pid, ...topics.map((t) => Buffer.concat([str(t), Buffer.from([0])]))]));
}

/** Splits a stream into whole packets; returns the packets and what's left over. */
export function readPackets(buf: Buffer): { packets: { type: number; flags: number; body: Buffer }[]; rest: Buffer } {
  const packets: { type: number; flags: number; body: Buffer }[] = [];
  let i = 0;
  while (i < buf.length) {
    let len = 0;
    let mult = 1;
    let j = i + 1;
    let complete = false;
    for (let k = 0; k < 4 && j < buf.length; k++, j++) {
      len += (buf[j]! & 0x7f) * mult;
      mult *= 128;
      if (!(buf[j]! & 0x80)) {
        complete = true;
        j++;
        break;
      }
    }
    if (!complete || j + len > buf.length) break;
    packets.push({ type: buf[i]! >> 4, flags: buf[i]! & 0x0f, body: buf.subarray(j, j + len) });
    i = j + len;
  }
  return { packets, rest: buf.subarray(i) };
}

/** Topic filter matching with + and #. */
export function topicMatches(filter: string, topic: string) {
  const f = filter.split('/');
  const t = topic.split('/');
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return true;
    if (i >= t.length) return false;
    if (f[i] !== '+' && f[i] !== t[i]) return false;
  }
  return f.length === t.length;
}

/* -------------------------------- client -------------------------------- */

export class MqttClient extends EventEmitter<{ message: [topic: string, payload: string]; close: [error?: Error] }> {
  private socket?: net.Socket;
  private buf = Buffer.alloc(0);
  private ping?: NodeJS.Timeout;
  private nextId = 1;
  connected = false;

  constructor(private readonly o: MqttOptions) {
    super();
  }

  connect(): Promise<void> {
    const u = new URL(this.o.url);
    const secure = u.protocol === 'mqtts:' || u.protocol === 'ssl:';
    if (!['mqtt:', 'mqtts:', 'tcp:', 'ssl:'].includes(u.protocol)) return Promise.reject(new Error('The address must start with mqtt:// or mqtts://'));
    const port = Number(u.port) || (secure ? 8883 : 1883);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (e: Error) => {
        if (settled) return;
        settled = true;
        this.destroy(e);
        reject(e);
      };
      const timer = setTimeout(() => fail(new Error('Timed out connecting to the broker')), this.o.timeoutMs ?? 10_000);
      const s = secure ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: !this.o.insecure }) : net.connect({ host, port });
      this.socket = s;
      s.once(secure ? 'secureConnect' : 'connect', () => s.write(connectPacket(this.o)));
      s.on('data', (d: Buffer) => {
        this.buf = Buffer.concat([this.buf, d]);
        const { packets, rest } = readPackets(this.buf);
        this.buf = Buffer.from(rest);
        for (const p of packets) {
          if (p.type === 2) {
            clearTimeout(timer);
            const code = p.body[1] ?? 0;
            if (code !== 0) return fail(new Error(`The broker said no: ${CONNACK_ERRORS[code] ?? `code ${code}`}`));
            settled = true;
            this.connected = true;
            const ka = (this.o.keepaliveSeconds ?? 60) * 1000;
            this.ping = setInterval(() => this.socket?.write(Buffer.from([0xc0, 0])), Math.max(1000, ka * 0.75));
            this.ping.unref();
            resolve();
          } else if (p.type === 3) this.onPublish(p.flags, p.body);
        }
      });
      s.on('error', (e) => (settled ? this.destroy(e) : fail(e)));
      s.on('close', () => {
        clearTimeout(timer);
        if (!settled) fail(new Error('The broker closed the connection'));
        else this.destroy();
      });
    });
  }

  private onPublish(flags: number, body: Buffer) {
    const tlen = body.readUInt16BE(0);
    const topic = body.subarray(2, 2 + tlen).toString('utf8');
    const qos = (flags >> 1) & 3;
    let off = 2 + tlen;
    if (qos > 0) {
      const id = body.readUInt16BE(off);
      off += 2;
      // Acknowledge QoS 1 so the broker stops resending; QoS 2 isn't asked for.
      if (qos === 1) this.socket?.write(Buffer.from([0x40, 2, id >> 8, id & 0xff]));
    }
    this.emit('message', topic, body.subarray(off).toString('utf8'));
  }

  publish(topic: string, payload: string, retain = false) {
    if (!this.connected) return false;
    return this.socket!.write(publishPacket(topic, payload, retain));
  }

  subscribe(topics: string[]) {
    if (!this.connected || !topics.length) return;
    const id = this.nextId++;
    if (this.nextId > 0xffff) this.nextId = 1;
    this.socket!.write(subscribePacket(id, topics));
  }

  /** Disconnects politely (no last will). */
  end() {
    if (this.connected) this.socket?.write(Buffer.from([0xe0, 0]));
    this.destroy();
  }

  private destroy(e?: Error) {
    const was = this.connected || !!this.socket;
    this.connected = false;
    clearInterval(this.ping);
    this.ping = undefined;
    this.socket?.destroy();
    this.socket = undefined;
    if (was) this.emit('close', e);
  }
}
