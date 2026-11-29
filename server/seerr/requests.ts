import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../lib/audit.js';
import { cache } from '../lib/cache.js';
import { db } from '../lib/db.js';
import { HttpError } from '../lib/handle.js';
import { recentlyAdded, titleStatuses } from '../services/discover.js';
import { comment as issueComment, createIssue, deleteComment, editComment, getComment, issueComments, issueRow, mayViewIssue, removeIssue, setStatus as setIssueStatus, type IssueCommentRow, type IssueKind, type IssueRow } from '../services/issues.js';
import { arrInstances, type ArrKind } from '../services/instances.js';
import {
  approve,
  cancel,
  changeRequestChoices,
  createRequest,
  decline,
  deleteRequest,
  editRequest,
  lookupTitle,
  ownRequestsOn,
  requestOptions,
  requestRow,
  requestRows,
  requestSettings,
  routedInstance,
  ruleFor,
  setBlocked,
  updateRequestSettings,
  type RequestRow,
  type RouteRule,
} from '../services/requests.js';
import { tmdb, tmdbReady } from '../services/tmdb.js';
import { addToWatchlist, listWatchlist, removeFromWatchlist } from '../services/watchlist.js';
import { allUsers, h, hasPerm, int, iso, need, numericId, P, paging, userBySf, userById, userForSf, userJson, type SeerrReq } from './core.js';
import { ensureMedia, instanceForServerId, MediaStatus, mediaById, mediaInfo, requestJson, serverIdOf, type Kind, type MediaRow, type SfStatus } from './media.js';

/*
 * Requests, media, problem reports, the blocklist, watchlists, the
 * Sonarr/Radarr service lists and override rules: Seerr's endpoints, each
 * mapped onto StreamForge's own requests, reports, blocklist, watchlists and
 * routing rules, so what's done here shows up in StreamForge and the other
 * way round.
 */

export const requestRoutes = Router();
const r = requestRoutes;

const kindOf = (v: unknown): Kind => {
  if (v !== 'movie' && v !== 'tv') throw new HttpError(400, 'mediaType must be movie or tv');
  return v;
};
const manages = (req: SeerrReq, perm: number = P.MANAGE_REQUESTS) => hasPerm(req.su!.perms, perm);
const ownOn = () => {
  if (!ownRequestsOn()) throw new HttpError(503, 'StreamForge’s own requests are off (Settings → Services → Requests), so this API can’t take requests.');
};

/** A title's name, for reports and the blocklist: TMDB when there's a key, else Sonarr/Radarr. */
async function titleOf(type: Kind, tmdbId: number) {
  return cache.get(`seerr:title:${type}:${tmdbId}`, 24 * 3600_000, async () => {
    if (tmdbReady()) {
      const d = await tmdb<{ title?: string; name?: string; poster_path?: string }>(`/${type}/${tmdbId}`).catch(() => undefined);
      if (d) return { title: d.title ?? d.name ?? `#${tmdbId}`, poster: d.poster_path ? `https://image.tmdb.org/t/p/w342${d.poster_path}` : undefined };
    }
    const l = await lookupTitle(type, tmdbId).catch(() => undefined);
    return { title: l?.title ?? `#${tmdbId}`, poster: l?.poster };
  });
}

/* --------------------------------- requests -------------------------------- */

const FILTER: Record<string, RequestRow['status'][]> = {
  approved: ['approved'],
  processing: ['approved'],
  pending: ['pending'],
  unavailable: ['pending', 'approved'],
  failed: ['failed'],
  completed: ['available'],
  available: ['available'],
  deleted: ['available'],
};

