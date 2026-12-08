import { db, readPref, writePref } from '../lib/db.js';
import { buildUrl, requestJson, UpstreamError } from '../lib/http.js';
import { mainPlex } from './mainServer.js';

/*
 * One-off import of Tautulli's watch history into StreamForge's own play
 * record, so Stats and Watch history go back as far as Tautulli does (with
 * device, player, how it played and how long was watched).
 *
 * Each Tautulli play becomes one row with the id `tautulli:<row id>`, so
 * importing again only adds what's new. For each person, only plays from
 * before StreamForge started recording them are imported, so nothing is
 * counted twice. The API key is used for the import and not stored.
 */

export interface TautulliRow {
  id: number;
  date?: number;
  started: number;
  stopped: number;
  duration?: number;
  play_duration?: number;
  paused_counter?: number;
  user_id: number | string;
  user?: string;
  friendly_name?: string;
  rating_key?: number | string;
  full_title?: string;
  title?: string;
  grandparent_title?: string;
  parent_media_index?: number | string;
  media_index?: number | string;
  media_type?: string;
  player?: string;
  product?: string;
  platform?: string;
  transcode_decision?: string;
}

interface TautulliReply<T> {
  response: { result: 'success' | 'error'; message?: string | null; data: T };
}

const METHOD: Record<string, string> = { 'direct play': 'DirectPlay', copy: 'DirectStream', 'direct stream': 'DirectStream', transcode: 'Transcode' };
const TYPE: Record<string, string> = { movie: 'Movie', episode: 'Episode', track: 'Audio' };
const pad = (v: unknown) => String(v ?? '').padStart(2, '0');

/** A Tautulli play as a row of StreamForge's plays table, or undefined if it isn't worth keeping. */
export function playFromTautulli(r: TautulliRow, opts: { plexMain: boolean }) {
  if (!r.started || !r.user_id) return undefined;
  const stopped = r.stopped && r.stopped >= r.started ? r.stopped : r.started;
  // play_duration (Tautulli 2.12+) already leaves out pauses; older versions report duration and paused_counter.
  const watched = Math.max(0, r.play_duration ?? (r.duration ?? stopped - r.started) - (r.paused_counter ?? 0));
  const episode = r.media_type === 'episode';
  const code = episode && r.parent_media_index !== undefined && r.media_index !== undefined && r.parent_media_index !== '' ? `S${pad(r.parent_media_index)}E${pad(r.media_index)} ` : '';
  return {
    id: `tautulli:${r.id}`,
    user_id: String(r.user_id),
    user_name: r.friendly_name || r.user || String(r.user_id),
    // Plex rating keys only mean something when Plex is the media server StreamForge watches.
    item_id: opts.plexMain && r.rating_key != null ? String(r.rating_key) : null,
    title: episode && r.grandparent_title ? `${r.grandparent_title} · ${code}${r.title ?? ''}`.trim() : (r.full_title ?? r.title ?? 'Unknown'),
    series: episode ? (r.grandparent_title ?? null) : null,
    type: TYPE[r.media_type ?? ''] ?? null,
    client: r.product ?? r.platform ?? null,
    device: r.player ?? null,
    method: METHOD[(r.transcode_decision ?? '').toLowerCase()] ?? 'DirectPlay',
    started_at: r.started * 1000,
    last_seen: stopped * 1000,
    watched_ms: watched * 1000,
    server: opts.plexMain ? null : 'tautulli',
    server_name: opts.plexMain ? null : 'Plex',
  };
}

export type Play = NonNullable<ReturnType<typeof playFromTautulli>>;

/** Keeps the plays from before StreamForge started recording each person (matched by id or name). */
export function beforeRecording(plays: Play[], firstRecorded: { byId: Map<string, number>; byName: Map<string, number> }) {
  return plays.filter((p) => {
    const cut = firstRecorded.byId.get(p.user_id) ?? firstRecorded.byName.get(p.user_name.toLowerCase());
    return cut === undefined || p.started_at < cut;
  });
}

