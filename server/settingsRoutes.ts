import path from 'node:path';
import { policyStatus, savePolicySettings } from './services/streamPolicy.js';
import { WINDOW_DAYS } from './services/rules.js';
import { appProbe } from './services/extraApps.js';
import type { Request, Response } from 'express';
import { requireAdmin } from './auth.js';
import { AREAS, memberAccess, setMemberAccess } from './access.js';
import { Router } from 'express';
import { readPref, writePref } from './lib/db.js';
import { audit } from './lib/audit.js';
import { z } from 'zod';
import { createClient, UpstreamError } from './lib/http.js';
import { sessions } from './lib/sessions.js';
import * as jellyfin from './services/jellyfin.js';
import { arrProbe } from './services/arr.js';
import { seerrClient, seerrProbe } from './services/seerr.js';
import { infinidiskProbe, infinidiskTarget } from './services/infinidisk.js';
import { bazarrClient, bazarrProbe } from './services/bazarr.js';
import { shokoClient, shokoProbe } from './services/shoko.js';
import {
  addPushSubscription,
  CHANNEL_TYPES,
  ChannelError,
  describeChannel,
  EVENT_TYPES,
  hasPushSubscription,
  notificationsStatus,
  removeChannel,
  removePushSubscription,
  saveChannel,
  setPublicUrl,
  testChannel,
} from './services/notify.js';
import { describeOidc, discover, updateOidc } from './services/oidc.js';
import { moonfinSettings, moonfinStatus, moonfinWebUrl, saveMoonfin } from './services/moonfin.js';
import { ctxOf } from './auth.js';
import { disable as disableMfa, mfaUsers } from './services/mfa.js';
import { hasServerKey } from './services/jellyfin.js';
import { BackupError, canSelfRestart, createBackup, restartSoon, restoreBackup } from './services/backup.js';
import { allTokens, removeToken } from './services/tokens.js';
import { mqttSettingsView, mqttStatus, savedMqttPassword, testMqtt, updateMqttSettings } from './services/homeassistant.js';
import { startTautulliImport, tautulliStatus, testTautulli } from './services/tautulli.js';
import { statusPageCandidates, statusPageSettings, updateStatusPage } from './services/statusPage.js';
import { addClient, adapterFor, CLIENT_FIELDS, CLIENT_NAMES, CLIENT_TYPES, describeClients, getClient, removeClient, updateClient } from './services/clients/index.js';
import { addInstance, describeInstances, getStoredInstance, removeInstance, updateInstance } from './services/instances.js';
import { describeServers, getStoredServer, ignoredServers, MEDIA_SERVER_NAMES, updateServer, type MediaServerType } from './services/mediaServers.js';
import * as plex from './services/plex.js';
import * as silo from './services/silo.js';
import { isMainServer, notJellyfinMain } from './services/mainServer.js';
import { APPS, discoverApps, fromConnectedApps, type AppId } from './services/appDiscovery.js';
import { kometaSettings, updateKometa } from './services/kometa.js';
import { seerrTurnedOn } from './services/requests.js';
import { saveAppApi } from './appapi/base.js';
import { collectionSettings, updateCollectionSettings } from './services/kometaCollections.js';
import type { HealthProbe, ServiceId } from './services/types.js';
import {
  describe,
  infinidiskSettings,
  isComplete,
  isConfigured,
  isEnabled,
  resetSettings,
  resolve,
  saveSettings,
  SERVICE_IDS,
  SERVICE_NAMES,
  canDisable,
  setEnabled,
  type ServiceSettings,
} from './settings.js';

/* ------------------------------ validation ----------------------------- */

function isHttpUrl(v: string) {
  try {
    const u = new URL(v);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password;
  } catch {
    return false;
  }
}

export const urlField = z
  .string()
  .trim()
  .max(2048)
  .refine((v) => v === '' || isHttpUrl(v), 'Enter a full http:// or https:// address')
  .transform((v) => v.replace(/\/+$/, ''));

const pathField = z
  .string()
  .trim()
  .max(512)
  .refine((v) => v === '' || /^\/\S*$/.test(v), 'Must start with / and contain no spaces');

const body = z
  .object({
    url: urlField.optional(),
    publicUrl: urlField.optional(),
    /** Omitted = keep the saved key; empty string = remove it. */
    apiKey: z.string().trim().max(1024).optional(),
    /** Spokarr, Shoko and OpenSubsonic: the account they sign in with. */
    username: z.string().trim().max(256).optional(),
    /** OpenSubsonic only: a label for the connected server. */
    serverName: z.string().trim().max(128).optional(),
    /** OpenSubsonic only: show extended info (Aurral's extras). */
    extendedInfo: z.boolean().optional(),
    authHeader: z
      .string()
      .trim()
      .max(128)
      .regex(/^[A-Za-z0-9-]*$/, 'Header names may only contain letters, digits and dashes')
      .optional(),
    statusPath: pathField.optional(),
    healthPath: pathField.optional(),
    mounts: z.array(z.string().trim().max(1024)).max(32).optional(),
  })
  .strict();
type Body = z.infer<typeof body>;

const origin = (url?: string) => (url ? new URL(url).origin : undefined);

/** Applies the submitted fields on top of the current settings. */
function merge(id: ServiceId, b: Body): ServiceSettings {
  const current = resolve(id).settings;
  const next: ServiceSettings = { url: current.url, publicUrl: current.publicUrl, apiKey: current.apiKey };
  if (b.url !== undefined) next.url = b.url;
  if (b.publicUrl !== undefined) next.publicUrl = b.publicUrl;
  if (b.apiKey !== undefined) next.apiKey = b.apiKey;
  if (id === 'spokarr' || id === 'shoko' || id === 'opensubsonic') next.username = b.username ?? current.username;
  if (id === 'opensubsonic') next.serverName = b.serverName ?? current.serverName;
  if (id === 'opensubsonic') next.extendedInfo = b.extendedInfo ?? current.extendedInfo;
  if (id === 'infinidisk') {
    next.authHeader = b.authHeader ?? current.authHeader;
    next.statusPath = b.statusPath ?? current.statusPath;
    next.healthPath = b.healthPath ?? current.healthPath;
    next.mounts = b.mounts ?? current.mounts;
  }
  // Never send a saved key to a different server unless it was re-entered.
  if (b.apiKey === undefined && current.apiKey && origin(next.url) !== origin(current.url)) {
    const passwordMode = id === 'spokarr' || id === 'shoko' || (id === 'opensubsonic' && !!next.username);
    throw new SettingsError(passwordMode ? 'Re-enter the password when changing the server address.' : 'Re-enter the API key when changing the server address.');
  }
  return next;
}