r.get('/request', need(), h((req) => {
  const { take, skip, page } = paging(req);
  const statuses = FILTER[String(req.query.filter)] ?? ['pending', 'approved', 'declined', 'failed', 'available'];
  const conds = [`status IN (${statuses.map(() => '?').join(', ')})`];
  const args: (string | number)[] = [...statuses];
  const requestedBy = Number(req.query.requestedBy) || undefined;
  if (!manages(req) && !hasPerm(req.su!.perms, P.REQUEST_VIEW)) {
    if (requestedBy && requestedBy !== req.su!.row.id) throw new HttpError(403, 'You do not have permission to view this user’s requests.');
    conds.push('user_id = ?');
    args.push(req.su!.row.sf_id);
  } else if (requestedBy) {
    const u = userById(requestedBy);
    conds.push('user_id = ?');
    args.push(u?.sf_id ?? '-');
  }
  if (req.query.mediaType === 'movie' || req.query.mediaType === 'tv') {
    conds.push('type = ?');
    args.push(req.query.mediaType);
  }
  const order = req.query.sort === 'modified' ? 'COALESCE(decided_at, available_at, created_at)' : 'created_at';
  const dir = req.query.sortDirection === 'asc' ? 'ASC' : 'DESC';
  const where = `WHERE ${conds.join(' AND ')}`;
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM requests ${where}`).get(...args) as { n: number }).n;
  const rows = requestRows(`${where} ORDER BY ${order} ${dir}, id ${dir} LIMIT ? OFFSET ?`, ...args, take, skip);
  return { pageInfo: page(total), results: rows.map((x) => requestJson(x, { full: manages(req) })) };
}));

r.get('/request/count', need(), h((req) => {
  const mine = manages(req) || hasPerm(req.su!.perms, P.REQUEST_VIEW) ? '' : 'WHERE user_id = ?';
  const args = mine ? [req.su!.row.sf_id] : [];
  const rows = db.prepare(`SELECT type, status, id FROM requests ${mine}`).all(...args) as { type: string; status: string; id: number }[];
  const by = (f: (x: { type: string; status: string }) => boolean) => rows.filter(f).length;
  return {
    total: rows.length,
    movie: by((x) => x.type === 'movie'),
    tv: by((x) => x.type === 'tv'),
    pending: by((x) => x.status === 'pending'),
    approved: by((x) => x.status === 'approved'),
    declined: by((x) => x.status === 'declined'),
    processing: by((x) => x.status === 'approved'),
    available: by((x) => x.status === 'available'),
    completed: by((x) => x.status === 'available'),
  };
}));

const createBody = z
  .object({
    mediaType: z.enum(['movie', 'tv']),
    mediaId: z.coerce.number().int().positive(),
    tvdbId: z.coerce.number().int().positive().optional().nullable(),
    seasons: z.union([z.array(z.coerce.number().int().min(0)).max(200), z.literal('all')]).optional(),
    is4k: z.boolean().optional(),
    serverId: z.coerce.number().int().min(0).optional().nullable(),
    profileId: z.coerce.number().int().positive().optional().nullable(),
    rootFolder: z.string().max(500).optional().nullable(),
    languageProfileId: z.coerce.number().int().optional().nullable(),
    userId: z.coerce.number().int().positive().optional().nullable(),
    tags: z.array(z.coerce.number().int()).optional().nullable(),
  })
  .passthrough();

/** On behalf of someone else: needs MANAGE_USERS or MANAGE_REQUESTS, like Seerr. */
function forWhom(req: SeerrReq, userId?: number | null) {
  if (!userId || userId === req.su!.row.id) return req.su!.row;
  if (!hasPerm(req.su!.perms, [P.MANAGE_USERS, P.MANAGE_REQUESTS], 'or')) throw new HttpError(403, 'You do not have permission to modify the request user.');
  const u = userById(userId);
  if (!u) throw new HttpError(404, 'User not found.');
  return u;
}

function choicesFrom(type: Kind, b: { serverId?: number | null; profileId?: number | null; rootFolder?: string | null }) {
  const kind = type === 'movie' ? 'radarr' : 'sonarr';
  const inst = b.serverId !== undefined && b.serverId !== null ? instanceForServerId(kind, b.serverId) : undefined;
  if (b.serverId !== undefined && b.serverId !== null && !inst) throw new HttpError(400, 'Unknown server.');
  const c = { instance: inst?.id, profileId: b.profileId ?? undefined, rootFolder: b.rootFolder ?? undefined };
  return c.instance || c.profileId || c.rootFolder ? c : undefined;
}

r.post('/request', need([P.REQUEST, P.REQUEST_MOVIE, P.REQUEST_TV], 'or'), h(async (req) => {
  ownOn();
  const b = createBody.safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid request');
  const who = forWhom(req, b.data.userId);
  const asker = who.id === req.su!.row.id ? req.su!.requester : { id: who.sf_id, name: who.display_name, isAdmin: !!who.is_admin };
  const out = await createRequest(asker, {
    type: b.data.mediaType,
    tmdbId: b.data.mediaId,
    tvdbId: b.data.tvdbId ?? undefined,
    seasons: Array.isArray(b.data.seasons) ? b.data.seasons.filter((n) => n > 0) : undefined,
    is4k: b.data.is4k,
    choices: choicesFrom(b.data.mediaType, b.data),
  }).catch((err: Error) => {
    // Seerr's status codes for the usual refusals.
    if (err instanceof HttpError && err.code === 'quota') throw new HttpError(403, err.message);
    if (err instanceof HttpError && err.status === 409) throw new HttpError(409, err.message);
    throw err;
  });
  audit({ userId: req.su!.row.sf_id, userName: req.su!.row.display_name, ip: req.ip }, `[requests] requested ${b.data.mediaType} ${b.data.mediaId} through the Seerr API`);
  return requestJson(requestRow(out.requestId)!, { full: true });
}, 201));

const getReq = (req: SeerrReq) => {
  const row = requestRow(int(req.params.requestId, 'request'));
  if (!row) throw new HttpError(404, 'Request not found.');
  if (row.user_id !== req.su!.row.sf_id && !manages(req) && !hasPerm(req.su!.perms, P.REQUEST_VIEW)) throw new HttpError(403, 'You do not have permission to view this request.');
  return row;
};

r.get('/request/:requestId', need(), h((req) => requestJson(getReq(req), { full: true })));

r.put('/request/:requestId', need(), h(async (req) => {
  const row = getReq(req);
  const b = createBody.partial().safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid request');
  const mine = row.user_id === req.su!.row.sf_id;
  if (!mine && !manages(req)) throw new HttpError(403, 'You do not have permission to modify this request.');
  if (Array.isArray(b.data.seasons) && row.type === 'tv') await editRequest(row.id, req.su!.requester, { seasons: b.data.seasons.filter((n) => n > 0) });
  const c = choicesFrom(row.type, b.data);
  if (c) {
    if (!manages(req) && !hasPerm(req.su!.perms, P.REQUEST_ADVANCED)) throw new HttpError(403, 'You do not have permission to change the server or quality.');
    await changeRequestChoices(row.id, c);
  }
  if (b.data.userId && b.data.userId !== userBySf(row.user_id)?.id) {
    if (!manages(req)) throw new HttpError(403, 'You do not have permission to modify the request user.');
    const u = userById(b.data.userId);
    if (!u) throw new HttpError(404, 'User not found.');
    db.prepare('UPDATE requests SET user_id = ?, user_name = ? WHERE id = ?').run(u.sf_id, u.display_name, row.id);
  }
  return requestJson(requestRow(row.id)!, { full: true });
}));

r.delete('/request/:requestId', need(), h((req) => {
  const row = getReq(req);
  if (manages(req)) deleteRequest(row.id);
  else if (row.user_id === req.su!.row.sf_id && row.status === 'pending') cancel(row.id, req.su!.requester);
  else throw new HttpError(401, 'You do not have permission to delete this request.');
  audit({ userId: req.su!.row.sf_id, userName: req.su!.row.display_name, ip: req.ip }, `[requests] request #${row.id} deleted through the Seerr API`);
  return undefined;
}));

