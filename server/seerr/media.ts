import { db } from '../lib/db.js';
import { arrInstances, instanceAddress } from '../services/instances.js';
import { isBlocked, requestProgress, requestRows, seasonsOfRow, type RequestRow } from '../services/requests.js';
import { allUsers, iso, numericId, userForSf, userJson, type UserRow } from './core.js';

/*
 * Titles as Seerr's "media": a numeric id per title, Seerr's status numbers,
 * and the requests, seasons and download progress hanging off it. Statuses
 * come live from StreamForge (library, Sonarr/Radarr, requests); an admin
 * can set one by hand through the API, which then wins.
 */

export type Kind = 'movie' | 'tv';

export const MediaStatus = { UNKNOWN: 1, PENDING: 2, PROCESSING: 3, PARTIALLY_AVAILABLE: 4, AVAILABLE: 5, BLOCKLISTED: 6, DELETED: 7 } as const;
export const RequestStatus = { PENDING: 1, APPROVED: 2, DECLINED: 3, FAILED: 4, COMPLETED: 5 } as const;

export interface MediaRow {
  id: number;
  media_type: Kind;
  tmdb_id: number;
  tvdb_id: number | null;
  imdb_id: string | null;
  status: number | null;
  status4k: number | null;
  created_at: number;
  updated_at: number;
  media_added_at: number | null;
}

export const mediaById = (id: number) => db.prepare('SELECT * FROM seerr_media WHERE id = ?').get(id) as MediaRow | undefined;
export const mediaByTmdb = (type: Kind, tmdbId: number) => db.prepare('SELECT * FROM seerr_media WHERE media_type = ? AND tmdb_id = ?').get(type, tmdbId) as MediaRow | undefined;