class SettingsError extends Error {}

function missing(id: ServiceId, s: ServiceSettings) {
  if (isComplete(id, s)) return undefined;
  if (id === 'jellyfin') return 'Enter the Jellyfin server address.';
  if (id === 'infinidisk') return 'Enter a server address or at least one local mount path.';
  if (id === 'tdarr' || id === 'unmanic') return 'Enter the server address.';
  if (id === 'spokarr') return 'Enter the server address, username and password.';
  if (id === 'shoko') return 'Enter the server address and a Shoko username.';
  if (id === 'opensubsonic') return s.url ? 'Enter the API key, or a username and password.' : 'Enter the server address and API key.';
  return s.url ? 'Enter the API key.' : 'Enter the server address and API key.';
}

/* -------------------------------- testing ------------------------------ */

/** Runs the service's health probe against candidate settings without saving. */
export async function testSettings(id: ServiceId, s: ServiceSettings): Promise<HealthProbe> {
  const { url = '', apiKey = '' } = s;
  switch (id) {
    case 'jellyfin':
      return jellyfin.probe({ url, apiKey: apiKey || undefined });
    case 'sonarr':
    case 'radarr':
    case 'prowlarr':
    case 'lidarr':
    case 'readarr':
      return arrProbe(createClient(id, url, { 'X-Api-Key': apiKey }), id === 'sonarr' || id === 'radarr' ? 'v3' : 'v1');
    case 'bazarr':
      return bazarrProbe(bazarrClient(url, apiKey));
    case 'seerr':
      return seerrProbe(seerrClient(url, apiKey));
    case 'infinidisk':
      return infinidiskProbe(infinidiskTarget(infinidiskSettings(s)));
    case 'whisparr':
    case 'tdarr':
    case 'unmanic':
    case 'audiobookshelf':
    case 'autobrr':
      return appProbe(id, { url, apiKey: apiKey || undefined })!();
    case 'spokarr':
      return appProbe(id, { url, apiKey, username: s.username })!();
    case 'opensubsonic':
      return appProbe(id, { url, apiKey, username: s.username })!();
    case 'shoko':
      // A fresh client, so a person pressing Test may sign in again after a refusal.
      return shokoProbe(shokoClient({ url, apiKey, username: s.username }));
  }
}

async function runTest(id: ServiceId, s: ServiceSettings) {
  const started = performance.now();
  try {
    const r = await testSettings(id, s);
    return {
      ok: true as const,
      version: r.version,
      latencyMs: Math.round(performance.now() - started),
      issues: r.issues,
    };
  } catch (err) {
    const message = err instanceof UpstreamError ? err.message : 'Unexpected error while testing';
    if (!(err instanceof UpstreamError)) console.error(`[settings] test ${id}`, err);
    return { ok: false as const, message };
  }
}

/* -------------------------------- routes ------------------------------- */

function serviceParam(req: Request, res: Response): ServiceId | undefined {
  const id = String(req.params.id) as ServiceId;
  if (!SERVICE_IDS.includes(id)) {
    res.status(404).json({ error: 'not_found', message: 'Unknown service' });
    return undefined;
  }
  return id;
}

function parseBody(id: ServiceId, req: Request, res: Response): ServiceSettings | undefined {
  const parsed = body.safeParse(req.body ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    res.status(400).json({ error: 'bad_request', field: issue?.path.join('.'), message: issue?.message ?? 'Invalid settings' });
    return undefined;
  }
  try {
    return merge(id, parsed.data);
  } catch (err) {
    if (err instanceof SettingsError) {
      res.status(400).json({ error: 'bad_request', field: 'apiKey', message: err.message });
      return undefined;
    }
    throw err;
  }
}

export const settingsRouter = Router();
settingsRouter.use(requireAdmin);

settingsRouter.get('/services', (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ services: SERVICE_IDS.map(describe) });
});

settingsRouter.post('/services/:id/test', async (req, res) => {
  const id = serviceParam(req, res);
  if (!id) return;
  const s = parseBody(id, req, res);
  if (!s) return;
  const gap = missing(id, s);
  if (gap) {
    res.json({ ok: false, message: gap });
    return;
  }
  res.json(await runTest(id, s));
});

settingsRouter.put('/services/:id', (req, res) => {
  const id = serviceParam(req, res);
  if (!id) return;
  const s = parseBody(id, req, res);
  if (!s) return;
  if (id === 'jellyfin' && notJellyfinMain()) {
    res.status(400).json({ error: 'bad_request', message: 'This install uses Plex or Emby. Each install watches the one media server chosen at setup.' });
    return;
  }
  if (id === 'jellyfin' && !s.url) {
    res.status(400).json({ error: 'bad_request', field: 'url', message: 'Jellyfin is required for signing in.' });
    return;
  }
  const previous = resolve(id).settings;
  saveSettings(id, s, req.session!.userName);
  // Entering a service's details means it's wanted: switch it back on if setup turned it off.
  if (s.url && canDisable(id) && !isEnabled(id)) setEnabled(id, true);
  // Only one request system is on: connecting Seerr makes it the one.
  if (id === 'seerr' && isEnabled('seerr')) {
    seerrTurnedOn();
    saveAppApi({ enabled: false });
  }
  // Sessions belong to the old Jellyfin server; they mean nothing on a new one.
  const signedOut = id === 'jellyfin' && origin(previous.url) !== origin(s.url);
  if (signedOut) sessions.clear();
  audit(req, `[settings] ${SERVICE_NAMES[id]} updated`);
  res.json({ service: describe(id), signedOut });
});