r.post('/request/:requestId/retry', need(P.MANAGE_REQUESTS), h(async (req) => {
  const row = getReq(req);
  if (row.status !== 'failed') throw new HttpError(409, 'Only failed requests can be retried.');
  await approve(row.id, { name: req.su!.row.display_name });
  return requestJson(requestRow(row.id)!, { full: true });
}));

r.post('/request/:requestId/:status', need(P.MANAGE_REQUESTS), h(async (req) => {
  const row = getReq(req);
  const status = String(req.params.status);
  if (status !== 'approve' && status !== 'decline') throw new HttpError(400, 'Status must be approve or decline.');
  if (row.status !== 'pending') throw new HttpError(409, 'Only pending requests can be approved or declined.');
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 300) : undefined;
  if (status === 'approve') await approve(row.id, { name: req.su!.row.display_name });
  else await decline(row.id, req.su!.row.display_name, reason);
  audit({ userId: req.su!.row.sf_id, userName: req.su!.row.display_name, ip: req.ip }, `[requests] request #${row.id} ${status}d through the Seerr API`);
  return requestJson(requestRow(row.id)!, { full: true });
}));

/* ----------------------------------- media ---------------------------------- */

/** Every requested title, and what arrived lately, gets a media id (Seerr keeps its library in its own table). */
async function syncMedia() {
  return cache.get('seerr:media-sync', 5 * 60_000, async () => {
    for (const x of db.prepare('SELECT DISTINCT type, tmdb_id, tvdb_id FROM requests').all() as { type: Kind; tmdb_id: number; tvdb_id: number | null }[]) ensureMedia(x.type, x.tmdb_id, { tvdbId: x.tvdb_id ?? undefined });
    for (const i of await recentlyAdded().catch(() => [])) {
      const m = ensureMedia(i.type, i.tmdbId);
      if (!m.media_added_at && i.addedAt) db.prepare('UPDATE seerr_media SET media_added_at = ? WHERE id = ?').run(i.addedAt, m.id);
    }
    return true;
  });
}

const MEDIA_FILTER: Record<string, number[]> = {
  available: [MediaStatus.AVAILABLE],
  partial: [MediaStatus.PARTIALLY_AVAILABLE],
  allavailable: [MediaStatus.AVAILABLE, MediaStatus.PARTIALLY_AVAILABLE],
  processing: [MediaStatus.PROCESSING],
  pending: [MediaStatus.PENDING],
  deleted: [MediaStatus.DELETED],
};

r.get('/media', need(), h(async (req) => {
  await syncMedia();
  const { take, skip, page } = paging(req);
  const m = await titleStatuses(req.su!.ctx).catch(() => new Map<string, string>());
  const order = req.query.sort === 'modified' ? 'updated_at DESC' : req.query.sort === 'mediaAdded' ? 'media_added_at DESC NULLS LAST' : 'created_at DESC';
  const rows = db.prepare(`SELECT * FROM seerr_media ORDER BY ${order}, id DESC`).all() as unknown as MediaRow[];
  const want = MEDIA_FILTER[String(req.query.filter)];
  const all = rows.map((x) => mediaInfo(x.media_type, x.tmdb_id, { sf: (m.get(`${x.media_type}:${x.tmdb_id}`) ?? 'none') as SfStatus, force: true })!).filter((x) => !want || want.includes(x.status as number));
  return { pageInfo: page(all.length), results: all.slice(skip, skip + take) };
}));

const getMedia = (req: SeerrReq) => {
  const m = mediaById(int(req.params.mediaId, 'media'));
  if (!m) throw new HttpError(404, 'Media not found.');
  return m;
};

r.delete('/media/:mediaId', need(P.MANAGE_REQUESTS), h((req) => {
  const m = getMedia(req);
  db.prepare('DELETE FROM requests WHERE type = ? AND tmdb_id = ?').run(m.media_type, m.tmdb_id);
  db.prepare('DELETE FROM seerr_media WHERE id = ?').run(m.id);
  cache.delete('requests:');
  audit({ userId: req.su!.row.sf_id, userName: req.su!.row.display_name, ip: req.ip }, `[requests] cleared the requests for ${m.media_type} ${m.tmdb_id} through the Seerr API`);
  return undefined;
}));

r.delete('/media/:mediaId/file', need(P.MANAGE_REQUESTS), h(async (req) => {
  const m = getMedia(req);
  const kind: ArrKind = m.media_type === 'movie' ? 'radarr' : 'sonarr';
  const is4k = req.query.is4k === 'true';
  const inst = routedInstance(kind, is4k);
  if (!inst) throw new HttpError(404, `${kind === 'radarr' ? 'Radarr' : 'Sonarr'} server not found.`);
  if (kind === 'radarr') {
    const list = await inst.client.get<{ id: number }[]>('/api/v3/movie', { tmdbId: m.tmdb_id });
    if (!list[0]) throw new HttpError(404, 'Not in Radarr.');
    await inst.client.del(`/api/v3/movie/${list[0].id}`, { deleteFiles: true, addImportExclusion: false });
  } else {
    const list = await inst.client.get<{ id: number; tmdbId?: number; tvdbId?: number }[]>('/api/v3/series');
    const s = list.find((x) => x.tmdbId === m.tmdb_id || (m.tvdb_id && x.tvdbId === m.tvdb_id));
    if (!s) throw new HttpError(404, 'Not in Sonarr.');
    await inst.client.del(`/api/v3/series/${s.id}`, { deleteFiles: true, addImportListExclusion: false });
  }
  cache.delete(`${inst.id}:`);
  audit({ userId: req.su!.row.sf_id, userName: req.su!.row.display_name, ip: req.ip }, `[requests] deleted the files of ${m.media_type} ${m.tmdb_id} from ${inst.name} through the Seerr API`);
  return undefined;
}));