export function ensureMedia(type: Kind, tmdbId: number, extra: { tvdbId?: number; imdbId?: string } = {}) {
  const cur = mediaByTmdb(type, tmdbId);
  if (cur) {
    if ((extra.tvdbId && !cur.tvdb_id) || (extra.imdbId && !cur.imdb_id))
      db.prepare('UPDATE seerr_media SET tvdb_id = COALESCE(tvdb_id, ?), imdb_id = COALESCE(imdb_id, ?) WHERE id = ?').run(extra.tvdbId ?? null, extra.imdbId ?? null, cur.id);
    return mediaById(cur.id)!;
  }
  const now = Date.now();
  const r = db.prepare('INSERT INTO seerr_media (media_type, tmdb_id, tvdb_id, imdb_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(type, tmdbId, extra.tvdbId ?? null, extra.imdbId ?? null, now, now);
  return mediaById(Number(r.lastInsertRowid))!;
}

/** StreamForge's word for where a title stands. */
export type SfStatus = 'available' | 'partial' | 'processing' | 'requested' | 'missing' | 'none';

const requestsFor = (type: Kind, tmdbId: number) => requestRows('WHERE type = ? AND tmdb_id = ? ORDER BY id DESC', type, tmdbId);

/** Seerr's status number for a title, from StreamForge's status and its requests. */
export function statusNumber(type: Kind, tmdbId: number, sf: SfStatus | undefined, reqs: RequestRow[], is4k = false) {
  if (!is4k && isBlocked(type, tmdbId)) return MediaStatus.BLOCKLISTED;
  const mine = reqs.filter((r) => !!r.is4k === is4k);
  if (is4k) {
    if (mine.some((r) => r.status === 'available')) return MediaStatus.AVAILABLE;
    if (mine.some((r) => r.status === 'approved')) return MediaStatus.PROCESSING;
    if (mine.some((r) => r.status === 'pending')) return MediaStatus.PENDING;
    return MediaStatus.UNKNOWN;
  }
  if (sf === 'available') return MediaStatus.AVAILABLE;
  if (sf === 'partial') return MediaStatus.PARTIALLY_AVAILABLE;
  if (sf === 'processing' || sf === 'missing') return MediaStatus.PROCESSING;
  if (mine.some((r) => r.status === 'approved')) return MediaStatus.PROCESSING;
  if (mine.some((r) => r.status === 'pending') || sf === 'requested') return MediaStatus.PENDING;
  if (mine.some((r) => r.status === 'available')) return MediaStatus.AVAILABLE;
  return MediaStatus.UNKNOWN;
}

const REQ_STATUS: Record<RequestRow['status'], number> = { pending: 1, approved: 2, declined: 3, failed: 4, available: 5 };
export const reqStatusNumber = (s: RequestRow['status']) => REQ_STATUS[s];

/** Seerr's numeric id for a Sonarr/Radarr instance (0, 1, … per kind). */
export const serverIdOf = (kind: 'radarr' | 'sonarr', instanceId?: string | null) => (instanceId ? numericId(kind, instanceId) : null);
export function instanceForServerId(kind: 'radarr' | 'sonarr', id: number) {
  for (const i of arrInstances(kind)) if (numericId(kind, i.id) === id) return i;
  return undefined;
}

export interface SeasonInfo {
  number: number;
  status: SfStatus;
}

export interface MediaOpts {
  sf?: SfStatus;
  seasons?: SeasonInfo[];
  withRequests?: boolean;
  /** Library item id and link, for "play" buttons. */
  library?: { itemId: string; url?: string };
  /** Sonarr/Radarr ids, for links and queue lookups. */
  arr?: { kind: 'radarr' | 'sonarr'; instance: string; id: number; slug?: string }[];
  tvdbId?: number;
  imdbId?: string;
  /** Create the media row even when nothing is known about the title yet. */
  force?: boolean;
}

const SEASON_STATUS: Record<SfStatus, number> = { available: 5, partial: 4, processing: 3, requested: 2, missing: 3, none: 1 };

/**
 * Seerr's mediaInfo for a title, or undefined when Seerr wouldn't have one
 * (nothing requested, nothing in the library).
 */
export function mediaInfo(type: Kind, tmdbId: number, o: MediaOpts = {}): Record<string, unknown> | undefined {
  if (!Number.isInteger(tmdbId)) return undefined;
  const reqs = requestsFor(type, tmdbId);
  const known = mediaByTmdb(type, tmdbId);
  const sf = o.sf ?? 'none';
  if (!known && !o.force && sf === 'none' && !reqs.length && !isBlocked(type, tmdbId)) return undefined;
  const row = ensureMedia(type, tmdbId, { tvdbId: o.tvdbId, imdbId: o.imdbId });
  const status = row.status ?? statusNumber(type, tmdbId, sf, reqs);
  const status4k = row.status4k ?? statusNumber(type, tmdbId, undefined, reqs, true);
  const main = o.arr?.find((a) => !arrInstances(a.kind).find((i) => i.id === a.instance)?.name.match(/4k/i)) ?? o.arr?.[0];
  const four = o.arr?.find((a) => a !== main);
  const lastSeason = Math.max(row.updated_at, ...reqs.map((r) => r.decided_at ?? r.created_at));
  const progressOf = (is4k: boolean) =>
    reqs
      .filter((r) => !!r.is4k === is4k && r.status === 'approved')
      .flatMap((r) => {
        const p = requestProgress(r.id);
        if (!p || p.percent === undefined) return [];
        return [{ externalId: r.arr_id ?? 0, estimatedCompletionTime: p.eta ?? null, mediaType: type, size: 100, sizeLeft: Math.max(0, 100 - p.percent), status: p.phase, timeLeft: p.eta ?? '', title: r.title, downloadId: `streamforge-${r.id}` }];
      });
  return {
    id: row.id,
    mediaType: type,
    tmdbId,
    tvdbId: row.tvdb_id ?? o.tvdbId ?? null,
    imdbId: row.imdb_id ?? o.imdbId ?? null,
    status,
    status4k,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    lastSeasonChange: iso(lastSeason),
    mediaAddedAt: iso(row.media_added_at ?? (status === MediaStatus.AVAILABLE || status === MediaStatus.PARTIALLY_AVAILABLE ? reqs.find((r) => r.available_at)?.available_at ?? row.created_at : null)),
    serviceId: main ? serverIdOf(main.kind, main.instance) : null,
    serviceId4k: four ? serverIdOf(four.kind, four.instance) : null,
    externalServiceId: main?.id ?? null,
    externalServiceId4k: four?.id ?? null,
    externalServiceSlug: main?.slug ?? null,
    externalServiceSlug4k: four?.slug ?? null,
    ratingKey: o.library?.itemId ?? null,
    ratingKey4k: null,
    jellyfinMediaId: o.library?.itemId ?? null,
    jellyfinMediaId4k: null,
    mediaUrl: o.library?.url,
    serviceUrl: main ? serviceUrl(main) : undefined,
    serviceUrl4k: four ? serviceUrl(four) : undefined,
    downloadStatus: progressOf(false),
    downloadStatus4k: progressOf(true),
    seasons: (o.seasons ?? []).map((s) => ({ id: row.id * 1000 + s.number, seasonNumber: s.number, status: SEASON_STATUS[s.status], status4k: 1, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at) })),
    requests: o.withRequests === false ? undefined : reqs.map((r) => requestJson(r, { noMedia: true })),
  };
}