function firstRecorded() {
  const rows = db.prepare("SELECT user_id, lower(user_name) AS name, MIN(started_at) AS t FROM plays WHERE id NOT LIKE 'tautulli:%' GROUP BY user_id, lower(user_name)").all() as { user_id: string | null; name: string | null; t: number }[];
  const byId = new Map<string, number>();
  const byName = new Map<string, number>();
  for (const r of rows) {
    if (r.user_id) byId.set(r.user_id, Math.min(byId.get(r.user_id) ?? Infinity, r.t));
    if (r.name) byName.set(r.name, Math.min(byName.get(r.name) ?? Infinity, r.t));
  }
  return { byId, byName };
}

/* --------------------------------- import -------------------------------- */

export interface ImportStatus {
  running: boolean;
  startedAt?: string;
  finishedAt?: string;
  /** Tautulli plays read so far, and how many there are. */
  read: number;
  total?: number;
  imported: number;
  skipped: number;
  error?: string;
}

// A saved status is from a finished (or interrupted) import: nothing runs after a restart.
let status: ImportStatus = { read: 0, imported: 0, skipped: 0, ...readPref<Partial<ImportStatus>>('tautulliImport', {}), running: false };
export const tautulliStatus = () => status;

const PAGE = 1000;

function client(url: string, apiKey: string) {
  const base = url.replace(/\/+$/, '');
  return async <T>(cmd: string, params: Record<string, string | number> = {}) => {
    const r = await requestJson<TautulliReply<T>>(buildUrl(base, '/api/v2', { apikey: apiKey, cmd, ...params }), { service: 'tautulli', timeoutMs: 60_000 });
    if (r?.response?.result !== 'success') throw new UpstreamError(r?.response?.message || 'Tautulli refused the request — check the API key', undefined, 'tautulli');
    return r.response.data;
  };
}

/** Checks the address and key; returns Tautulli's version. */
export async function testTautulli(url: string, apiKey: string) {
  const info = await client(url, apiKey)<{ tautulli_version?: string }>('get_tautulli_info');
  return { version: info?.tautulli_version };
}

const insert = () =>
  db.prepare(
    `INSERT OR IGNORE INTO plays (id, user_id, user_name, item_id, title, series, type, client, device, method, started_at, last_seen, watched_ms, server, server_name)
     VALUES (@id, @user_id, @user_name, @item_id, @title, @series, @type, @client, @device, @method, @started_at, @last_seen, @watched_ms, @server, @server_name)`,
  );

/** Starts an import in the background. Only one runs at a time. */
export function startTautulliImport(url: string, apiKey: string) {
  if (status.running) throw new UpstreamError('An import is already running', 409, 'tautulli');
  status = { running: true, startedAt: new Date().toISOString(), read: 0, imported: 0, skipped: 0 };
  void run(url, apiKey);
  return status;
}

async function run(url: string, apiKey: string) {
  const call = client(url, apiKey);
  const plexMain = !!mainPlex();
  const cut = firstRecorded();
  const stmt = insert();
  try {
    for (let start = 0; ; start += PAGE) {
      const page = await call<{ recordsFiltered?: number; recordsTotal?: number; data: TautulliRow[] }>('get_history', { start, length: PAGE, order_column: 'date', order_dir: 'asc', grouping: 0 });
      status.total = page.recordsFiltered ?? page.recordsTotal;
      const rows = page.data ?? [];
      status.read += rows.length;
      const plays = rows.map((r) => playFromTautulli(r, { plexMain })).filter((p): p is Play => !!p);
      const keep = beforeRecording(plays, cut);
      db.exec('BEGIN');
      try {
        let added = 0;
        for (const p of keep) added += Number(stmt.run(p).changes);
        db.exec('COMMIT');
        status.imported += added;
        status.skipped += rows.length - added;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      if (rows.length < PAGE) break;
    }
  } catch (err) {
    status.error = (err as Error).message;
  } finally {
    status.running = false;
    status.finishedAt = new Date().toISOString();
    writePref('tautulliImport', status);
  }
}