settingsRouter.delete('/services/:id', (req, res) => {
  const id = serviceParam(req, res);
  if (!id) return;
  if (id === 'jellyfin' && !describe('jellyfin').envAvailable) {
    res.status(400).json({
      error: 'bad_request',
      message: 'There is no Jellyfin address in the environment to fall back to.',
    });
    return;
  }
  const previous = resolve(id).settings;
  resetSettings(id);
  const signedOut = id === 'jellyfin' && origin(previous.url) !== origin(resolve(id).settings.url);
  if (signedOut) sessions.clear();
  audit(req, `[settings] ${SERVICE_NAMES[id]} reset to environment`);
  res.json({ service: describe(id), signedOut });
});

settingsRouter.put('/services/:id/enabled', (req, res) => {
  const id = serviceParam(req, res);
  if (!id) return;
  const parsed = z.object({ enabled: z.boolean() }).strict().safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'bad_request', message: 'Expected { enabled: boolean }' });
    return;
  }
  if (!canDisable(id)) {
    res.status(400).json({ error: 'bad_request', message: `${SERVICE_NAMES[id]} is required and can't be disabled.` });
    return;
  }
  setEnabled(id, parsed.data.enabled);
  // Only one request system is on: switching Seerr on switches StreamForge's own requests off.
  if (id === 'seerr' && parsed.data.enabled) {
    seerrTurnedOn();
    // The requests API for apps is part of StreamForge's own requests.
    saveAppApi({ enabled: false });
  }
  audit(req, `[settings] ${SERVICE_NAMES[id]} ${parsed.data.enabled ? 'enabled' : 'disabled'}`);
  res.json({ service: describe(id), signedOut: false });
});

/* ------------------------- extra Sonarr/Radarr ------------------------- */

const instanceBody = z
  .object({
    kind: z.enum(['sonarr', 'radarr']).optional(),
    name: z.string().trim().min(1, 'Give the instance a name').max(40).optional(),
    url: urlField.optional(),
    apiKey: z.string().trim().max(1024).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

function badRequest(res: Response, message: string, field?: string) {
  res.status(400).json({ error: 'bad_request', field, message });
}

settingsRouter.get('/instances', (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ instances: describeInstances() });
});

/** Tests candidate details; reuses the saved key when `id` is given and no key is. */
settingsRouter.post('/instances/test', async (req, res) => {
  const parsed = instanceBody.extend({ id: z.string().max(64).optional() }).safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message ?? 'Invalid', parsed.error.issues[0]?.path.join('.'));
  const b = parsed.data;
  const saved = b.id ? getStoredInstance(b.id) : undefined;
  const apiKey = b.apiKey || saved?.apiKey;
  const url = b.url ?? saved?.url;
  if (!url || !apiKey) return res.json({ ok: false, message: 'Enter the server address and API key.' });
  if (saved && !b.apiKey && origin(url) !== origin(saved.url)) {
    return res.json({ ok: false, message: 'Re-enter the API key when changing the server address.' });
  }
  res.json(await runTest(b.kind ?? saved?.kind ?? 'sonarr', { url, apiKey }));
});

settingsRouter.post('/instances', (req, res) => {
  const parsed = instanceBody.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message ?? 'Invalid', parsed.error.issues[0]?.path.join('.'));
  const { kind, name, url, apiKey } = parsed.data;
  if (!kind) return badRequest(res, 'Missing kind');
  if (!name) return badRequest(res, 'Give the instance a name', 'name');
  if (!url) return badRequest(res, 'Enter the server address', 'url');
  if (!apiKey) return badRequest(res, 'Enter the API key', 'apiKey');
  const inst = addInstance({ kind, name, url, apiKey });
  audit(req, `[settings] ${SERVICE_NAMES[kind]} instance "${name}" added`);
  res.json({ instance: describeInstances().find((i) => i.id === inst.id) });
});

settingsRouter.put('/instances/:id', (req, res) => {
  const id = String(req.params.id);
  const cur = getStoredInstance(id);
  if (!cur) return res.status(404).json({ error: 'not_found', message: 'Unknown instance' });
  const parsed = instanceBody.omit({ kind: true }).safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message ?? 'Invalid', parsed.error.issues[0]?.path.join('.'));
  const b = parsed.data;
  // Never send a saved key to a different server unless it was re-entered.
  if (b.url && !b.apiKey && origin(b.url) !== origin(cur.url)) {
    return badRequest(res, 'Re-enter the API key when changing the server address.', 'apiKey');
  }
  updateInstance(id, { name: b.name, url: b.url, apiKey: b.apiKey || undefined, enabled: b.enabled });
  audit(req, `[settings] instance ${id} updated`);
  res.json({ instance: describeInstances().find((i) => i.id === id) });
});

settingsRouter.delete('/instances/:id', (req, res) => {
  const id = String(req.params.id);
  if (!removeInstance(id)) return res.status(404).json({ error: 'not_found', message: 'Unknown instance' });
  audit(req, `[settings] instance ${id} removed`);
  res.json({ ok: true });
});

/* --------------------------------- kometa -------------------------------- */

const kometaView = () => {
  const s = kometaSettings();
  return { enabled: s.enabled, path: `/api/hooks/kometa/${s.token}`, collections: collectionSettings() };
};

settingsRouter.get('/kometa', (_req, res) => {
  res.set('Cache-Control', 'no-store').json(kometaView());
});

