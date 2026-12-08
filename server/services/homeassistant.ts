import { randomBytes } from 'node:crypto';
import { healthSnapshot } from '../health.js';
import { audit } from '../lib/audit.js';
import { readPref, writePref } from '../lib/db.js';
import { MqttClient } from '../lib/mqtt.js';
import { VERSION } from '../version.js';
import { arrSearch } from './arr.js';
import { adapterFor, clientsSnapshot, enabledClients } from './clients/index.js';
import { runCleanup } from './cleanup.js';
import { arrInstances } from './instances.js';
import { serverApiKey } from './jellyfin.js';
import { scanAll } from './jellyfinTasks.js';
import { mainNowPlaying, notJellyfinMain } from './mainServer.js';
import { pendingRequestCount } from './requestSource.js';
import { storageForecast } from './storage.js';

/*
 * Home Assistant through MQTT. StreamForge publishes its state to a broker
 * (streams, transcodes, bandwidth, download speeds, waiting requests, each
 * service's health, how full each volume is) with MQTT discovery, so the
 * entities appear in Home Assistant on their own. It also listens for a few
 * commands: pause or resume downloads, run the stalled-download cleanup,
 * scan the libraries and search for everything missing.
 */

export interface MqttSettings {
  enabled: boolean;
  url: string;
  username: string;
  password?: string;
  /** Where StreamForge's own topics live. */
  baseTopic: string;
  /** Home Assistant's discovery prefix. */
  discoveryPrefix: string;
  intervalSeconds: number;
}

const DEFAULTS: MqttSettings = { enabled: false, url: '', username: '', baseTopic: 'streamforge', discoveryPrefix: 'homeassistant', intervalSeconds: 30 };
let settings: MqttSettings = { ...DEFAULTS, ...readPref<Partial<MqttSettings>>('mqtt', {}) };
const clientId = readPref<string>('mqttClientId', '') || `streamforge-${randomBytes(4).toString('hex')}`;
writePref('mqttClientId', clientId);

export const savedMqttPassword = () => settings.password;
export const mqttSettingsView = () => ({ ...settings, password: undefined, passwordSet: !!settings.password });
export function updateMqttSettings(patch: Partial<MqttSettings>) {
  settings = { ...settings, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };
  writePref('mqtt', settings);
  void restart();
  return mqttSettingsView();
}

/* --------------------------------- state --------------------------------- */

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'x';

export interface HaState {
  streams: number;
  transcodes: number;
  bandwidth_mbps: number;
  now_playing: string;
  download_speed: number;
  upload_speed: number;
  downloads_paused: 'ON' | 'OFF';
  downloads_active: number;
  pending_requests: number | null;
  services_offline: number;
  services: Record<string, 'online' | 'offline'>;
  storage: Record<string, number>;
}

export async function collectState(): Promise<HaState> {
  const [streams, pending] = await Promise.all([mainNowPlaying().catch(() => undefined), pendingRequestCount().catch(() => undefined)]);
  const playing = (streams ?? []).filter((s) => !s.state.isPaused);
  const transcoding = playing.filter((s) => s.state.playMethod === 'Transcode' && !s.transcode?.isVideoDirect);
  const mbps = playing.reduce((n, s) => n + ((s.transcode?.bitrate ?? s.item.bitrate ?? 0) as number) / 1e6, 0);
  const clients = clientsSnapshot().clients;
  const online = clients.filter((c) => c.online);
  const health = healthSnapshot().services.filter((s) => s.status !== 'unconfigured');
  return {
    streams: playing.length,
    transcodes: transcoding.length,
    bandwidth_mbps: Math.round(mbps * 10) / 10,
    now_playing: playing.map((s) => `${s.user.name}: ${s.item.seriesName ? `${s.item.seriesName} – ${s.item.title}` : s.item.title}`).join('; ').slice(0, 250),
    download_speed: online.reduce((n, c) => n + (c.downSpeed ?? 0), 0),
    upload_speed: online.reduce((n, c) => n + (c.upSpeed ?? 0), 0),
    downloads_paused: online.length > 0 && online.every((c) => c.paused) ? 'ON' : 'OFF',
    downloads_active: online.reduce((n, c) => n + (c.summary?.active ?? 0), 0),
    pending_requests: pending ?? null,
    services_offline: health.filter((s) => s.status === 'offline').length + clients.filter((c) => !c.online).length,
    services: Object.fromEntries([...health.map((s) => [slug(s.id), s.status === 'offline' ? 'offline' : 'online'] as const), ...clients.map((c) => [slug(`client_${c.id}`), c.online ? 'online' : 'offline'] as const)]),
    storage: Object.fromEntries(storageForecast().volumes.map((v) => [slug(v.key), Math.round(v.usage * 1000) / 10])),
  };
}

/* ------------------------------- discovery ------------------------------- */

interface Entity {
  component: 'sensor' | 'binary_sensor' | 'switch' | 'button';
  id: string;
  config: Record<string, unknown>;
}

