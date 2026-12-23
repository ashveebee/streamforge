import { audit } from '../lib/audit.js';
import { cache } from '../lib/cache.js';
import { db, readPref, writePref } from '../lib/db.js';
import { HttpError } from '../lib/handle.js';
import { mainNowPlaying } from './mainServer.js';
import { arrDisks } from './arr.js';
import { arrInstances, type ArrInstance } from './instances.js';
import { emit } from './notify.js';
import { keepItem, keepList, reclaim } from './reclaim.js';
import type { DiskInfo } from './types.js';
import { verifiedTitles, watchStateBlocker, WatchStateError, type OwnedTitle } from './verifiedWatch.js';

/*
 * Leaving soon: cleanup suggestions as a process people can see and stop.
 *
 * Titles nobody has watched for a long time go on a shelf with a date.
 * Anyone who signs in can press "Keep this". What's still there when its
 * time is up is removed, files included.
 *
 * It is off until an admin switches it on, and it would rather do nothing
 * than be wrong: watch history is read again right before anything is
 * removed (see verifiedWatch.ts), any doubt puts the whole run off, and watching
 * a title, starting it or putting it on a watchlist takes it off the shelf.
 */

export const LEAVING_UNWATCHED = [180, 365, 730] as const;
export const LEAVING_GRACE = [7, 14, 30, 60] as const;
export const LEAVING_SHELF = [5, 10, 20, 50] as const;

export interface LeavingSettings {
  enabled: boolean;
  /** Not watched, and not added, for this many days. */
  unwatchedDays: number;
  /** How long a title stays on the shelf first. */
  graceDays: number;
  /** At most this many titles on the shelf at once. */
  shelf: number;
  kinds: 'movies' | 'series' | 'both';
  minSizeGb: number;
  /** Only titles on a disk that's at least this full (percent); null: always. */
  whenFull: number | null;
}

const DEFAULTS: LeavingSettings = { enabled: false, unwatchedDays: 365, graceDays: 14, shelf: 10, kinds: 'movies', minSizeGb: 0, whenFull: null };
const PREF = 'leavingSoon';
const TICK_PREF = 'leavingLastTick';
const DAY = 86_400_000;
/** Away for longer than this, and the countdown waits for the time that was missed. */
const GAP_MS = 2 * DAY;
const TICK_MS = 60 * 60_000;
/** The shelf is filled this often; what's due is looked at every tick. */
const FILL_MS = 20 * 60 * 60_000;

export const leavingSettings = (): LeavingSettings => ({ ...DEFAULTS, ...readPref<Partial<LeavingSettings>>(PREF, {}) });

interface Row {
  id: number;
  key: string;
  kind: 'movie' | 'series';
  instance: string;
  arr_id: number;
  tmdb_id: number | null;
  title: string;
  year: number | null;
  size: number;
  poster: string | null;
  added_at: number;
  leaves_at: number;
  status: 'leaving' | 'removing' | 'kept' | 'removed' | 'rescued';
  decided_at: number | null;
  decided_by: string | null;
  note: string | null;
}

const rows = (where: string, ...args: (string | number)[]) => db.prepare(`SELECT * FROM leaving ${where}`).all(...args) as unknown as Row[];
/** Moves a title on from `from`. False when it wasn't in that state any more, so only one side ever wins. */
const settle = (id: number, status: Row['status'], by: string | null, note: string | null = null, from: Row['status'] = 'leaving') =>
  Number(db.prepare('UPDATE leaving SET status = ?, decided_at = ?, decided_by = ?, note = ? WHERE id = ? AND status = ?').run(status, Date.now(), by, note, id, from).changes) > 0;
/** Takes a title for removal: from here on Keep is refused, instead of promising what can't be kept. */
export const claim = (id: number) => settle(id, 'removing', null);
/** A removal that failed or was cut short. Switched off meanwhile: off the shelf, so switching it on later starts a new countdown. */
function putBack(id?: number) {
  for (const r of rows("WHERE status = 'removing'")) {
    if (id !== undefined && r.id !== id) continue;
    if (leavingSettings().enabled) settle(r.id, 'leaving', null, null, 'removing');
    else settle(r.id, 'rescued', null, 'off', 'removing');
  }
}

/* -------------------------------- choosing -------------------------------- */

export interface Exclusions {
  /** Titles an admin or someone on the shelf page chose to keep. */
  kept: Set<string>;
  /** `movie:123` / `series:456` (TMDB ids) on someone's watchlist or in an open request. */
  wanted: Set<string>;
}