settingsRouter.put('/kometa', (req, res) => {
  const parsed = z
    .object({
      enabled: z.boolean().optional(),
      regenerate: z.boolean().optional(),
      configDir: z.string().trim().max(500).optional(),
      runTimes: z.array(z.string().max(5)).max(12).optional(),
      tmdbKey: z.string().trim().max(200).optional(),
    })
    .strict()
    .safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, 'Invalid request');
  const { configDir, runTimes, tmdbKey, ...hooks } = parsed.data;
  if (configDir !== undefined && configDir && !path.isAbsolute(configDir)) return badRequest(res, 'Use the full path, like /kometa', 'configDir');
  updateKometa(hooks);
  if (configDir !== undefined || runTimes || tmdbKey !== undefined) {
    updateCollectionSettings({ configDir, runTimes, tmdbKey });
    audit(req, '[settings] Kometa collection settings changed');
  }
  if (parsed.data.enabled !== undefined) audit(req, `[settings] Kometa webhooks ${parsed.data.enabled ? 'switched on' : 'switched off'}`);
  if (parsed.data.regenerate) audit(req, '[settings] Kometa webhook address changed');
  res.json(kometaView());
});

/* --------------------------- extra media servers --------------------------- */

const mediaServerBody = z
  .object({
    type: z.enum(['jellyfin', 'emby', 'plex']).optional(),
    name: z.string().trim().min(1, 'Give the server a name').max(40).optional(),
    url: urlField.optional(),
    publicUrl: urlField.optional(),
    apiKey: z.string().trim().max(1024).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

const KEY_HELP: Record<MediaServerType, string> = {
  jellyfin: 'an API key (Dashboard → API Keys in Jellyfin)',
  emby: 'an API key (Settings → Advanced → API Keys in Emby)',
  plex: 'a Plex token (see the X-Plex-Token help article from Plex)',
  silo: 'an admin API key (Settings → API Keys in Silo)',
};

/** Tests a media server's details with the probe for its type. */
async function testMediaServer(type: MediaServerType, target: { url: string; apiKey: string }) {
  if (type === 'jellyfin') return runTest('jellyfin', target);
  const started = performance.now();
  try {
    const r = type === 'plex' ? await plex.probe(target) : type === 'silo' ? await silo.probe(target) : await jellyfin.embyProbe(target);
    return { ok: true as const, version: r.version, latencyMs: Math.round(performance.now() - started), issues: r.issues };
  } catch (err) {
    if (!(err instanceof UpstreamError)) console.error(`[settings] test ${type}`, err);
    return { ok: false as const, message: err instanceof UpstreamError ? err.message : 'Unexpected error while testing' };
  }
}

/** The Plex or Emby server in use (empty with Jellyfin), and any an earlier version saved that are no longer watched. */
const describeWithMain = () => describeServers().filter((s) => isMainServer(s.id)).map((s) => ({ ...s, main: true }));

settingsRouter.get('/media-servers', (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ servers: describeWithMain(), ignored: ignoredServers() });
});

/** Tests candidate details; reuses the saved key when `id` is given and no key is. */
settingsRouter.post('/media-servers/test', async (req, res) => {
  const parsed = mediaServerBody.extend({ id: z.string().max(64).optional() }).safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message ?? 'Invalid', parsed.error.issues[0]?.path.join('.'));
  const b = parsed.data;
  const saved = b.id ? getStoredServer(b.id) : undefined;
  const type = saved?.type ?? b.type ?? 'jellyfin';
  const url = b.url || saved?.url;
  const apiKey = b.apiKey || saved?.apiKey;
  if (!url || !apiKey) return res.json({ ok: false, message: `Enter the server address and ${KEY_HELP[type]}.` });
  if (saved && !b.apiKey && origin(url) !== origin(saved.url)) {
    return res.json({ ok: false, message: `Re-enter the ${type === 'plex' ? 'token' : 'API key'} when changing the server address.` });
  }
  res.json(await testMediaServer(type, { url, apiKey }));
});

settingsRouter.put('/media-servers/:id', (req, res) => {
  const id = String(req.params.id);
  const cur = getStoredServer(id);
  if (!cur) return res.status(404).json({ error: 'not_found', message: 'Unknown media server' });
  const parsed = mediaServerBody.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message ?? 'Invalid', parsed.error.issues[0]?.path.join('.'));
  const b = parsed.data;
  if (b.type && b.type !== cur.type) return badRequest(res, 'A server’s type can’t be changed. Remove it and add it again.', 'type');
  if (!isMainServer(id)) return res.status(404).json({ error: 'not_found', message: 'StreamForge only uses the media server chosen at setup.' });
  if (b.enabled === false) return badRequest(res, 'This is your media server, so it can’t be switched off.', 'enabled');
  // Never send a saved key to a different server unless it was re-entered.
  if (b.url && !b.apiKey && origin(b.url) !== origin(cur.url)) {
    return badRequest(res, `Re-enter the ${cur.type === 'plex' ? 'token' : 'API key'} when changing the server address.`, 'apiKey');
  }
  updateServer(id, { name: b.name, url: b.url, publicUrl: b.publicUrl, apiKey: b.apiKey || undefined, enabled: b.enabled });
  audit(req, `[settings] ${MEDIA_SERVER_NAMES[cur.type]} server "${b.name ?? cur.name}" updated`);
  res.json({ server: describeWithMain().find((s) => s.id === id) });
});

/* ------------------------- first-run setup: your apps ------------------------ */

/*
 * Step 2 of setup, after the media server: connecting Sonarr, Radarr and the
 * rest. Shown to the first admin until it's finished or skipped; installs
 * that already have an app connected count as done.
 */
const SETUP_PREF = 'setup';
const appsDone = () => readPref<{ appsDone?: boolean }>(SETUP_PREF, {}).appsDone === true || APPS.some((a) => isConfigured(a.id));

settingsRouter.get('/setup', (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ appsDone: appsDone() });
});

