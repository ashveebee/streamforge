import { db } from '../../lib/db.js';
import { createClient, requestRaw, buildUrl, UpstreamError, type ServiceClient } from '../../lib/http.js';
import { isConfigured, isEnabled, serviceSettings } from '../../settings.js';
import { arrInstances, arrInstance, type ArrKind } from '../instances.js';
import { adapterFor, CLIENT_NAMES, enabledClients, getClient } from '../clients/index.js';
import { authHeader, base as jellyfinBase, serverToken, type JfCtx } from '../jellyfin.js';
import { mainEmby, mainPlex, mainType } from '../mainServer.js';
import { VERSION } from '../../version.js';
import { arrTarget, copyProfileChanges, prowlarrTarget } from './arr.js';
import { bazarrTarget } from './bazarr.js';
import { clientTarget } from './clients.js';
import { ConfigError, plan, type Target } from './core.js';
import { jellyfinTarget, plexTarget } from './media.js';
import { configService, type Snapshot, type SnapshotStore } from './service.js';

/*
 * Which apps can be configured, built from what's set up in Settings.
 *
 * Target ids: a Sonarr/Radarr instance id (`sonarr`, `radarr-4k`, …),
 * `prowlarr`, `bazarr`, `client.<id>` for a download client and `media`
 * for the media server.
 */

export interface TargetRef {
  id: string;
  app: string;
  name: string;
  group: 'arr' | 'indexers' | 'subtitles' | 'downloads' | 'media';
  sections: { id: string; label: string; singleton: boolean; canCreate: boolean; canRemove: boolean }[];
  tools: string[];
}

function arr(kind: ArrKind) {
  return arrInstances(kind).map((i) => arrTarget(i.client, kind, i.id, i.name));
}

function prowlarr(): Target | undefined {
  if (!isConfigured('prowlarr') || !isEnabled('prowlarr')) return undefined;
  const s = serviceSettings('prowlarr')!;
  return prowlarrTarget(createClient('prowlarr', s.url!, { 'X-Api-Key': s.apiKey! }), 'prowlarr', 'Prowlarr');
}

function bazarr(): Target | undefined {
  if (!isConfigured('bazarr') || !isEnabled('bazarr')) return undefined;
  const s = serviceSettings('bazarr')!;
  const c = createClient('bazarr', s.url!, { 'X-API-KEY': s.apiKey! });
  return bazarrTarget({
    get: (p) => c.get(p),
    async postForm(path, form) {
      const body = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) for (const x of Array.isArray(v) ? v : [v]) body.append(k, x);
      const res = await requestRaw(buildUrl(s.url!, path), {
        method: 'POST',
        service: 'bazarr',
        headers: { 'X-API-KEY': s.apiKey!, 'Content-Type': 'application/x-www-form-urlencoded' },
        rawBody: body.toString(),
      });
      if (!res.ok) throw new UpstreamError(`HTTP ${res.status}`, res.status, 'bazarr');
    },
  });
}

function clients(): Target[] {
  return enabledClients().flatMap((c) => {
    const api = adapterFor(c).settings;
    const t = api && clientTarget(api, `client.${c.id}`, c.type, c.name || CLIENT_NAMES[c.type]);
    return t ? [t] : [];
  });
}

function media(ctx: JfCtx | undefined): Target | undefined {
  if (!isEnabled('jellyfin')) return undefined;
  const type = mainType();
  if (type === 'plex') {
    const p = mainPlex()!;
    const c = createClient('plex', p.url.replace(/\/+$/, ''), {
      Accept: 'application/json',
      'X-Plex-Token': p.apiKey,
      'X-Plex-Client-Identifier': 'streamforge-server',
      'X-Plex-Product': 'StreamForge',
      'X-Plex-Version': VERSION,
    });
    return plexTarget(c, 'media', p.name || 'Plex');
  }
  if (type === 'emby') {
    const e = mainEmby()!;
    return jellyfinTarget(createClient('emby', e.url.replace(/\/+$/, ''), { 'X-Emby-Token': e.apiKey }), 'media', 'emby', e.name || 'Emby');
  }
  if (type !== 'jellyfin' || !isConfigured('jellyfin') || !ctx) return undefined;
  const c: ServiceClient = createClient('jellyfin', jellyfinBase(), authHeader(serverToken(ctx), ctx.deviceId));
  return jellyfinTarget(c, 'media', 'jellyfin', 'Jellyfin');
}

const GROUP: Record<string, TargetRef['group']> = { sonarr: 'arr', radarr: 'arr', prowlarr: 'indexers', bazarr: 'subtitles', jellyfin: 'media', emby: 'media', plex: 'media' };

function all(ctx: JfCtx | undefined): Target[] {
  return [...arr('sonarr'), ...arr('radarr'), prowlarr(), bazarr(), ...clients(), media(ctx)].filter((t): t is Target => !!t);
}