const wantedKey = (t: { kind: string; tmdbId?: number }) => `${t.kind}:${t.tmdbId ?? 'none'}`;

/** Whether a title has gone unwatched long enough, and nobody means to watch it. */
export function mayLeave(t: OwnedTitle, s: Pick<LeavingSettings, 'unwatchedDays' | 'kinds' | 'minSizeGb'>, x: Exclusions, now = Date.now()) {
  const cutoff = now - s.unwatchedDays * DAY;
  if (s.kinds !== 'both' && s.kinds !== (t.kind === 'movie' ? 'movies' : 'series')) return false;
  if (t.size < s.minSizeGb * 1024 ** 3) return false;
  // No date for when it was added: it could be new.
  if (!t.added || t.added > cutoff) return false;
  if (t.lastWatched && t.lastWatched > cutoff) return false;
  // Without a TMDB id there's no telling whether it's on a watchlist or requested.
  if (!t.tmdbId) return false;
  return !x.kept.has(t.key) && !x.wanted.has(wantedKey(t));
}

function exclusions(): Exclusions {
  const kept = keepList();
  const wanted = new Set<string>();
  // Every copy of a kept title stays, such as the 4K one in another Radarr, until an admin takes it off the keep list.
  for (const r of rows("WHERE status = 'kept'")) if (r.tmdb_id && kept.has(r.key)) wanted.add(`${r.kind}:${r.tmdb_id}`);
  const list = db.prepare("SELECT type, tmdb_id FROM watchlist UNION SELECT type, tmdb_id FROM requests WHERE status IN ('pending', 'approved')").all() as { type: string; tmdb_id: number }[];
  for (const w of list) wanted.add(`${w.type === 'tv' ? 'series' : 'movie'}:${w.tmdb_id}`);
  return { kept, wanted };
}

const isFull = (d: DiskInfo, percent: number) => (1 - d.free / d.total) * 100 >= percent;

/** Whether the disk these files are on is that full. A path on no known disk isn't: removing it might free nothing. */
export function onFullDisk(path: string | undefined, disks: DiskInfo[], percent: number | null) {
  if (percent === null) return true;
  if (!path) return false;
  const root = (p: string) => p.replace(/[\\/]+$/, '');
  const inside = disks.filter((d) => path === root(d.path) || path.startsWith(`${root(d.path)}${d.path.includes('\\') ? '\\' : '/'}`));
  const disk = inside.sort((a, b) => root(b.path).length - root(a.path).length)[0];
  return !!disk && isFull(disk, percent);
}

/** Each app's disks, by instance. Throws when one can't say, so nothing goes on a guess. */
async function readDisks(s: LeavingSettings) {
  if (s.whenFull === null) return new Map<string, DiskInfo[]>();
  const read = async (i: ArrInstance) => {
    // Fresh: Radarr and Sonarr may share a disk, and a removal in one frees it for both.
    cache.delete(`${i.id}:disks`);
    return [i.id, await arrDisks(i)] as const;
  };
  return new Map(await Promise.all(arrInstances().map(read)));
}
const anyFull = (s: LeavingSettings, disks: Map<string, DiskInfo[]>) => s.whenFull === null || [...disks.values()].flat().some((d) => isFull(d, s.whenFull!));

/* --------------------------------- running -------------------------------- */

let running = false;
let lastError: string | undefined;
let lastRun: string | undefined;

/** Titles being watched right now, by name. Throws when the server can't say. */
async function playing() {
  const list = await mainNowPlaying();
  if (!list) throw new WatchStateError('Couldn’t check what’s playing');
  return new Set(list.map((n) => (n.item.seriesName ?? n.item.title).toLowerCase()));
}