settingsRouter.put('/setup', (req, res) => {
  const parsed = z.object({ appsDone: z.boolean() }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, 'Expected { appsDone: boolean }');
  writePref(SETUP_PREF, { appsDone: parsed.data.appsDone });
  // Apps left out of setup are switched off, so they're hidden instead of
  // showing as "not configured" everywhere. Settings turns them back on.
  const skipped = parsed.data.appsDone ? SERVICE_IDS.filter((id) => id !== 'jellyfin' && canDisable(id) && !describe(id).configured) : [];
  for (const id of skipped) setEnabled(id, false);
  if (parsed.data.appsDone) audit(req, `[settings] finished setting up apps${skipped.length ? `; switched off ${skipped.map((id) => SERVICE_NAMES[id]).join(', ')}` : ''}`);
  res.json({ appsDone: appsDone(), disabled: skipped });
});

/** Looks for the apps around the media server (a few seconds). */
settingsRouter.post('/apps/discover', async (req, res) => {
  const [found, borrowed] = await Promise.all([discoverApps(), fromConnectedApps().catch(() => [])]);
  audit(req, `[settings] searched for apps (${found.length} found)`);
  res.json({
    found: found.map((f) => ({ ...f, configured: isConfigured(f.service) })),
    // What connected apps could fill in; keys stay here.
    importable: borrowed.map((b) => ({ service: b.service, from: b.from, url: b.url })),
  });
});

/** Connects apps using the details Seerr and Prowlarr already have, testing each first. */
settingsRouter.post('/apps/import', async (req, res) => {
  const parsed = z.object({ services: z.array(z.enum(APPS.map((a) => a.id) as [AppId, ...AppId[]])).max(10).optional() }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, 'Invalid request');
  const only = parsed.data.services ? new Set(parsed.data.services) : undefined;
  const borrowed = (await fromConnectedApps()).filter((b) => !only || only.has(b.service));
  const results = [];
  for (const b of borrowed) {
    const candidate = merge(b.service, { url: b.url, apiKey: b.apiKey });
    const test = await runTest(b.service, candidate);
    if (test.ok) {
      saveSettings(b.service, candidate, req.session!.userName);
      setEnabled(b.service, true);
      audit(req, `[settings] ${SERVICE_NAMES[b.service]} connected using details from ${SERVICE_NAMES[b.from]}`);
    }
    results.push({ service: b.service, from: b.from, url: b.url, ok: test.ok, message: test.ok ? undefined : test.message });
  }
  res.json({ results });
});

/* ---------------------------- public status page ---------------------------- */

settingsRouter.get('/status-page', (_req, res) => res.set('Cache-Control', 'no-store').json({ settings: statusPageSettings(), services: statusPageCandidates() }));
const statusPageBody = z
  .object({
    enabled: z.boolean().optional(),
    title: z.string().trim().max(80).optional(),
    message: z.string().trim().max(500).optional(),
    hidden: z.array(z.string().max(64)).max(100).optional(),
  })
  .strict();
settingsRouter.put('/status-page', (req, res) => {
  const b = statusPageBody.safeParse(req.body ?? {});
  if (!b.success) return badRequest(res, b.error.issues[0]?.message ?? 'Invalid settings');
  const before = statusPageSettings().enabled;
  const s = updateStatusPage(b.data);
  audit(req, `[settings] public status page ${s.enabled !== before ? (s.enabled ? 'switched on' : 'switched off') : 'updated'}`);
  res.json({ settings: s, services: statusPageCandidates() });
});

/* ------------------------------ stream policies ----------------------------- */

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 22:00');
const policyUser = z.object({ id: z.string().max(100).optional(), name: z.string().trim().min(1).max(100) }).strict();
const policyBody = z
  .object({
    enabled: z.boolean().optional(),
    policies: z
      .array(
        z
          .object({
            id: z.string().max(64).optional(),
            name: z.string().trim().min(1).max(80),
            enabled: z.boolean(),
            everyone: z.boolean(),
            users: z.array(policyUser).max(200),
            except: z.array(policyUser).max(200),
            curfew: z.object({ from: hhmm, to: hhmm, days: z.enum(WINDOW_DAYS) }).strict().optional(),
            maxStreams: z.number().int().min(1).max(50).optional(),
            maxRemote: z.number().int().min(0).max(50).optional(),
            action: z.enum(['alert', 'message', 'stop']),
            message: z.string().trim().max(400),
            graceSeconds: z.number().int().min(0).max(3600),
          })
          .strict()
          .refine((p) => p.curfew || p.maxStreams !== undefined || p.maxRemote !== undefined, 'Give the policy a curfew or a limit')
          .refine((p) => p.everyone || p.users.length > 0, 'Choose who the policy covers'),
      )
      .max(30)
      .optional(),
  })
  .strict();
settingsRouter.get('/stream-policies', (_req, res) => res.set('Cache-Control', 'no-store').json(policyStatus()));
settingsRouter.put('/stream-policies', (req, res) => {
  const b = policyBody.safeParse(req.body ?? {});
  if (!b.success) return badRequest(res, b.error.issues[0]?.message ?? 'Invalid settings');
  const r = savePolicySettings(b.data);
  audit(req, `[settings] stream policies ${b.data.enabled === undefined ? 'updated' : b.data.enabled ? 'switched on' : 'switched off'} (${r.policies.length} polic${r.policies.length === 1 ? 'y' : 'ies'})`);
  res.json(r);
});

/* --------------------------- Home Assistant (MQTT) --------------------------- */

const mqttBody = z
  .object({
    enabled: z.boolean().optional(),
    url: z.string().trim().max(500).regex(/^(mqtts?|tcp|ssl):\/\/[^\s/]+(:\d+)?\/?$/, 'Use an address like mqtt://homeassistant.local:1883').or(z.literal('')).optional(),
    username: z.string().trim().max(200).optional(),
    password: z.string().max(500).optional(),
    baseTopic: z.string().trim().min(1).max(100).regex(/^[\w\-/]+$/, 'Topics can use letters, numbers, - and /').optional(),
    discoveryPrefix: z.string().trim().min(1).max(100).regex(/^[\w\-/]+$/, 'Topics can use letters, numbers, - and /').optional(),
    intervalSeconds: z.number().int().min(10).max(3600).optional(),
  })
  .strict();
