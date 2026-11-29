import { db } from '../lib/db.js';
import { arrInstances } from '../services/instances.js';
import { isBlocked, requestProgress, requestRows, seasonsOfRow, type RequestRow } from '../services/requests.js';
import { everyone, numberFor, personFor, personOut, when } from './base.js';

/*
 * Titles as apps see them: a number per title, where it stands (as a
 * state number), its requests, its seasons and how a download is going.
 * Where a title stands comes live from StreamForge: the library,
 * Sonarr/Radarr and requests.
 */

export type Kind = 'movie' | 'tv';

/** Where a title stands, as apps number it. */
export const State = { nothing: 1, waiting: 2, onTheWay: 3, someHere: 4, here: 5, hidden: 6 } as const;
/** Where a request stands, as apps number it. */
export const AskState = { waiting: 1, approved: 2, declined: 3, failed: 4, done: 5 } as const;
const ASK: Record<RequestRow['status'], number> = { pending: AskState.waiting, approved: AskState.approved, declined: AskState.declined, failed: AskState.failed, available: AskState.done };

/** StreamForge's own words for where a title stands. */
export type Standing = 'available' | 'partial' | 'processing' | 'requested' | 'missing' | 'none';
const STANDING: Record<Standing, number> = { available: State.here, partial: State.someHere, processing: State.onTheWay, missing: State.onTheWay, requested: State.waiting, none: State.nothing };

interface TitleRow {
  id: number;
  type: Kind;
  tmdb_id: number;
  tvdb_id: number | null;
  created_at: number;
  arrived_at: number | null;
}

export const titleById = (id: number) => db.prepare('SELECT * FROM appapi_titles WHERE id = ?').get(id) as TitleRow | undefined;
const titleByTmdb = (type: Kind, tmdbId: number) => db.prepare('SELECT * FROM appapi_titles WHERE type = ? AND tmdb_id = ?').get(type, tmdbId) as TitleRow | undefined;

export function numberTitle(type: Kind, tmdbId: number, tvdbId?: number) {
  const cur = titleByTmdb(type, tmdbId);
  if (cur) {
    if (tvdbId && !cur.tvdb_id) db.prepare('UPDATE appapi_titles SET tvdb_id = ? WHERE id = ?').run(tvdbId, cur.id);
    return cur.id;
  }
  return Number(db.prepare('INSERT INTO appapi_titles (type, tmdb_id, tvdb_id, created_at) VALUES (?, ?, ?, ?)').run(type, tmdbId, tvdbId ?? null, Date.now()).lastInsertRowid);
}
export const noteArrival = (id: number, at: number) => db.prepare('UPDATE appapi_titles SET arrived_at = COALESCE(arrived_at, ?) WHERE id = ?').run(at, id);
export const allTitles = () => db.prepare('SELECT * FROM appapi_titles').all() as unknown as TitleRow[];

const asksFor = (type: Kind, tmdbId: number) => requestRows('WHERE type = ? AND tmdb_id = ? ORDER BY id DESC', type, tmdbId);

function stateOf(type: Kind, tmdbId: number, standing: Standing, asks: RequestRow[], uhd: boolean) {
  const mine = asks.filter((r) => !!r.is4k === uhd);
  if (!uhd && isBlocked(type, tmdbId)) return State.hidden;
  if (!uhd) {
    const s = STANDING[standing];
    if (s !== State.nothing && s !== State.waiting) return s;
  }
  if (mine.some((r) => r.status === 'available')) return State.here;
  if (mine.some((r) => r.status === 'approved')) return State.onTheWay;
  if (mine.some((r) => r.status === 'pending') || (!uhd && standing === 'requested')) return State.waiting;
  return State.nothing;
}

/** Numbers for Sonarr/Radarr instances (0, 1, … per kind). */
export const serverNumber = (kind: 'radarr' | 'sonarr', instanceId?: string | null) => (instanceId ? numberFor(kind, instanceId) : null);
export const serverByNumber = (kind: 'radarr' | 'sonarr', n: number) => arrInstances(kind).find((i) => numberFor(kind, i.id) === n);

export interface Known {
  standing?: Standing;
  seasons?: { number: number; standing: Standing }[];
  libraryId?: string;
  arr?: { kind: 'radarr' | 'sonarr'; instance: string; id: number }[];
  tvdbId?: number;
  withAsks?: boolean;
  /** Give it a number even when nothing is known about it yet. */
  always?: boolean;
}