/** The discovery entities for the current state. */
export function entities(state: HaState, names: { services: Record<string, string>; storage: Record<string, string> }, base: string): Entity[] {
  const stateTopic = `${base}/state`;
  const sensor = (id: string, name: string, extra: Record<string, unknown>): Entity => ({ component: 'sensor', id, config: { name, state_topic: stateTopic, value_template: `{{ value_json.${id} }}`, ...extra } });
  const list: Entity[] = [
    sensor('streams', 'Streams', { icon: 'mdi:play-network', state_class: 'measurement', json_attributes_topic: stateTopic, json_attributes_template: '{{ {"now_playing": value_json.now_playing} | tojson }}' }),
    sensor('transcodes', 'Transcodes', { icon: 'mdi:swap-horizontal', state_class: 'measurement' }),
    sensor('bandwidth_mbps', 'Streaming bandwidth', { unit_of_measurement: 'Mbit/s', device_class: 'data_rate', state_class: 'measurement' }),
    sensor('download_speed', 'Download speed', { unit_of_measurement: 'B/s', device_class: 'data_rate', state_class: 'measurement', suggested_unit_of_measurement: 'MB/s' }),
    sensor('upload_speed', 'Upload speed', { unit_of_measurement: 'B/s', device_class: 'data_rate', state_class: 'measurement', suggested_unit_of_measurement: 'MB/s' }),
    sensor('downloads_active', 'Active downloads', { icon: 'mdi:download', state_class: 'measurement' }),
    sensor('services_offline', 'Services offline', { icon: 'mdi:server-network-off', state_class: 'measurement' }),
    {
      component: 'switch',
      id: 'downloads_paused',
      config: { name: 'Downloads paused', icon: 'mdi:pause-circle', state_topic: stateTopic, value_template: '{{ value_json.downloads_paused }}', command_topic: `${base}/downloads_paused/set` },
    },
    { component: 'button', id: 'cleanup', config: { name: 'Clean up stalled downloads', icon: 'mdi:broom', command_topic: `${base}/cleanup/press` } },
    { component: 'button', id: 'search_missing', config: { name: 'Search for missing', icon: 'mdi:magnify', command_topic: `${base}/search_missing/press` } },
  ];
  if (state.pending_requests !== null) list.push(sensor('pending_requests', 'Requests waiting', { icon: 'mdi:inbox-arrow-down', state_class: 'measurement' }));
  if (!notJellyfinMain()) list.push({ component: 'button', id: 'scan_library', config: { name: 'Scan libraries', icon: 'mdi:folder-refresh', command_topic: `${base}/scan_library/press` } });
  for (const id of Object.keys(state.services)) {
    list.push({ component: 'binary_sensor', id: `service_${id}`, config: { name: names.services[id] ?? id, device_class: 'connectivity', state_topic: stateTopic, value_template: `{{ 'ON' if value_json.services['${id}'] == 'online' else 'OFF' }}` } });
  }
  for (const id of Object.keys(state.storage)) {
    list.push({ component: 'sensor', id: `storage_${id}`, config: { name: `${names.storage[id] ?? id} used`, unit_of_measurement: '%', icon: 'mdi:harddisk', state_class: 'measurement', state_topic: stateTopic, value_template: `{{ value_json.storage['${id}'] }}` } });
  }
  return list;
}

/* ------------------------------- connection ------------------------------ */

interface Status {
  connected: boolean;
  lastError?: string;
  lastPublish?: string;
  since?: string;
}
let status: Status = { connected: false };
export const mqttStatus = () => ({ ...status, enabled: settings.enabled });

let client: MqttClient | undefined;
let publishTimer: NodeJS.Timeout | undefined;
let retryTimer: NodeJS.Timeout | undefined;
let backoff = 5_000;
let published = new Set<string>(readPref<string[]>('mqttDiscovery', []));

const device = () => ({ identifiers: ['streamforge'], name: 'StreamForge', manufacturer: 'StreamForge', model: 'Media server control centre', sw_version: VERSION });

function names() {
  const services: Record<string, string> = {};
  for (const s of healthSnapshot().services) services[slug(s.id)] = s.name;
  for (const c of clientsSnapshot().clients) services[slug(`client_${c.id}`)] = c.name;
  const storage: Record<string, string> = {};
  for (const v of storageForecast().volumes) storage[slug(v.key)] = v.label;
  return { services, storage };
}

async function publishAll(withDiscovery: boolean) {
  const c = client;
  if (!c?.connected) return;
  const base = settings.baseTopic;
  const state = await collectState();
  if (withDiscovery) {
    const now = new Set<string>();
    for (const e of entities(state, names(), base)) {
      const topic = `${settings.discoveryPrefix}/${e.component}/streamforge/${e.id}/config`;
      now.add(topic);
      c.publish(topic, JSON.stringify({ ...e.config, unique_id: `streamforge_${e.id}`, object_id: `streamforge_${e.id}`, availability_topic: `${base}/status`, device: device() }), true);
    }
    // Entities that went away (a removed service or volume) are removed from Home Assistant too.
    for (const topic of published) if (!now.has(topic)) c.publish(topic, '', true);
    published = now;
    writePref('mqttDiscovery', [...now]);
  }
  c.publish(`${base}/state`, JSON.stringify(state), true);
  status.lastPublish = new Date().toISOString();
}