settingsRouter.get('/mqtt', (_req, res) => res.set('Cache-Control', 'no-store').json({ settings: mqttSettingsView(), status: mqttStatus() }));
settingsRouter.put('/mqtt', (req, res) => {
  const b = mqttBody.safeParse(req.body ?? {});
  if (!b.success) return badRequest(res, b.error.issues[0]?.message ?? 'Invalid settings', String(b.error.issues[0]?.path[0] ?? ''));
  if (b.data.enabled && !(b.data.url ?? mqttSettingsView().url)) return badRequest(res, 'Enter the broker’s address', 'url');
  const s = updateMqttSettings({ ...b.data, password: b.data.password || undefined });
  audit(req, `[settings] Home Assistant (MQTT) ${b.data.enabled === undefined ? 'updated' : b.data.enabled ? 'switched on' : 'switched off'}`);
  res.json({ settings: s, status: mqttStatus() });
});
settingsRouter.post('/mqtt/test', async (req, res) => {
  const b = mqttBody.safeParse(req.body ?? {});
  if (!b.success || !b.data.url) return badRequest(res, b.success ? 'Enter the broker’s address' : (b.error.issues[0]?.message ?? 'Invalid settings'), 'url');
  const cur = mqttSettingsView();
  try {
    // A blank password means "the saved one" when the address and user are unchanged.
    await testMqtt({ url: b.data.url, username: b.data.username ?? cur.username, password: b.data.password || savedMqttPassword() });
    res.json({ ok: true });
  } catch (err) {
    res.json({ ok: false, message: (err as Error).message });
  }
});

/* ----------------------------- Tautulli import ----------------------------- */

const tautulliBody = z.object({ url: z.string().trim().url('Enter Tautulli’s address, such as http://tautulli:8181').max(500), apiKey: z.string().trim().min(8, 'Paste Tautulli’s API key').max(200) }).strict();
settingsRouter.get('/tautulli', (_req, res) => res.set('Cache-Control', 'no-store').json(tautulliStatus()));
settingsRouter.post('/tautulli/test', async (req, res) => {
  const b = tautulliBody.safeParse(req.body ?? {});
  if (!b.success) return badRequest(res, b.error.issues[0]?.message ?? 'Invalid request');
  try {
    res.json({ ok: true, ...(await testTautulli(b.data.url, b.data.apiKey)) });
  } catch (err) {
    res.json({ ok: false, message: (err as Error).message });
  }
});
settingsRouter.post('/tautulli/import', async (req, res) => {
  const b = tautulliBody.safeParse(req.body ?? {});
  if (!b.success) return badRequest(res, b.error.issues[0]?.message ?? 'Invalid request');
  try {
    await testTautulli(b.data.url, b.data.apiKey);
    const s = startTautulliImport(b.data.url, b.data.apiKey);
    audit(req, `[settings] watch history import from Tautulli started`);
    res.json(s);
  } catch (err) {
    res.status(err instanceof UpstreamError && err.status === 409 ? 409 : 400).json({ error: 'bad_request', message: (err as Error).message });
  }
});

/* ----------------------------- personal tokens ----------------------------- */

settingsRouter.get('/tokens', (_req, res) => res.set('Cache-Control', 'no-store').json({ tokens: allTokens() }));
settingsRouter.delete('/tokens/:id', (req, res) => {
  const t = removeToken(String(req.params.id));
  if (!t) return res.status(404).json({ error: 'not_found', message: 'Unknown token' });
  audit(req, `[settings] ${t.kind === 'api' ? 'API token' : 'calendar address'} “${t.name}” of ${t.userName} revoked`);
  res.json({ tokens: allTokens() });
});

/* ---------------------------- download clients ---------------------------- */

const clientBody = z
  .object({
    type: z.enum(CLIENT_TYPES).optional(),
    name: z.string().trim().min(1, 'Give the client a name').max(40).optional(),
    url: urlField.optional(),
    username: z.string().trim().max(256).optional(),
    /** Omitted or empty = keep the saved one. */
    password: z.string().max(1024).optional(),
    apiKey: z.string().trim().max(1024).optional(),
    skipTlsVerify: z.boolean().optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

settingsRouter.get('/clients', (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ clients: describeClients(), types: CLIENT_TYPES.map((t) => ({ id: t, name: CLIENT_NAMES[t], fields: CLIENT_FIELDS[t] })) });
});

/** Tests candidate details; reuses saved secrets when `id` is given and they aren't. */
settingsRouter.post('/clients/test', async (req, res) => {
  const parsed = clientBody.extend({ id: z.string().max(64).optional() }).safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message ?? 'Invalid', parsed.error.issues[0]?.path.join('.'));
  const b = parsed.data;
  const saved = b.id ? getClient(b.id) : undefined;
  const type = b.type ?? saved?.type;
  const url = b.url ?? saved?.url;
  if (!type || !url) return res.json({ ok: false, message: 'Enter the server address.' });
  if (saved && !(b.password || b.apiKey) && origin(url) !== origin(saved.url) && (saved.password || saved.apiKey)) {
    return res.json({ ok: false, message: 'Re-enter the password or API key when changing the server address.' });
  }
  const started = performance.now();
  try {
    const version = await adapterFor({
      id: `test-${Date.now()}`,
      type,
      name: 'test',
      url,
      username: b.username ?? saved?.username,
      password: b.password || saved?.password,
      apiKey: b.apiKey || saved?.apiKey,
      skipTlsVerify: b.skipTlsVerify ?? saved?.skipTlsVerify,
      enabled: true,
      createdAt: '',
    }).version();
    res.json({ ok: true, version, latencyMs: Math.round(performance.now() - started), issues: [] });
  } catch (err) {
    res.json({ ok: false, message: (err as Error).message });
  }
});