/**
 * What's known about one title (apps call it mediaInfo), or undefined when
 * there's nothing to say: not requested, not in the library.
 */
export function titleInfo(type: Kind, tmdbId: number, k: Known = {}): Record<string, unknown> | undefined {
  if (!Number.isInteger(tmdbId)) return undefined;
  const asks = asksFor(type, tmdbId);
  const standing = k.standing ?? 'none';
  if (!k.always && !titleByTmdb(type, tmdbId) && standing === 'none' && !asks.length && !isBlocked(type, tmdbId)) return undefined;
  const id = numberTitle(type, tmdbId, k.tvdbId);
  const row = titleById(id)!;
  const status = stateOf(type, tmdbId, standing, asks, false);
  const main = k.arr?.[0];
  const progress = (uhd: boolean) =>
    asks
      .filter((r) => !!r.is4k === uhd && r.status === 'approved')
      .flatMap((r) => {
        const p = requestProgress(r.id);
        return p?.percent === undefined ? [] : [{ downloadId: `sf-${r.id}`, title: r.title, status: p.phase, size: 100, sizeLeft: Math.max(0, 100 - p.percent), timeLeft: p.eta ?? '' }];
      });
  return {
    id,
    mediaType: type,
    tmdbId,
    tvdbId: row.tvdb_id ?? k.tvdbId ?? null,
    status,
    status4k: stateOf(type, tmdbId, 'none', asks, true),
    mediaAddedAt: when(row.arrived_at ?? (status === State.here || status === State.someHere ? (asks.find((r) => r.available_at)?.available_at ?? row.created_at) : null)),
    createdAt: when(row.created_at),
    serviceId: main ? serverNumber(main.kind, main.instance) : null,
    externalServiceId: main?.id ?? null,
    jellyfinMediaId: k.libraryId ?? null,
    ratingKey: k.libraryId ?? null,
    downloadStatus: progress(false),
    downloadStatus4k: progress(true),
    seasons: (k.seasons ?? []).map((s) => ({ seasonNumber: s.number, status: STANDING[s.standing], status4k: State.nothing })),
    requests: k.withAsks === false ? undefined : asks.map((r) => askOut(r, { bare: true })),
  };
}

/* --------------------------------- requests -------------------------------- */

function decider(name: string) {
  const p = everyone().find((x) => x.name === name && x.admin);
  return p ? personOut(p) : { id: 0, displayName: name };
}

/** A StreamForge request as apps show one. */
export function askOut(r: RequestRow, o: { bare?: boolean } = {}): Record<string, unknown> {
  const kind = r.type === 'movie' ? 'radarr' : 'sonarr';
  const seasons = r.type === 'tv' ? seasonsOfRow(r) : [];
  const state = ASK[r.status];
  let tags: string[] = [];
  try {
    tags = r.tags ? (JSON.parse(r.tags) as string[]) : [];
  } catch {
    tags = [];
  }
  return {
    id: r.id,
    status: state,
    type: r.type,
    is4k: !!r.is4k,
    media: o.bare ? { id: numberTitle(r.type, r.tmdb_id, r.tvdb_id ?? undefined), tmdbId: r.tmdb_id, tvdbId: r.tvdb_id, mediaType: r.type } : titleInfo(r.type, r.tmdb_id, { always: true, withAsks: false, tvdbId: r.tvdb_id ?? undefined }),
    seasonCount: seasons.length,
    seasons: seasons.map((n) => ({ id: r.id * 1000 + n, seasonNumber: n, status: state, createdAt: when(r.created_at), updatedAt: when(r.decided_at ?? r.created_at) })),
    requestedBy: personOut(personFor(r.user_id, r.user_name)),
    modifiedBy: r.decided_by ? decider(r.decided_by) : null,
    serverId: serverNumber(kind, r.instance),
    profileId: r.profile_id,
    rootFolder: r.root_folder,
    tags: tags.length ? tags : null,
    createdAt: when(r.created_at),
    updatedAt: when(r.decided_at ?? r.available_at ?? r.created_at),
    // StreamForge's own extras.
    title: r.title,
    reason: r.reason,
    route: r.route,
  };
}