const actor = { userName: 'Home Assistant' };

/** Runs a command that arrived over MQTT. Returns what was done, for tests and the audit log. */
export async function handleCommand(topic: string, payload: string): Promise<string | undefined> {
  const base = settings.baseTopic;
  if (topic === `${base}/downloads_paused/set`) {
    const pause = payload.trim().toUpperCase() === 'ON';
    for (const c of enabledClients()) await adapterFor(c).setPaused(pause).catch(() => undefined);
    audit(actor, `[downloads] ${pause ? 'paused' : 'resumed'} every download client`);
    return pause ? 'paused' : 'resumed';
  }
  if (topic === `${base}/cleanup/press`) {
    const out = await runCleanup();
    audit(actor, `[downloads] stalled-download cleanup run: ${out.filter((e) => e.outcome === 'done').length} removed`);
    return 'cleanup';
  }
  if (topic === `${base}/search_missing/press`) {
    let n = 0;
    for (const inst of [...arrInstances('sonarr'), ...arrInstances('radarr')]) await arrSearch(inst, []).then(() => n++).catch(() => undefined);
    audit(actor, `[library] missing search started on ${n} instance${n === 1 ? '' : 's'}`);
    return 'search';
  }
  if (topic === `${base}/scan_library/press` && !notJellyfinMain()) {
    const key = serverApiKey();
    if (!key) return undefined;
    await scanAll({ token: key, deviceId: 'streamforge-server', userId: '' });
    audit(actor, '[jellyfin] library scan: all libraries');
    return 'scan';
  }
  return undefined;
}

function stop() {
  clearInterval(publishTimer);
  clearTimeout(retryTimer);
  publishTimer = retryTimer = undefined;
  const c = client;
  client = undefined;
  if (c?.connected) c.publish(`${settings.baseTopic}/status`, 'offline', true);
  c?.removeAllListeners();
  c?.end();
  status = { ...status, connected: false };
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => void connect(), backoff);
  retryTimer.unref();
  backoff = Math.min(backoff * 2, 5 * 60_000);
}

async function connect() {
  if (!settings.enabled || !settings.url) return;
  const base = settings.baseTopic;
  const c = new MqttClient({ url: settings.url, clientId, username: settings.username || undefined, password: settings.password, keepaliveSeconds: 60, will: { topic: `${base}/status`, payload: 'offline', retain: true } });
  client = c;
  try {
    await c.connect();
  } catch (err) {
    if (client !== c) return;
    client = undefined;
    status = { connected: false, lastError: (err as Error).message };
    scheduleRetry();
    return;
  }
  if (client !== c) return c.end();
  backoff = 5_000;
  status = { connected: true, since: new Date().toISOString(), lastPublish: status.lastPublish };
  c.on('message', (topic, payload) => {
    // Home Assistant restarted: send discovery again.
    if (topic === `${settings.discoveryPrefix}/status` && payload === 'online') return void publishAll(true).catch(() => undefined);
    void handleCommand(topic, payload)
      .then((done) => (done ? publishAll(false) : undefined))
      .catch((e: Error) => audit(actor, `[downloads] command ${topic} failed: ${e.message}`, false));
  });
  c.on('close', (e) => {
    if (client !== c) return;
    client = undefined;
    clearInterval(publishTimer);
    status = { connected: false, lastError: e?.message ?? 'The broker closed the connection' };
    scheduleRetry();
  });
  c.subscribe([`${base}/+/set`, `${base}/+/press`, `${settings.discoveryPrefix}/status`]);
  c.publish(`${base}/status`, 'online', true);
  await publishAll(true).catch((e: Error) => (status.lastError = e.message));
  let n = 0;
  publishTimer = setInterval(() => {
    // Discovery again every ten minutes picks up new services and volumes.
    void publishAll(++n % Math.max(1, Math.round(600 / settings.intervalSeconds)) === 0).catch((e: Error) => (status.lastError = e.message));
  }, settings.intervalSeconds * 1000);
  publishTimer.unref();
}

async function restart() {
  stop();
  backoff = 5_000;
  await connect();
}

export function startHomeAssistant() {
  void connect();
}

/** Connects with the given settings once, without saving them. */
export async function testMqtt(s: Pick<MqttSettings, 'url' | 'username' | 'password'>) {
  const c = new MqttClient({ url: s.url, clientId: `${clientId}-test`, username: s.username || undefined, password: s.password, timeoutMs: 8000 });
  await c.connect();
  c.end();
}