function serviceUrl(a: { kind: 'radarr' | 'sonarr'; instance: string; id: number; slug?: string }) {
  const where = instanceAddress(a.instance);
  const base = where?.publicUrl ?? where?.url;
  if (!base) return undefined;
  return a.kind === 'radarr' ? `${base.replace(/\/+$/, '')}/movie/${a.slug ?? a.id}` : `${base.replace(/\/+$/, '')}/series/${a.slug ?? a.id}`;
}

/* --------------------------------- requests -------------------------------- */

const userCache = new Map<string, UserRow>();
const requester = (r: RequestRow) => {
  const hit = userCache.get(r.user_id);
  if (hit) return hit;
  const u = userForSf(r.user_id, r.user_name);
  userCache.set(r.user_id, u);
  setTimeout(() => userCache.delete(r.user_id), 30_000).unref();
  return u;
};

/** Who approved or declined it: StreamForge keeps their name. */
function modifier(name: string) {
  const u = allUsers().find((x) => x.display_name === name && x.is_admin);
  return u ? userJson(u) : { id: 0, displayName: name, userType: 2, permissions: 2, avatar: '', requestCount: 0 };
}

/** A StreamForge request as Seerr's MediaRequest. */
export function requestJson(r: RequestRow, o: { noMedia?: boolean; full?: boolean } = {}): Record<string, unknown> {
  const kind = r.type === 'movie' ? 'radarr' : 'sonarr';
  const seasons = r.type === 'tv' ? seasonsOfRow(r) : [];
  const status = reqStatusNumber(r.status);
  // Seerr marks a finished request as approved, with the title available.
  const shown = status === RequestStatus.COMPLETED ? RequestStatus.COMPLETED : status;
  const tags = (() => {
    try {
      return r.tags ? (JSON.parse(r.tags) as string[]) : [];
    } catch {
      return [];
    }
  })();
  const by = requester(r);
  return {
    id: r.id,
    status: shown,
    media: o.noMedia ? { id: ensureMedia(r.type, r.tmdb_id, { tvdbId: r.tvdb_id ?? undefined }).id, tmdbId: r.tmdb_id, tvdbId: r.tvdb_id, mediaType: r.type } : mediaInfo(r.type, r.tmdb_id, { force: true, withRequests: false, tvdbId: r.tvdb_id ?? undefined }),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.decided_at ?? r.available_at ?? r.created_at),
    type: r.type,
    is4k: !!r.is4k,
    serverId: serverIdOf(kind, r.instance),
    profileId: r.profile_id,
    profileName: r.profile_name,
    rootFolder: r.root_folder,
    languageProfileId: null,
    tags: tags.length ? tags : null,
    isAutoRequest: false,
    ignoreQuota: false,
    seasonCount: seasons.length,
    seasons: seasons.map((n) => ({ id: r.id * 1000 + n, seasonNumber: n, status: shown, createdAt: iso(r.created_at), updatedAt: iso(r.decided_at ?? r.created_at) })),
    requestedBy: userJson(by, { full: o.full }),
    modifiedBy: r.decided_by ? modifier(r.decided_by) : null,
    // StreamForge extras: why it was declined, which rule routed it, how the download's going.
    reason: r.reason,
    route: r.route,
    error: r.error,
    title: r.title,
  };
}
