import { db, readPref, writePref } from '../lib/db.js';
import { HttpError } from '../lib/handle.js';
import { requestJson } from '../lib/http.js';
import { plexHeaders } from './plexAuth.js';
import { createRequest, type Requester } from './requests.js';
import { requestSource } from './requestSource.js';

/*
 * Watchlists: everyone keeps a list of things they want to watch. Adding a
 * title can request it straight away (if they turn that on), and people who
 * sign in with Plex can bring in their Plex watchlist, which is checked every
 * half hour, like Seerr's "auto-request from the Plex watchlist".
 */

type Type = 'movie' | 'tv';

interface Row {
  user_id: string;
  type: Type;
  tmdb_id: number;
  title: string;
  year: number | null;
  poster: string | null;
  added_at: number;
  source: 'streamforge' | 'plex';
}

export interface WatchlistPrefs {
  /** Request titles as they're added (when requests are StreamForge's own). */
  autoRequest: boolean;
  /** Plex sign-ins: bring in the Plex watchlist with their account token. */
  plex?: { enabled: boolean; token: string; name: string; isAdmin: boolean; lastSync?: string; lastError?: string };
}

const PREF = 'watchlistPrefs';
const all = () => readPref<Record<string, WatchlistPrefs>>(PREF, {});
export const watchlistPrefs = (userId: string): WatchlistPrefs => ({ ...all()[userId], autoRequest: all()[userId]?.autoRequest ?? false });
function savePrefs(userId: string, p: WatchlistPrefs) {
  writePref(PREF, { ...all(), [userId]: p });
}

const view = (r: Row) => ({ type: r.type, tmdbId: r.tmdb_id, title: r.title, year: r.year ?? undefined, poster: r.poster ?? undefined, addedAt: new Date(r.added_at).toISOString(), source: r.source });

export function listWatchlist(userId: string) {
  return (db.prepare('SELECT * FROM watchlist WHERE user_id = ? ORDER BY added_at DESC').all(userId) as unknown as Row[]).map(view);
}

export const inWatchlist = (userId: string, type: Type, tmdbId: number) => !!db.prepare('SELECT 1 FROM watchlist WHERE user_id = ? AND type = ? AND tmdb_id = ?').get(userId, type, tmdbId);

/** Adds a title; with auto-request on, also requests it. Returns what happened to the request, if anything. */
export async function addToWatchlist(u: Requester, item: { type: Type; tmdbId: number; title: string; year?: number; poster?: string }, source: Row['source'] = 'streamforge') {
  const fresh = db
    .prepare('INSERT OR IGNORE INTO watchlist (user_id, type, tmdb_id, title, year, poster, added_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(u.id, item.type, item.tmdbId, item.title.slice(0, 200), item.year ?? null, item.poster ?? null, Date.now(), source).changes > 0;
  let requested: { ok: boolean; message?: string } | undefined;
  if (fresh && watchlistPrefs(u.id).autoRequest && (await requestSource()) === 'streamforge') {
    requested = await createRequest(u, { type: item.type, tmdbId: item.tmdbId }).then(
      () => ({ ok: true }),
      (err: Error) => ({ ok: false, message: err.message }),
    );
  }
  return { added: fresh, requested };
}

export function removeFromWatchlist(userId: string, type: Type, tmdbId: number) {
  db.prepare('DELETE FROM watchlist WHERE user_id = ? AND type = ? AND tmdb_id = ?').run(userId, type, tmdbId);
}

export function updateWatchlistPrefs(userId: string, patch: { autoRequest?: boolean; plex?: { enabled: boolean } }, session?: { method?: string; token: string; name: string; isAdmin: boolean }) {
  const cur = watchlistPrefs(userId);
  const next: WatchlistPrefs = { ...cur, ...(patch.autoRequest !== undefined ? { autoRequest: patch.autoRequest } : {}) };
  if (patch.plex) {
    if (patch.plex.enabled) {
      if (session?.method !== 'plex') throw new HttpError(409, 'Sign in with Plex to use your Plex watchlist.');
      next.plex = { enabled: true, token: session.token, name: session.name, isAdmin: session.isAdmin };
    } else delete next.plex;
  }
  savePrefs(userId, next);
  return describePrefs(userId);
}

export function describePrefs(userId: string) {
  const p = watchlistPrefs(userId);
  return { autoRequest: p.autoRequest, plex: p.plex ? { enabled: p.plex.enabled, lastSync: p.plex.lastSync, lastError: p.plex.lastError } : undefined };
}

/* ---------------------------------- Plex ---------------------------------- */

const DISCOVER = process.env.PLEX_DISCOVER_URL || 'https://discover.provider.plex.tv';

interface PlexItem {
  ratingKey: string;
  type: 'movie' | 'show';
  title: string;
  year?: number;
  thumb?: string;
  Guid?: { id: string }[];
}

/** Brings one person's Plex watchlist in: new titles are added (and requested, with auto-request on). */
export async function syncPlexWatchlist(userId: string) {
  const p = watchlistPrefs(userId);
  if (!p.plex?.enabled) return { added: 0 };
  const headers = plexHeaders(p.plex.token);
  let added = 0;
  try {
    const list = await requestJson<{ MediaContainer: { Metadata?: PlexItem[] } }>(`${DISCOVER}/library/sections/watchlist/all?includeGuids=1&X-Plex-Container-Size=200`, { headers, service: 'plex' });
    const u: Requester = { id: userId, name: p.plex.name, isAdmin: p.plex.isAdmin };
    for (const item of list.MediaContainer.Metadata ?? []) {
      let guids = item.Guid;
      // The list doesn't always carry the outside ids; the item's own page does.
      if (!guids?.length) {
        const meta = await requestJson<{ MediaContainer: { Metadata?: PlexItem[] } }>(`${DISCOVER}/library/metadata/${encodeURIComponent(item.ratingKey)}?includeGuids=1`, { headers, service: 'plex' }).catch(() => undefined);
        guids = meta?.MediaContainer.Metadata?.[0]?.Guid;
      }
      const tmdb = Number(guids?.find((g) => g.id.startsWith('tmdb://'))?.id.slice(7));
      if (!tmdb) continue;
      const type: Type = item.type === 'show' ? 'tv' : 'movie';
      if (inWatchlist(userId, type, tmdb)) continue;
      await addToWatchlist(u, { type, tmdbId: tmdb, title: item.title, year: item.year }, 'plex');
      added++;
    }
    savePrefs(userId, { ...watchlistPrefs(userId), plex: { ...p.plex, lastSync: new Date().toISOString(), lastError: undefined } });
  } catch (err) {
    savePrefs(userId, { ...watchlistPrefs(userId), plex: { ...p.plex, lastSync: new Date().toISOString(), lastError: (err as Error).message.slice(0, 200) } });
    throw err;
  }
  return { added };
}

/** Brings in everyone's Plex watchlist now. */
export async function syncAllPlexWatchlists() {
  for (const [userId, p] of Object.entries(all())) {
    if (!p.plex?.enabled) continue;
    await syncPlexWatchlist(userId).catch((err: Error) => console.warn(`[watchlist] Plex watchlist (${userId}): ${err.message}`));
  }
}

let timer: NodeJS.Timeout | undefined;
export function startWatchlistSync() {
  if (timer) return;
  const tick = syncAllPlexWatchlists;
  setTimeout(() => void tick(), 60_000).unref();
  timer = setInterval(() => void tick(), 30 * 60_000);
  timer.unref();
}