export function configTargets(ctx: JfCtx | undefined): TargetRef[] {
  return all(ctx).map((t) => ({
    id: t.id,
    app: t.app,
    name: t.name,
    group: GROUP[t.app] ?? 'downloads',
    sections: t.sections.map((s) => ({ id: s.id, label: s.label, singleton: !!s.singleton, canCreate: !!s.create, canRemove: !!s.remove })),
    tools: Object.keys(t.tools ?? {}),
  }));
}

export function configTarget(id: string, ctx: JfCtx | undefined): Target {
  if (id === 'sonarr' || id === 'radarr' || id.startsWith('sonarr-') || id.startsWith('radarr-')) {
    const kind: ArrKind = id.startsWith('sonarr') ? 'sonarr' : 'radarr';
    const inst = arrInstance(kind, id);
    if (inst) return arrTarget(inst.client, kind, inst.id, inst.name);
  } else if (id === 'prowlarr') {
    const t = prowlarr();
    if (t) return t;
  } else if (id === 'bazarr') {
    const t = bazarr();
    if (t) return t;
  } else if (id.startsWith('client.')) {
    const c = getClient(id.slice(7));
    const api = c?.enabled ? adapterFor(c).settings : undefined;
    const t = c && api && clientTarget(api, id, c.type, c.name || CLIENT_NAMES[c.type]);
    if (t) return t;
  } else if (id === 'media') {
    const t = media(ctx);
    if (t) return t;
  }
  throw new ConfigError('That app isn’t connected (or can’t be configured from StreamForge)', 404, 'not_configured');
}

/* --------------------------------- history -------------------------------- */

interface Row {
  id: number;
  at: number;
  target: string;
  target_name: string;
  app: string;
  user_name: string | null;
  summary: string;
  data: string;
  failed: string | null;
  undo_of: number | null;
  undone_by: number | null;
}

const toSnapshot = (r: Row): Snapshot => ({
  id: r.id,
  at: new Date(r.at).toISOString(),
  target: r.target,
  targetName: r.target_name,
  app: r.app,
  userName: r.user_name ?? undefined,
  summary: r.summary,
  items: JSON.parse(r.data),
  failed: r.failed ? JSON.parse(r.failed) : undefined,
  undoOf: r.undo_of ?? undefined,
  undoneBy: r.undone_by ?? undefined,
});

/** Snapshots are kept for a year. */
const RETENTION_MS = 365 * 86_400_000;

const sqliteStore: SnapshotStore = {
  add(s) {
    const r = db
      .prepare('INSERT INTO config_snapshots (at, target, target_name, app, user_name, summary, data, failed, undo_of) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(Date.parse(s.at), s.target, s.targetName, s.app, s.userName ?? null, s.summary.slice(0, 2000), JSON.stringify(s.items), s.failed ? JSON.stringify(s.failed) : null, s.undoOf ?? null);
    return Number(r.lastInsertRowid);
  },
  get(id) {
    const r = db.prepare('SELECT * FROM config_snapshots WHERE id = ?').get(id) as Row | undefined;
    return r && toSnapshot(r);
  },
  list({ target, before, limit }) {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (target) {
      where.push('target = ?');
      args.push(target);
    }
    if (before) {
      where.push('id < ?');
      args.push(before);
    }
    const rows = db.prepare(`SELECT * FROM config_snapshots ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`).all(...args, limit) as unknown as Row[];
    return rows.map(toSnapshot);
  },
  markUndone(id, by) {
    db.prepare('UPDATE config_snapshots SET undone_by = ? WHERE id = ?').run(by, id);
  },
};

setInterval(() => db.prepare('DELETE FROM config_snapshots WHERE at < ?').run(Date.now() - RETENTION_MS), 12 * 3600_000).unref();

export const configure = configService<JfCtx | undefined>(sqliteStore, configTarget);

/** A plan that copies a quality profile from one Sonarr/Radarr instance to another of the same kind. */
export async function copyProfilePlan(fromId: string, toId: string, profileId: number, opts: { updateFormats?: boolean; rename?: string }, owner: string) {
  if (fromId === toId && !opts.rename) throw new ConfigError('Pick another instance, or give the copy a new name');
  const kind: ArrKind = fromId.startsWith('sonarr') ? 'sonarr' : 'radarr';
  const from = arrInstance(kind, fromId);
  const to = arrInstance(kind, toId);
  if (!from || !to || to.kind !== kind) throw new ConfigError('Profiles copy between instances of the same app', 400);
  const changes = await copyProfileChanges(from.client, to.client, profileId, opts);
  const p = await plan(arrTarget(to.client, kind, to.id, to.name), changes);
  return configure.keep(p, owner);
}
