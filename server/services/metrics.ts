import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { downloadSnapshot, healthSnapshot } from '../health.js';
import { hostSnapshot } from '../host.js';
import { cache } from '../lib/cache.js';
import { db, readPref, writePref } from '../lib/db.js';
import { VERSION } from '../version.js';
import { clientsSnapshot } from './clients/index.js';
import { collectState } from './homeassistant.js';
import { storageForecast } from './storage.js';

/*
 * Prometheus metrics at /metrics, for Grafana and friends. Off until switched
 * on, and always behind its own token. The numbers name services and disks,
 * never people or what they watch.
 */

const PREF = 'metrics';
interface Saved {
  enabled: boolean;
  /** SHA-256 of the token; the token itself is only shown once. */
  hash?: string;
}
const saved = (): Saved => ({ enabled: false, ...readPref<Partial<Saved>>(PREF, {}) });
const sha = (s: string) => createHash('sha256').update(s).digest();

export const metricsStatus = () => ({ enabled: saved().enabled, tokenSet: !!saved().hash });

export function newMetricsToken() {
  const token = `sfm_${randomBytes(24).toString('base64url')}`;
  writePref(PREF, { ...saved(), hash: sha(token).toString('hex') });
  return token;
}

/** Switches the endpoint on or off. The first time, a token is made and returned. */
export function setMetrics(enabled: boolean) {
  writePref(PREF, { ...saved(), enabled });
  const token = enabled && !saved().hash ? newMetricsToken() : undefined;
  return { ...metricsStatus(), token };
}

/* --------------------------------- format --------------------------------- */

export interface Metric {
  name: string;
  help: string;
  type: 'gauge' | 'counter';
  values: { labels?: Record<string, string>; value: number | undefined }[];
}

const label = (v: string) => v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');

/** The Prometheus text format. Values that aren't known are left out. */
export function exposition(metrics: Metric[]) {
  const out: string[] = [];
  for (const m of metrics) {
    const lines = m.values
      .filter((v) => v.value !== undefined && Number.isFinite(v.value))
      .map((v) => {
        const labels = Object.entries(v.labels ?? {}).map(([k, x]) => `${k}="${label(x)}"`);
        return `${m.name}${labels.length ? `{${labels.join(',')}}` : ''} ${v.value}`;
      });
    if (lines.length) out.push(`# HELP ${m.name} ${m.help}`, `# TYPE ${m.name} ${m.type}`, ...lines);
  }
  return `${out.join('\n')}\n`;
}

const gauge = (name: string, help: string, values: Metric['values'] | number | undefined): Metric => ({ name: `streamforge_${name}`, help, type: 'gauge', values: Array.isArray(values) ? values : [{ value: values }] });

async function collect() {
  const s = await collectState();
  const health = healthSnapshot().services.filter((x) => x.status !== 'unconfigured');
  const clients = clientsSnapshot().clients;
  const volumes = storageForecast().volumes;
  const host = hostSnapshot();
  const vol = (pick: (v: (typeof volumes)[number]) => number | undefined) => volumes.map((v) => ({ labels: { volume: v.label, key: v.key }, value: pick(v) }));
  const requests = db.prepare('SELECT status, COUNT(*) AS n FROM requests GROUP BY status').all() as { status: string; n: number }[];
  const recorded = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(watched_ms), 0) AS ms FROM plays').get() as { n: number; ms: number };
  return exposition([
    gauge('info', 'StreamForge version.', [{ labels: { version: VERSION }, value: 1 }]),
    gauge('streams', 'Streams playing now.', s.streams),
    gauge('transcodes', 'Streams having their video converted now.', s.transcodes),
    gauge('stream_bandwidth_bits_per_second', 'Bandwidth of the streams playing now.', s.bandwidth_mbps * 1e6),
    gauge('plays_recorded', 'Plays on record.', recorded.n),
    gauge('watched_seconds_recorded', 'Watch time on record.', Math.round(recorded.ms / 1000)),
    gauge('service_up', 'Whether a service answers (1) or not (0).', [
      ...health.map((x) => ({ labels: { service: x.id, name: x.name }, value: x.status === 'offline' ? 0 : 1 })),
      ...clients.map((c) => ({ labels: { service: `client_${c.id}`, name: c.name }, value: c.online ? 1 : 0 })),
    ]),
    gauge('service_latency_seconds', 'How long a service took to answer its last check.', health.map((x) => ({ labels: { service: x.id, name: x.name }, value: x.latencyMs === undefined ? undefined : x.latencyMs / 1000 }))),
    gauge('download_bytes_per_second', 'Download speed of a download client.', clients.filter((c) => c.online).map((c) => ({ labels: { client: c.name, id: c.id }, value: c.downSpeed }))),
    gauge('upload_bytes_per_second', 'Upload speed of a download client.', clients.filter((c) => c.online).map((c) => ({ labels: { client: c.name, id: c.id }, value: c.upSpeed }))),
    gauge('queue_download_bytes_per_second', 'Speed worked out from the Sonarr, Radarr, Lidarr and Readarr queues.', downloadSnapshot().available ? downloadSnapshot().current : undefined),
    gauge('downloads_active', 'Downloads in progress.', s.downloads_active),
    gauge('requests_pending', 'Requests waiting for a decision.', s.pending_requests ?? undefined),
    gauge('requests', 'StreamForge requests by status.', requests.map((r) => ({ labels: { status: r.status }, value: r.n }))),
    gauge('volume_size_bytes', 'Size of a volume.', vol((v) => v.total)),
    gauge('volume_used_bytes', 'Space used on a volume.', vol((v) => v.used)),
    gauge('volume_growth_bytes_per_day', 'How fast a volume is filling up.', vol((v) => v.growthPerDay)),
    gauge('volume_days_left', 'Days until a volume is full, at this pace.', vol((v) => v.daysLeft)),
    gauge('host_cpu_ratio', 'Processor use of the host, 0 to 1.', host.current?.cpu === undefined ? undefined : host.current.cpu / 100),
  ]);
}

/* -------------------------------- endpoint -------------------------------- */

export const metricsRouter = Router();
metricsRouter.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false }));
metricsRouter.get('/', async (req, res) => {
  const s = saved();
  if (!s.enabled || !s.hash) {
    res.status(404).type('text/plain').send('Metrics are switched off\n');
    return;
  }
  const token = /^Bearer\s+(\S{1,200})$/i.exec(req.get('authorization') ?? '')?.[1] ?? '';
  if (!timingSafeEqual(sha(token), Buffer.from(s.hash, 'hex'))) {
    res.status(401).set('WWW-Authenticate', 'Bearer').type('text/plain').send('Wrong or missing token\n');
    return;
  }
  try {
    // Several scrapers, or one in a hurry, share an answer.
    const body = await cache.get('metrics', 5_000, collect);
    res.set({ 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' }).send(body);
  } catch (err) {
    res.status(500).type('text/plain').send(`Couldn’t collect metrics: ${(err as Error).message}\n`);
  }
});