settingsRouter.post('/clients', (req, res) => {
  const parsed = clientBody.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message ?? 'Invalid', parsed.error.issues[0]?.path.join('.'));
  const { type, name, url, username, password, apiKey, skipTlsVerify } = parsed.data;
  if (!type) return badRequest(res, 'Pick a client type', 'type');
  if (!name) return badRequest(res, 'Give the client a name', 'name');
  if (!url) return badRequest(res, 'Enter the server address', 'url');
  if (type === 'sabnzbd' && !apiKey) return badRequest(res, 'Enter the API key', 'apiKey');
  const c = addClient({ type, name, url, username: username || undefined, password: password || undefined, apiKey: apiKey || undefined, skipTlsVerify: skipTlsVerify || undefined });
  audit(req, `[settings] download client "${name}" (${CLIENT_NAMES[type]}) added${skipTlsVerify ? ' (certificate checks off)' : ''}`);
  res.json({ client: describeClients().find((x) => x.id === c.id) });
});

settingsRouter.put('/clients/:id', (req, res) => {
  const id = String(req.params.id);
  const cur = getClient(id);
  if (!cur) return res.status(404).json({ error: 'not_found', message: 'Unknown download client' });
  const parsed = clientBody.omit({ type: true }).safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message ?? 'Invalid', parsed.error.issues[0]?.path.join('.'));
  const b = parsed.data;
  // Never send saved credentials to a different server unless they were re-entered.
  if (b.url && origin(b.url) !== origin(cur.url) && !(b.password || b.apiKey) && (cur.password || cur.apiKey)) {
    return badRequest(res, 'Re-enter the password or API key when changing the server address.', cur.apiKey ? 'apiKey' : 'password');
  }
  // Skipping certificate checks was agreed for one server: moving to another switches it off unless it's asked for again.
  const skipTlsVerify = b.skipTlsVerify ?? (b.url && origin(b.url) !== origin(cur.url) ? false : undefined);
  updateClient(id, { name: b.name, url: b.url, username: b.username, password: b.password || undefined, apiKey: b.apiKey || undefined, skipTlsVerify, enabled: b.enabled });
  const tlsNote = skipTlsVerify !== undefined && skipTlsVerify !== !!cur.skipTlsVerify ? (skipTlsVerify ? ' (certificate checks off)' : ' (certificate checks on)') : '';
  audit(req, `[settings] download client "${b.name ?? cur.name}" updated${tlsNote}`);
  res.json({ client: describeClients().find((x) => x.id === id) });
});

settingsRouter.delete('/clients/:id', (req, res) => {
  const cur = getClient(String(req.params.id));
  if (!cur || !removeClient(cur.id)) return res.status(404).json({ error: 'not_found', message: 'Unknown download client' });
  audit(req, `[settings] download client "${cur.name}" removed`);
  res.json({ ok: true });
});

/* ----------------------------- notifications ---------------------------- */

const channelBody = z
  .object({
    type: z.enum(CHANNEL_TYPES),
    name: z.string().trim().max(60).default(''),
    enabled: z.boolean().default(true),
    events: z.array(z.enum(EVENT_TYPES)).max(EVENT_TYPES.length),
    config: z.record(z.string().max(64), z.string().max(2048)).default({}),
  })
  .strict();

function channelError(res: Response, err: unknown) {
  if (err instanceof ChannelError) return badRequest(res, err.message, err.field ? `config.${err.field}` : undefined);
  throw err;
}

settingsRouter.get('/notifications', (_req, res) => {
  res.set('Cache-Control', 'no-store').json(notificationsStatus());
});

settingsRouter.put('/notifications/public-url', (req, res) => {
  const parsed = z.object({ url: urlField }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message ?? 'Invalid', 'publicUrl');
  setPublicUrl(parsed.data.url);
  audit(req, `[settings] public address set to ${parsed.data.url || '(none)'}`);
  res.json(notificationsStatus());
});

settingsRouter.post('/notifications/channels', (req, res) => {
  const parsed = channelBody.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message ?? 'Invalid', parsed.error.issues[0]?.path.join('.'));
  try {
    const ch = saveChannel(parsed.data);
    audit(req, `[notify] channel "${ch.name}" (${ch.type}) added`);
    res.json({ channel: describeChannel(ch) });
  } catch (err) {
    channelError(res, err);
  }
});

settingsRouter.put('/notifications/channels/:id', (req, res) => {
  const parsed = channelBody.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message ?? 'Invalid', parsed.error.issues[0]?.path.join('.'));
  try {
    const ch = saveChannel({ ...parsed.data, id: String(req.params.id) });
    audit(req, `[notify] channel "${ch.name}" (${ch.type}) updated`);
    res.json({ channel: describeChannel(ch) });
  } catch (err) {
    channelError(res, err);
  }
});

settingsRouter.delete('/notifications/channels/:id', (req, res) => {
  if (!removeChannel(String(req.params.id))) return res.status(404).json({ error: 'not_found', message: 'Unknown channel' });
  audit(req, `[notify] channel ${String(req.params.id)} removed`);
  res.json({ ok: true });
});

settingsRouter.post('/notifications/channels/:id/test', async (req, res) => {
  try {
    await testChannel(String(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof ChannelError) return badRequest(res, err.message);
    res.json({ ok: false, message: (err as Error).message });
  }
});

const pushBody = z
  .object({
    endpoint: z.string().url().max(2048),
    keys: z.object({ p256dh: z.string().max(256), auth: z.string().max(256) }),
    device: z.string().max(120).optional(),
  })
  .strip();

settingsRouter.post('/notifications/push/subscribe', (req, res) => {
  const parsed = pushBody.safeParse(req.body ?? {});
  if (!parsed.success || !/^https:\/\//.test(parsed.data.endpoint)) return badRequest(res, 'Invalid push subscription');
  addPushSubscription(parsed.data, req.session!.userName, parsed.data.device);
  res.json(notificationsStatus());
});

settingsRouter.post('/notifications/push/unsubscribe', (req, res) => {
  const endpoint = (req.body as { endpoint?: unknown } | undefined)?.endpoint;
  if (typeof endpoint === 'string') removePushSubscription(endpoint);
  res.json(notificationsStatus());
});

settingsRouter.post('/notifications/push/status', (req, res) => {
  const endpoint = (req.body as { endpoint?: unknown } | undefined)?.endpoint;
  res.json({ subscribed: typeof endpoint === 'string' && hasPushSubscription(endpoint) });
});

/* ------------------------------ member access ----------------------------- */

settingsRouter.get('/members', (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ ...memberAccess(), areas: memberAccess().areas, available: AREAS });
});