const STATUS_NUM: Record<string, number> = { available: MediaStatus.AVAILABLE, partial: MediaStatus.PARTIALLY_AVAILABLE, processing: MediaStatus.PROCESSING, pending: MediaStatus.PENDING, unknown: MediaStatus.UNKNOWN };
r.post('/media/:mediaId/:status', need(P.MANAGE_REQUESTS), h((req) => {
  const m = getMedia(req);
  const st = STATUS_NUM[String(req.params.status)];
  if (!st) throw new HttpError(400, 'Status must be available, partial, processing, pending or unknown.');
  const col = req.body?.is4k ? 'status4k' : 'status';
  // "unknown" hands the status back to StreamForge's own tracking.
  db.prepare(`UPDATE seerr_media SET ${col} = ?, updated_at = ? WHERE id = ?`).run(st === MediaStatus.UNKNOWN ? null : st, Date.now(), m.id);
  if (st === MediaStatus.AVAILABLE && !req.body?.is4k) db.prepare("UPDATE requests SET status = 'available', available_at = ? WHERE type = ? AND tmdb_id = ? AND is4k = 0 AND status = 'approved'").run(Date.now(), m.media_type, m.tmdb_id);
  return mediaInfo(m.media_type, m.tmdb_id, { force: true });
}));

r.get('/media/:mediaId/watch_data', need(P.ADMIN), h((req) => watchData(getMedia(req))));

/** Plays of a title from StreamForge's play history (Seerr reads these from Tautulli). */
export function watchData(m: MediaRow) {
  const title = (db.prepare('SELECT title FROM requests WHERE type = ? AND tmdb_id = ? LIMIT 1').get(m.media_type, m.tmdb_id) as { title: string } | undefined)?.title ?? cache.peek<{ title: string }>(`seerr:title:${m.media_type}:${m.tmdb_id}`)?.title;
  if (!title) return { data: { users: [], playCount: 0, playCount7Days: 0, playCount30Days: 0 }, data4k: { users: [], playCount: 0, playCount7Days: 0, playCount30Days: 0 } };
  const col = m.media_type === 'tv' ? 'series' : 'title';
  const plays = db.prepare(`SELECT user_id, user_name, started_at FROM plays WHERE ${col} = ?`).all(title) as { user_id: string | null; user_name: string | null; started_at: number }[];
  const now = Date.now();
  const users = [...new Map(plays.filter((p) => p.user_id).map((p) => [p.user_id!, p.user_name ?? 'Someone'])).entries()].map(([id, name]) => userJson(userForSf(id, name)));
  return {
    data: { users, playCount: plays.length, playCount7Days: plays.filter((p) => now - p.started_at < 7 * 86_400_000).length, playCount30Days: plays.filter((p) => now - p.started_at < 30 * 86_400_000).length },
    data4k: { users: [], playCount: 0, playCount7Days: 0, playCount30Days: 0 },
  };
}

/* ----------------------------------- issues ---------------------------------- */

const ISSUE_TYPE: Record<IssueKind, number> = { video: 1, audio: 2, subtitles: 3, missing: 4, other: 4 };
const ISSUE_KIND: Record<number, IssueKind> = { 1: 'video', 2: 'audio', 3: 'subtitles', 4: 'other' };
const reporter = (req: SeerrReq) => ({ id: req.su!.row.sf_id, name: req.su!.row.display_name, isAdmin: hasPerm(req.su!.perms, P.MANAGE_ISSUES) });

function commentJson(c: IssueCommentRow) {
  return { id: c.id, message: c.message, createdAt: iso(c.at), updatedAt: iso(c.at), user: userJson(userForSf(c.user_id, c.user_name)) };
}

function issueJson(i: IssueRow, withComments = true) {
  const media = mediaInfo(i.type, i.tmdb_id, { force: true, withRequests: false });
  const comments = issueComments(i.id);
  // Seerr keeps the first message as the first comment.
  const first = { id: -i.id, message: i.message, createdAt: iso(i.created_at), updatedAt: iso(i.created_at), user: userJson(userForSf(i.user_id, i.user_name)) };
  const resolver = i.resolved_by ? allUsers().find((u) => u.display_name === i.resolved_by) : undefined;
  return {
    id: i.id,
    issueType: ISSUE_TYPE[i.kind],
    status: i.status === 'open' ? 1 : 2,
    problemSeason: i.season ?? 0,
    problemEpisode: i.episode ?? 0,
    createdAt: iso(i.created_at),
    updatedAt: iso(i.updated_at),
    media,
    createdBy: userJson(userForSf(i.user_id, i.user_name)),
    modifiedBy: resolver ? userJson(resolver) : null,
    comments: withComments ? [first, ...comments.map(commentJson)] : undefined,
    title: i.title,
  };
}