/** One pass: takes watched titles off the shelf, removes what's due, then fills up. */
export async function runLeaving(opts: { fill?: boolean } = {}) {
  if (running || !leavingSettings().enabled) return;
  running = true;
  try {
    // A restart in the middle of a removal: look at it again.
    putBack();
    const now = Date.now();
    // After a long time off (or a restored backup), give people back the days they couldn't see the shelf.
    const last = readPref<number>(TICK_PREF, now);
    if (now - last > GAP_MS) db.prepare("UPDATE leaving SET leaves_at = leaves_at + ? WHERE status = 'leaving'").run(now - last);
    writePref(TICK_PREF, now);

    const s = leavingSettings();
    const shelf = rows("WHERE status = 'leaving'");
    const due = shelf.some((r) => r.leaves_at <= now);
    const fill = opts.fill ?? now - (Date.parse(lastRun ?? '') || 0) >= FILL_MS;
    if (!due && !fill) return;
    const disks = await readDisks(s);
    if (!anyFull(s, disks)) {
      for (const r of shelf) settle(r.id, 'rescued', null, 'space');
      lastRun = new Date().toISOString();
      lastError = undefined;
      return;
    }

    const [titles, live] = await Promise.all([verifiedTitles(now - s.unwatchedDays * DAY), playing()]);
    const byKey = new Map(titles.map((t) => [t.key, t]));
    const x = exclusions();
    const full = (t: OwnedTitle) => onFullDisk(t.path, disks.get(t.instance) ?? [], s.whenFull);
    for (const r of shelf) {
      const t = byKey.get(r.key);
      // Sonarr and Radarr can reuse an id after a reset: it has to be the same title still.
      if (!t || t.title !== r.title || (t.tmdbId ?? null) !== r.tmdb_id) settle(r.id, 'rescued', null, 'gone');
      else if (live.has(t.title.toLowerCase()) || (t.lastWatched ?? 0) > r.added_at) settle(r.id, 'rescued', null, 'watched');
      else if (x.wanted.has(wantedKey(t))) settle(r.id, 'rescued', null, 'wanted');
      else if (!mayLeave(t, s, x, now)) settle(r.id, 'rescued', null, 'changed');
      else if (!full(t)) settle(r.id, 'rescued', null, 'space');
    }

    for (const r of rows("WHERE status = 'leaving' AND leaves_at <= ?", now)) {
      // Someone may have pressed Keep, or an admin switched this off, while the last one was removed.
      const fresh = leavingSettings();
      if (!fresh.enabled) return;
      const t = byKey.get(r.key);
      if (!t || !mayLeave(t, fresh, exclusions())) continue;
      // The last removal may have freed enough.
      if (!onFullDisk(t.path, (await readDisks(fresh)).get(t.instance) ?? [], fresh.whenFull)) {
        settle(r.id, 'rescued', null, 'space');
        continue;
      }
      if (!leavingSettings().enabled || !mayLeave(t, leavingSettings(), exclusions()) || !claim(r.id)) continue;
      try {
        await reclaim(r.kind, r.instance, r.arr_id, 'delete');
        settle(r.id, 'removed', null, null, 'removing');
        audit(null, `[leaving] removed ${r.kind} “${r.title}” after its countdown (files removed)`);
      } catch (err) {
        putBack(r.id);
        console.warn(`[leaving] ${r.title}: ${(err as Error).message}`);
        audit(null, `[leaving] couldn’t remove “${r.title}”: ${(err as Error).message}`, false);
      }
    }

    if (fill) {
      const on = rows("WHERE status = 'leaving'");
      const taken = new Set(on.map((r) => r.key));
      const removed = new Set(rows("WHERE status = 'removed' AND decided_at > ?", now - DAY).map((r) => r.key));
      // Read again: removing may have taken a while, and people keep adding to their watchlists.
      const latest = exclusions();
      const next = titles
        .filter((t) => !taken.has(t.key) && !removed.has(t.key) && !live.has(t.title.toLowerCase()) && mayLeave(t, s, latest, now) && full(t))
        .sort((a, b) => b.size - a.size)
        .slice(0, Math.max(0, s.shelf - on.length));
      const add = db.prepare('INSERT INTO leaving (key, kind, instance, arr_id, tmdb_id, title, year, size, poster, added_at, leaves_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const t of next) add.run(t.key, t.kind, t.instance, t.arrId, t.tmdbId ?? null, t.title, t.year ?? null, t.size, t.poster ?? null, now, now + s.graceDays * DAY);
      if (next.length) {
        const names = next.slice(0, 5).map((t) => t.title).join(', ');
        emit('leaving_soon', {
          title: `${next.length} title${next.length === 1 ? '' : 's'} leaving in ${s.graceDays} days`,
          message: `${names}${next.length > 5 ? ` and ${next.length - 5} more` : ''}. Open StreamForge to keep any of them.`,
          url: '/leaving',
        });
      }
      lastRun = new Date().toISOString();
    }
    lastError = undefined;
  } catch (err) {
    lastError = (err as Error).message;
    console.warn(`[leaving] nothing removed: ${lastError}`);
  } finally {
    running = false;
  }
}

/* ---------------------------------- views --------------------------------- */

/** What would go on the shelf with these settings. Changes nothing. */
export async function previewLeaving(s: LeavingSettings) {
  try {
    const titles = await verifiedTitles(Date.now() - s.unwatchedDays * DAY);
    const x = exclusions();
    const disks = await readDisks(s);
    // While no disk is full enough, show what would go once one is.
    const waiting = !anyFull(s, disks);
    const all = titles.filter((t) => mayLeave(t, s, x) && (waiting || onFullDisk(t.path, disks.get(t.instance) ?? [], s.whenFull))).sort((a, b) => b.size - a.size);
    return { total: all.length, size: all.reduce((n, t) => n + t.size, 0), waiting, items: all.slice(0, s.shelf).map(({ key, kind, title, year, size, poster, tmdbId, lastWatched }) => ({ key, kind, title, year, size, poster, tmdbId, lastWatched })) };
  } catch (err) {
    throw err instanceof WatchStateError ? new HttpError(409, err.message, 'unsure') : err;
  }
}

/** The shelf, for everyone who signs in. */
export function leavingShelf() {
  if (!leavingSettings().enabled) return { enabled: false as const, items: [] };
  return {
    enabled: true as const,
    items: rows("WHERE status = 'leaving' ORDER BY leaves_at, size DESC").map((r) => ({ id: r.id, kind: r.kind, title: r.title, year: r.year ?? undefined, tmdbId: r.tmdb_id ?? undefined, poster: r.poster ?? undefined, size: r.size, leavesAt: new Date(r.leaves_at).toISOString() })),
  };
}

/** For admins: settings, how it's going and what has happened lately. */
export function leavingStatus() {
  return {
    settings: leavingSettings(),
    blocker: watchStateBlocker(),
    running,
    lastRun,
    lastError,
    history: rows("WHERE status NOT IN ('leaving', 'removing') ORDER BY decided_at DESC LIMIT 30").map((r) => ({ id: r.id, title: r.title, year: r.year ?? undefined, kind: r.kind, size: r.size, status: r.status, at: new Date(r.decided_at ?? r.added_at).toISOString(), by: r.decided_by ?? undefined, note: r.note ?? undefined })),
  };
}

export function updateLeaving(patch: Partial<LeavingSettings>) {
  const before = leavingSettings();
  const next = { ...before, ...patch };
  // Whatever a restart cut short while this was off is dealt with before it's switched on.
  if (next.enabled && !before.enabled && !running) putBack();
  if (next.enabled && !before.enabled && watchStateBlocker()) throw new HttpError(409, 'StreamForge can’t tell for sure what’s unwatched here, so this can’t be switched on.', 'unsure');
  writePref(PREF, next);
  if (!next.enabled) {
    // Switched off: nothing is leaving any more. Switching it on again starts new countdowns.
    for (const r of rows("WHERE status = 'leaving'")) settle(r.id, 'rescued', null, 'off');
  } else {
    // Not while it's already on: that would swallow the time a restart still has to give back.
    if (!before.enabled) writePref(TICK_PREF, Date.now());
    void runLeaving({ fill: true });
  }
  return leavingStatus();
}

/** Someone wants a title to stay. */
export function keepLeaving(id: number, by: string) {
  const [r] = rows('WHERE id = ?', id);
  if (!r) throw new HttpError(404, 'That title isn’t on the shelf any more');
  if (r.status === 'kept') return { title: r.title };
  if (!settle(id, 'kept', by)) throw new HttpError(409, r.status === 'removed' || r.status === 'removing' ? 'Too late: it’s being removed or already gone' : 'That title isn’t leaving any more');
  // On the admins' keep list too: it stays for good, and they can undo it there.
  keepItem(r.key, true);
  if (r.tmdb_id) for (const copy of rows("WHERE status = 'leaving' AND kind = ? AND tmdb_id = ?", r.kind, r.tmdb_id)) if (settle(copy.id, 'kept', by)) keepItem(copy.key, true);
  return { title: r.title };
}

let timer: NodeJS.Timeout | undefined;
export function startLeaving() {
  if (timer) return;
  // Give the media server and the apps time to come up after a restart.
  setTimeout(() => void runLeaving(), 5 * 60_000).unref();
  timer = setInterval(() => void runLeaving(), TICK_MS);
  timer.unref();
}