settingsRouter.put('/members', (req, res) => {
  const parsed = z.object({ signIn: z.boolean().optional(), areas: z.array(z.enum(AREAS)).max(AREAS.length).optional() }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message ?? 'Invalid');
  const next = setMemberAccess(parsed.data);
  audit(req, `[settings] member access changed: ${JSON.stringify(next)}`);
  res.json({ ...next, available: AREAS });
});

/* -------------------------------- moonfin -------------------------------- */

settingsRouter.get('/moonfin', async (req, res) => {
  const status = await moonfinStatus(ctxOf(req.session!));
  res.set('Cache-Control', 'no-store').json({ ...moonfinSettings(), webUrl: moonfinWebUrl(), status });
});

settingsRouter.put('/moonfin', (req, res) => {
  const parsed = z.object({ enabled: z.boolean().optional(), openIn: z.enum(['web', 'app']).optional() }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message ?? 'Invalid');
  const next = saveMoonfin(parsed.data);
  audit(req, `[settings] Moonfin ${next.enabled ? `on, opens in the ${next.openIn === 'app' ? 'app' : 'web app'}` : 'off'}`);
  res.json({ ...next, webUrl: moonfinWebUrl() });
});

/* ---------------------------- backup & restore ---------------------------- */

const passphrase = z.string().min(8, 'Use a passphrase of at least 8 characters').max(1024);

settingsRouter.post('/backup', async (req, res) => {
  const parsed = z.object({ passphrase, history: z.boolean().default(false) }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message ?? 'Invalid', 'passphrase');
  const file = await createBackup(parsed.data.passphrase, parsed.data.history);
  audit(req, `[settings] backup downloaded${parsed.data.history ? ' (with history)' : ''}`);
  const name = `streamforge-backup-${new Date().toISOString().slice(0, 10)}.json`;
  res.set({ 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${name}"` }).json(file);
});

settingsRouter.post('/backup/restore', async (req, res) => {
  const parsed = z.object({ passphrase, file: z.record(z.string(), z.unknown()) }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message ?? 'Invalid', parsed.error.issues[0]?.path[0] === 'passphrase' ? 'passphrase' : 'file');
  try {
    const r = await restoreBackup(parsed.data.file, parsed.data.passphrase);
    audit(req, `[settings] backup from ${r.createdAt ?? 'an unknown date'} restored (${Object.entries(r.counts).map(([t, n]) => `${t}: ${n}`).join(', ')})`);
    const restarting = canSelfRestart();
    res.json({ ok: true, ...r, restarting });
    if (restarting) restartSoon();
  } catch (err) {
    if (err instanceof BackupError) return badRequest(res, err.message, 'file');
    throw err;
  }
});

/* ------------------------- single sign-on & 2FA ------------------------- */

settingsRouter.get('/sso', (req, res) => {
  const base = (readPref<string | null>('publicUrl', null) || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  res.set('Cache-Control', 'no-store').json({ ...describeOidc(), redirectUri: `${base}/api/auth/oidc/callback`, hasApiKey: hasServerKey(), mfaUsers: mfaUsers() });
});

const ssoBody = z
  .object({
    enabled: z.boolean().optional(),
    issuer: urlField.optional(),
    clientId: z.string().trim().max(512).optional(),
    clientSecret: z.string().trim().max(2048).optional(),
    label: z.string().trim().min(1).max(40).optional(),
    claim: z.string().trim().regex(/^[\w.:-]{1,64}$/, 'Use a claim name like preferred_username').optional(),
    hidePassword: z.boolean().optional(),
  })
  .strict();

settingsRouter.put('/sso', (req, res) => {
  const parsed = ssoBody.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message ?? 'Invalid', parsed.error.issues[0]?.path.join('.'));
  const b = parsed.data;
  if (b.enabled && !hasServerKey()) return badRequest(res, 'Single sign-on needs a Jellyfin API key. Add one on the Jellyfin card first.');
  // Blank keeps the saved secret.
  updateOidc({ ...b, clientSecret: b.clientSecret || undefined });
  audit(req, `[settings] single sign-on ${b.enabled === undefined ? 'updated' : b.enabled ? 'turned on' : 'turned off'}`);
  res.json(describeOidc());
});

settingsRouter.post('/sso/test', async (req, res) => {
  const issuer = urlField.safeParse((req.body as { issuer?: unknown } | undefined)?.issuer ?? '');
  if (!issuer.success || !issuer.data) return res.json({ ok: false, message: 'Enter the issuer URL.' });
  try {
    const d = await discover(issuer.data);
    res.json({ ok: true, issuer: d.issuer, matches: d.issuer.replace(/\/+$/, '') === issuer.data.replace(/\/+$/, '') });
  } catch (err) {
    res.json({ ok: false, message: (err as Error).message });
  }
});

settingsRouter.delete('/mfa/:userId', (req, res) => {
  const id = String(req.params.userId);
  const who = mfaUsers().find((u) => u.userId === id);
  if (!who || !disableMfa(id)) return res.status(404).json({ error: 'not_found', message: 'That user doesn’t use two-factor sign-in.' });
  audit(req, `[auth] two-factor sign-in reset for ${who.userName}`);
  res.json({ ok: true });
});