r.get('/issue', need([P.MANAGE_ISSUES, P.VIEW_ISSUES, P.CREATE_ISSUES], 'or'), h((req) => {
  const { take, skip, page } = paging(req);
  const conds: string[] = [];
  const args: (string | number)[] = [];
  if (req.query.filter === 'open' || req.query.filter === 'resolved') {
    conds.push('status = ?');
    args.push(String(req.query.filter));
  }
  const by = Number(req.query.requestedBy) || undefined;
  if (!hasPerm(req.su!.perms, [P.MANAGE_ISSUES, P.VIEW_ISSUES], 'or')) {
    if (by && by !== req.su!.row.id) throw new HttpError(403, 'You do not have permission to view issues reported by other users');
    conds.push('user_id = ?');
    args.push(req.su!.row.sf_id);
  } else if (by) {
    conds.push('user_id = ?');
    args.push(userById(by)?.sf_id ?? '-');
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM issues ${where}`).get(...args) as { n: number }).n;
  const order = req.query.sort === 'modified' ? 'updated_at' : 'created_at';
  const rows = db.prepare(`SELECT * FROM issues ${where} ORDER BY ${order} DESC LIMIT ? OFFSET ?`).all(...args, take, skip) as unknown as IssueRow[];
  return { pageInfo: page(total), results: rows.map((i) => issueJson(i, false)) };
}));

r.get('/issue/count', need([P.MANAGE_ISSUES, P.VIEW_ISSUES], 'or'), h(() => {
  const rows = db.prepare('SELECT kind, status FROM issues').all() as { kind: IssueKind; status: string }[];
  const by = (f: (x: { kind: IssueKind; status: string }) => boolean) => rows.filter(f).length;
  return {
    total: rows.length,
    video: by((x) => x.kind === 'video'),
    audio: by((x) => x.kind === 'audio'),
    subtitles: by((x) => x.kind === 'subtitles'),
    others: by((x) => x.kind === 'other' || x.kind === 'missing'),
    open: by((x) => x.status === 'open'),
    closed: by((x) => x.status === 'resolved'),
  };
}));

r.post('/issue', need([P.MANAGE_ISSUES, P.CREATE_ISSUES], 'or'), h(async (req) => {
  const b = z.object({ issueType: z.coerce.number().int().min(1).max(4), message: z.string().max(2000), mediaId: z.coerce.number().int().positive(), problemSeason: z.coerce.number().int().min(0).optional(), problemEpisode: z.coerce.number().int().min(0).optional() }).passthrough().safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid issue');
  const m = mediaById(b.data.mediaId);
  if (!m) throw new HttpError(404, 'Media does not exist.');
  const t = await titleOf(m.media_type, m.tmdb_id);
  const out = createIssue(reporter(req), {
    type: m.media_type,
    tmdbId: m.tmdb_id,
    title: t.title,
    poster: t.poster,
    season: b.data.problemSeason || undefined,
    episode: b.data.problemEpisode || undefined,
    kind: ISSUE_KIND[b.data.issueType]!,
    message: b.data.message || 'Reported through an app using the Seerr API.',
  });
  return issueJson(issueRow(out.id)!);
}));

const getIssueRow = (req: SeerrReq) => {
  const i = issueRow(int(req.params.issueId, 'issue'));
  if (!i || !mayViewIssue(i, reporter(req)) && !hasPerm(req.su!.perms, P.VIEW_ISSUES)) throw new HttpError(404, 'Issue not found.');
  return i;
};

r.get('/issue/:issueId', need([P.MANAGE_ISSUES, P.VIEW_ISSUES, P.CREATE_ISSUES], 'or'), h((req) => issueJson(getIssueRow(req))));
r.delete('/issue/:issueId', need([P.MANAGE_ISSUES, P.CREATE_ISSUES], 'or'), h((req) => {
  const i = getIssueRow(req);
  if (!hasPerm(req.su!.perms, P.MANAGE_ISSUES) && !(i.user_id === req.su!.row.sf_id && issueComments(i.id).length === 0)) throw new HttpError(401, 'You do not have permission to delete this issue.');
  removeIssue(i.id);
  return undefined;
}));
r.post('/issue/:issueId/comment', need([P.MANAGE_ISSUES, P.CREATE_ISSUES], 'or'), h((req) => {
  const i = getIssueRow(req);
  const message = typeof req.body?.message === 'string' ? req.body.message : '';
  issueComment(i.id, reporter(req), message);
  return issueJson(issueRow(i.id)!);
}));
r.post('/issue/:issueId/:status', need([P.MANAGE_ISSUES, P.CREATE_ISSUES], 'or'), h((req) => {
  const i = getIssueRow(req);
  const status = String(req.params.status);
  if (status !== 'open' && status !== 'resolved') throw new HttpError(400, 'Bad status');
  setIssueStatus(i.id, reporter(req), status);
  return issueJson(issueRow(i.id)!);
}));

r.get('/issueComment/:commentId', need([P.MANAGE_ISSUES, P.VIEW_ISSUES, P.CREATE_ISSUES], 'or'), h((req) => {
  const c = getComment(int(req.params.commentId, 'comment'), reporter(req));
  return { ...commentJson(c), issue: issueJson(c.issue, false) };
}));
r.put('/issueComment/:commentId', need([P.MANAGE_ISSUES, P.CREATE_ISSUES], 'or'), h((req) => {
  const c = editComment(int(req.params.commentId, 'comment'), reporter(req), typeof req.body?.message === 'string' ? req.body.message : '');
  return commentJson(c);
}));
r.delete('/issueComment/:commentId', need([P.MANAGE_ISSUES, P.CREATE_ISSUES], 'or'), h((req) => {
  deleteComment(int(req.params.commentId, 'comment'), reporter(req));
  return undefined;
}));

/* --------------------------------- blocklist --------------------------------- */

function blockJson(b: { type: Kind; tmdbId: number; title: string; at?: number; by?: string }) {
  const by = b.by ? userBySf(b.by) : undefined;
  return { id: numericId('block', `${b.type}:${b.tmdbId}`), mediaType: b.type, tmdbId: b.tmdbId, title: b.title, createdAt: iso(b.at ?? Date.now()), user: by ? userJson(by) : null, blocklistedTags: null, media: mediaInfo(b.type, b.tmdbId, { withRequests: false }) ?? null };
}

const blockRouter = Router();
blockRouter.get('/', need([P.MANAGE_BLOCKLIST, P.VIEW_BLOCKLIST], 'or'), h((req) => {
  const { take, skip, page } = paging(req, 25);
  const q = String(req.query.search ?? '').toLowerCase();
  const list = requestSettings().blocklist.filter((b) => !q || b.title.toLowerCase().includes(q)).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  return { pageInfo: page(list.length), results: list.slice(skip, skip + take).map(blockJson) };
}));
blockRouter.post('/', need(P.MANAGE_BLOCKLIST), h(async (req) => {
  const b = z.object({ tmdbId: z.coerce.number().int().positive(), mediaType: z.enum(['movie', 'tv']), title: z.string().max(200).optional() }).passthrough().safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, 'Invalid title');
  if (requestSettings().blocklist.some((x) => x.type === b.data.mediaType && x.tmdbId === b.data.tmdbId)) throw new HttpError(412, 'Item already blocklisted');
  const title = b.data.title ?? (await titleOf(b.data.mediaType, b.data.tmdbId)).title;
  setBlocked({ type: b.data.mediaType, tmdbId: b.data.tmdbId, title, by: req.su!.row.sf_id }, true);
  audit({ userId: req.su!.row.sf_id, userName: req.su!.row.display_name, ip: req.ip }, `[requests] ${title} hidden from requests through the Seerr API`);
  return undefined;
}, 201));
blockRouter.post('/collection/:collectionId', need(P.MANAGE_BLOCKLIST), h(async (req) => {
  if (!tmdbReady()) throw new HttpError(503, 'Blocking a collection needs a TMDB key in StreamForge.');
  const c = await tmdb<{ parts: { id: number; title: string }[] }>(`/collection/${int(req.params.collectionId, 'collection')}`).catch(() => {
    throw new HttpError(404, 'Collection not found.');
  });
  for (const p of c.parts) setBlocked({ type: 'movie', tmdbId: p.id, title: p.title, by: req.su!.row.sf_id }, true);
  return undefined;
}, 201));
blockRouter.delete('/collection/:collectionId', need(P.MANAGE_BLOCKLIST), h(async (req) => {
  if (!tmdbReady()) throw new HttpError(503, 'This needs a TMDB key in StreamForge.');
  const c = await tmdb<{ parts: { id: number; title: string }[] }>(`/collection/${int(req.params.collectionId, 'collection')}`).catch(() => {
    throw new HttpError(404, 'Collection not found.');
  });
  for (const p of c.parts) setBlocked({ type: 'movie', tmdbId: p.id, title: p.title }, false);
  return undefined;
}));
const findBlocked = (req: SeerrReq) => {
  const id = int(req.params.tmdbId, 'TMDB id');
  const type = req.query.mediaType === 'movie' || req.query.mediaType === 'tv' ? req.query.mediaType : undefined;
  const b = requestSettings().blocklist.find((x) => x.tmdbId === id && (!type || x.type === type));
  if (!b) throw new HttpError(404, 'Blocklist item not found.');
  return b;
};
blockRouter.get('/:tmdbId', need([P.MANAGE_BLOCKLIST, P.VIEW_BLOCKLIST], 'or'), h((req) => blockJson(findBlocked(req))));
blockRouter.delete('/:tmdbId', need(P.MANAGE_BLOCKLIST), h((req) => {
  const b = findBlocked(req);
  setBlocked(b, false);
  return undefined;
}));
r.use('/blocklist', blockRouter);
r.use('/blacklist', blockRouter);

/* --------------------------------- watchlist --------------------------------- */

const watchJson = (req: SeerrReq, i: { type: Kind; tmdbId: number; title: string; addedAt?: string }) => ({
  id: numericId('watch', `${req.su!.row.id}:${i.type}:${i.tmdbId}`),
  ratingKey: `${i.type}:${i.tmdbId}`,
  tmdbId: i.tmdbId,
  mediaType: i.type,
  title: i.title,
  createdAt: i.addedAt ?? iso(Date.now()),
  updatedAt: i.addedAt ?? iso(Date.now()),
  requestedBy: userJson(req.su!.row),
  media: mediaInfo(i.type, i.tmdbId, { withRequests: false }) ?? null,
});

r.post('/watchlist', need(), h(async (req) => {
  const b = z.object({ tmdbId: z.coerce.number().int().positive(), mediaType: z.enum(['movie', 'tv']), title: z.string().max(200).optional() }).passthrough().safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, 'Invalid title');
  const title = b.data.title || (await titleOf(b.data.mediaType, b.data.tmdbId)).title;
  const out = await addToWatchlist(req.su!.requester, { type: b.data.mediaType, tmdbId: b.data.tmdbId, title });
  if (!out.added) throw new HttpError(409, 'Item already on the watchlist.');
  return watchJson(req, { type: b.data.mediaType, tmdbId: b.data.tmdbId, title });
}, 201));
r.delete('/watchlist/:tmdbId', need(), h((req) => {
  const id = int(req.params.tmdbId, 'TMDB id');
  const items = listWatchlist(req.su!.row.sf_id).filter((i) => i.tmdbId === id && (!req.query.mediaType || i.type === req.query.mediaType));
  if (!items.length) throw new HttpError(404, 'Watchlist item not found.');
  for (const i of items) removeFromWatchlist(req.su!.row.sf_id, i.type, i.tmdbId);
  return undefined;
}));
export { watchJson };

/* ---------------------------------- service ---------------------------------- */

function serverSummary(kind: 'radarr' | 'sonarr', inst: { id: string; name: string }, defaults?: { profileId?: number; rootFolder?: string }) {
  const routing = requestSettings().routing;
  const fourId = kind === 'radarr' ? routing.radarr4k : routing.sonarr4k;
  const defId = (kind === 'radarr' ? routing.radarr : routing.sonarr) || arrInstances(kind)[0]?.id;
  return {
    id: numericId(kind, inst.id),
    name: inst.name,
    is4k: inst.id === fourId,
    isDefault: inst.id === defId || inst.id === fourId,
    activeDirectory: defaults?.rootFolder ?? '',
    activeProfileId: defaults?.profileId ?? 0,
    activeAnimeProfileId: null,
    activeAnimeDirectory: null,
    activeLanguageProfileId: null,
    activeAnimeLanguageProfileId: null,
    activeTags: [],
    activeAnimeTags: [],
  };
}

for (const kind of ['radarr', 'sonarr'] as const) {
  const type: Kind = kind === 'radarr' ? 'movie' : 'tv';
  r.get(`/service/${kind}`, need(), h(async () =>
    Promise.all(
      arrInstances(kind).map(async (i) => {
        const o = await requestOptions(type, false, i.id).catch(() => undefined);
        return serverSummary(kind, i, o?.defaults);
      }),
    ),
  ));
  r.get(`/service/${kind}/:id`, need(), h(async (req) => {
    const id = Number(req.params.id);
    const inst = Number.isInteger(id) ? instanceForServerId(kind, id) : undefined;
    if (!inst) throw new HttpError(404, `${kind === 'radarr' ? 'Radarr' : 'Sonarr'} server with ID ${req.params.id} not found`);
    const [o, tags] = await Promise.all([requestOptions(type, false, inst.id), inst.client.get<{ id: number; label: string }[]>('/api/v3/tag').catch(() => [])]);
    return {
      server: serverSummary(kind, inst, o.defaults),
      profiles: o.profiles.map((p) => ({ id: p.id, name: p.name })),
      rootFolders: o.roots.map((rf, n) => ({ id: n + 1, freeSpace: rf.freeSpace ?? 0, path: rf.path, totalSpace: (rf as { totalSpace?: number }).totalSpace ?? 0 })),
      ...(kind === 'sonarr' ? { languageProfiles: null } : {}),
      tags,
    };
  }));
}
r.get('/service/sonarr/lookup/:tmdbId', need(), h(async (req) => {
  const inst = routedInstance('sonarr', false);
  if (!inst) throw new HttpError(404, 'No default Sonarr server.');
  return inst.client.get(`/api/v3/series/lookup`, { term: `tmdb:${int(req.params.tmdbId, 'TMDB id')}` });
}));

/* -------------------------------- override rules -------------------------------- */

const csv = (s?: string | null) => (s ? s.split(/[,|]/).map((x) => x.trim()).filter(Boolean) : []);
const englishLanguage = (code: string) => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
};

async function tmdbGenreNames(type: Kind, ids: string[]) {
  if (!ids.length || !tmdbReady()) return ids;
  const g = await cache.get(`seerr:genres:${type}:en`, 24 * 3600_000, () => tmdb<{ genres: { id: number; name: string }[] }>(`/genre/${type}/list`, { language: 'en-US' })).catch(() => ({ genres: [] }));
  return ids.map((id) => g.genres.find((x) => String(x.id) === id)?.name ?? id);
}
async function keywordNames(ids: string[]) {
  if (!tmdbReady()) return [];
  const out = await Promise.all(ids.map((id) => cache.get(`seerr:kw:${id}`, 24 * 3600_000, () => tmdb<{ name: string }>(`/keyword/${Number(id)}`)).then((k) => k.name).catch(() => undefined)));
  return out.filter((x): x is string => !!x);
}
async function tagLabels(kind: 'radarr' | 'sonarr', instanceId: string | undefined, ids: string[]) {
  const inst = instanceId ? arrInstances(kind).find((i) => i.id === instanceId) : routedInstance(kind, false);
  if (!ids.length || !inst) return [];
  const tags = await inst.client.get<{ id: number; label: string }[]>('/api/v3/tag').catch(() => []);
  return ids.map((id) => tags.find((t) => String(t.id) === id)?.label).filter((x): x is string => !!x);
}

const ruleBody = z
  .object({
    users: z.string().max(1000).optional().nullable(),
    genre: z.string().max(1000).optional().nullable(),
    language: z.string().max(500).optional().nullable(),
    keywords: z.string().max(1000).optional().nullable(),
    profileId: z.coerce.number().int().positive().optional().nullable(),
    rootFolder: z.string().max(500).optional().nullable(),
    tags: z.string().max(500).optional().nullable(),
    radarrServiceId: z.coerce.number().int().min(0).optional().nullable(),
    sonarrServiceId: z.coerce.number().int().min(0).optional().nullable(),
  })
  .passthrough();

/** A Seerr override rule as a StreamForge routing rule (names, not ids), keeping the original. */
async function toRule(b: z.infer<typeof ruleBody>, id: string): Promise<RouteRule> {
  const type: RouteRule['type'] = b.radarrServiceId !== undefined && b.radarrServiceId !== null ? 'movie' : b.sonarrServiceId !== undefined && b.sonarrServiceId !== null ? 'tv' : 'any';
  const kind = type === 'tv' ? 'sonarr' : 'radarr';
  const inst = type === 'movie' ? instanceForServerId('radarr', b.radarrServiceId!) : type === 'tv' ? instanceForServerId('sonarr', b.sonarrServiceId!) : undefined;
  const genres = type === 'any' ? [...new Set([...(await tmdbGenreNames('movie', csv(b.genre))), ...(await tmdbGenreNames('tv', csv(b.genre)))])] : await tmdbGenreNames(type, csv(b.genre));
  const users = csv(b.users).map((n) => userById(Number(n))?.sf_id).filter((x): x is string => !!x);
  const seerr = Object.fromEntries(Object.entries({ users: b.users, genre: b.genre, language: b.language, keywords: b.keywords, profileId: b.profileId, rootFolder: b.rootFolder, tags: b.tags, radarrServiceId: b.radarrServiceId, sonarrServiceId: b.sonarrServiceId }).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  return {
    id,
    name: `Seerr rule ${numericId('rule', id)}`,
    type,
    genres,
    keywords: await keywordNames(csv(b.keywords)),
    languages: csv(b.language).map(englishLanguage),
    users,
    target: { instance: inst?.id, profileId: b.profileId ?? undefined, rootFolder: b.rootFolder ?? undefined, tags: (await tagLabels(kind, inst?.id, csv(b.tags))) || undefined },
    seerr,
  };
}

function ruleJson(rule: RouteRule) {
  const s = rule.seerr ?? {};
  const kind = rule.type === 'tv' ? 'sonarr' : 'radarr';
  const now = iso(Date.now());
  return {
    id: numericId('rule', rule.id),
    radarrServiceId: (s.radarrServiceId as number | undefined) ?? (rule.type === 'movie' && rule.target.instance ? serverIdOf('radarr', rule.target.instance) : null),
    sonarrServiceId: (s.sonarrServiceId as number | undefined) ?? (rule.type === 'tv' && rule.target.instance ? serverIdOf('sonarr', rule.target.instance) : null),
    users: (s.users as string | undefined) ?? (rule.users?.length ? rule.users.map((u) => userBySf(u)?.id).filter(Boolean).join(',') : null),
    genre: (s.genre as string | undefined) ?? null,
    language: (s.language as string | undefined) ?? null,
    keywords: (s.keywords as string | undefined) ?? null,
    profileId: rule.target.profileId ?? null,
    rootFolder: rule.target.rootFolder ?? null,
    tags: (s.tags as string | undefined) ?? null,
    createdAt: now,
    updatedAt: now,
    // StreamForge extras: its own name for the rule, and what it matches by name.
    name: rule.name,
    genreNames: rule.genres,
    keywordNames: rule.keywords,
    languageNames: rule.languages,
    tagNames: rule.target.tags ?? [],
    kind,
  };
}

const ruleById = (id: number) => requestSettings().rules.find((x) => numericId('rule', x.id) === id);

r.get('/overrideRule', need(P.ADMIN), h(() => requestSettings().rules.map(ruleJson)));
r.post('/overrideRule', need(P.ADMIN), h(async (req) => {
  const b = ruleBody.safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid rule');
  const id = `seerr-${Date.now().toString(36)}`;
  const rule = await toRule(b.data, id);
  updateRequestSettings({ rules: [...requestSettings().rules, rule] });
  audit({ userId: req.su!.row.sf_id, userName: req.su!.row.display_name, ip: req.ip }, '[requests] routing rule added through the Seerr API');
  return ruleJson(rule);
}));
r.put('/overrideRule/:ruleId', need(P.ADMIN), h(async (req) => {
  const cur = ruleById(int(req.params.ruleId, 'rule'));
  if (!cur) throw new HttpError(404, 'Override Rule not found.');
  const b = ruleBody.safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid rule');
  const rule = { ...(await toRule(b.data, cur.id)), name: cur.name };
  updateRequestSettings({ rules: requestSettings().rules.map((x) => (x.id === cur.id ? rule : x)) });
  return ruleJson(rule);
}));
r.delete('/overrideRule/:ruleId', need(P.ADMIN), h((req) => {
  const cur = ruleById(int(req.params.ruleId, 'rule'));
  if (!cur) throw new HttpError(404, 'Override Rule not found.');
  updateRequestSettings({ rules: requestSettings().rules.filter((x) => x.id !== cur.id) });
  return ruleJson(cur);
}));
r.post('/overrideRule/advancedRequest', need([P.REQUEST_ADVANCED, P.MANAGE_REQUESTS], 'or'), h(async (req) => {
  const b = z.object({ mediaType: z.enum(['movie', 'tv']), tmdbId: z.coerce.number().int().positive(), is4k: z.boolean().optional(), requestUser: z.coerce.number().int().optional(), requestId: z.coerce.number().int().optional() }).passthrough().safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(404, 'Media not found');
  let user = req.su!.row;
  if (b.data.requestUser && b.data.requestUser !== user.id) {
    if (!hasPerm(req.su!.perms, [P.MANAGE_USERS, P.MANAGE_REQUESTS], 'or')) throw new HttpError(403, 'You do not have permission to modify the request user.');
    user = userById(b.data.requestUser) ?? user;
  }
  const rule = await ruleFor(b.data.mediaType, b.data.tmdbId, !!b.data.is4k, user.sf_id).catch(() => undefined);
  if (!rule) return { rootFolder: null, profileId: null, tags: null };
  const kind = b.data.mediaType === 'movie' ? 'radarr' : 'sonarr';
  const inst = rule.target.instance ? arrInstances(kind).find((i) => i.id === rule.target.instance) : routedInstance(kind, !!b.data.is4k);
  const tags = rule.target.tags?.length && inst ? (await inst.client.get<{ id: number; label: string }[]>('/api/v3/tag').catch(() => [])).filter((t) => rule.target.tags!.includes(t.label)).map((t) => t.id) : null;
  return { rootFolder: rule.target.rootFolder ?? null, profileId: rule.target.profileId ?? null, tags };
}));

export { kindOf };
