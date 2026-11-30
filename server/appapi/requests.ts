import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../lib/audit.js';
import { cache } from '../lib/cache.js';
import { db } from '../lib/db.js';
import { HttpError } from '../lib/handle.js';
import { recentlyAdded, titleStatuses } from '../services/discover.js';
import { comment, createIssue, issueComments, issueRow, mayViewIssue, removeIssue, setStatus, type IssueKind, type IssueRow } from '../services/issues.js';
import { arrInstances, instanceAddress, type ArrKind } from '../services/instances.js';
import { approve, cancel, changeRequestChoices, createRequest, decline, deleteRequest, editRequest, lookupTitle, ownRequestsOn, quotaFor, requestOptions, requestRow, requestRows, requestSettings } from '../services/requests.js';
import { tmdb, tmdbReady } from '../services/tmdb.js';
import { addToWatchlist, listWatchlist, removeFromWatchlist } from '../services/watchlist.js';
import { asRequester, Flag, idParam, isAdmin, pages, personById, personFor, personOut, run, signedIn, when, type AppReq } from './base.js';
import { allTitles, askOut, noteArrival, numberTitle, serverByNumber, serverNumber, State, titleById, titleInfo, type Kind, type Standing } from './titles.js';

/*
 * Asking for titles, problem reports, watchlists and what arrived lately.
 * All of it is StreamForge's own requests, reports and watchlists, so
 * approvals, quotas, routing rules and notifications work as usual.
 */

export const requestRoutes = Router();
const r = requestRoutes;
r.use(['/request', '/issue', '/watchlist', '/media', '/service', '/user'], signedIn());

const mine = (req: AppReq) => req.who!.person.sf_id;
const asked = (req: AppReq) => {
  if (!ownRequestsOn()) throw new HttpError(503, 'StreamForge’s own requests are off (Settings → Services → Requests).');
};

/** A title's name for reports: TMDB if there's a key, otherwise Sonarr/Radarr. */
async function nameOf(type: Kind, tmdbId: number) {
  return cache.get(`appapi:name:${type}:${tmdbId}`, 24 * 3600_000, async () => {
    if (tmdbReady()) {
      const d = await tmdb<{ title?: string; name?: string; poster_path?: string }>(`/${type}/${tmdbId}`).catch(() => undefined);
      if (d) return { title: d.title ?? d.name ?? `#${tmdbId}`, poster: d.poster_path ? `https://image.tmdb.org/t/p/w342${d.poster_path}` : undefined };
    }
    const l = await lookupTitle(type, tmdbId).catch(() => undefined);
    return { title: l?.title ?? `#${tmdbId}`, poster: l?.poster };
  });
}

/* --------------------------------- requests -------------------------------- */

const LIST_FILTER: Record<string, string[]> = {
  pending: ['pending'],
  approved: ['approved'],
  processing: ['approved'],
  unavailable: ['pending', 'approved'],
  failed: ['failed'],
  available: ['available'],
  completed: ['available'],
};

r.get('/request', run((req) => {
  const { take, skip, info } = pages(req);
  const statuses = LIST_FILTER[String(req.query.filter)] ?? ['pending', 'approved', 'declined', 'failed', 'available'];
  const where = [`status IN (${statuses.map(() => '?').join(', ')})`];
  const args: (string | number)[] = [...statuses];
  // People see their own requests; admins see everyone's (or one person's).
  const by = Number(req.query.requestedBy) || undefined;
  if (!isAdmin(req)) {
    where.push('user_id = ?');
    args.push(mine(req));
  } else if (by) {
    where.push('user_id = ?');
    args.push(personById(by)?.sf_id ?? '-');
  }
  if (req.query.mediaType === 'movie' || req.query.mediaType === 'tv') {
    where.push('type = ?');
    args.push(req.query.mediaType);
  }
  const w = `WHERE ${where.join(' AND ')}`;
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM requests ${w}`).get(...args) as { n: number }).n;
  const order = req.query.sort === 'modified' ? 'COALESCE(decided_at, available_at, created_at)' : 'created_at';
  const dir = req.query.sortDirection === 'asc' ? 'ASC' : 'DESC';
  return { pageInfo: info(total), results: requestRows(`${w} ORDER BY ${order} ${dir}, id ${dir} LIMIT ? OFFSET ?`, ...args, take, skip).map((x) => askOut(x)) };
}));

r.get('/request/count', run((req) => {
  const rows = (isAdmin(req) ? db.prepare('SELECT type, status FROM requests').all() : db.prepare('SELECT type, status FROM requests WHERE user_id = ?').all(mine(req))) as { type: string; status: string }[];
  const n = (f: (x: { type: string; status: string }) => boolean) => rows.filter(f).length;
  return { total: rows.length, movie: n((x) => x.type === 'movie'), tv: n((x) => x.type === 'tv'), pending: n((x) => x.status === 'pending'), approved: n((x) => x.status === 'approved'), declined: n((x) => x.status === 'declined'), processing: n((x) => x.status === 'approved'), available: n((x) => x.status === 'available'), completed: n((x) => x.status === 'available') };
}));

const askBody = z
  .object({
    mediaType: z.enum(['movie', 'tv']).optional(),
    mediaId: z.coerce.number().int().positive().optional(),
    tvdbId: z.coerce.number().int().positive().optional().nullable(),
    seasons: z.union([z.array(z.coerce.number().int().min(0)).max(200), z.literal('all')]).optional(),
    is4k: z.boolean().optional(),
    serverId: z.coerce.number().int().min(0).optional().nullable(),
    profileId: z.coerce.number().int().positive().optional().nullable(),
    rootFolder: z.string().max(500).optional().nullable(),
    userId: z.coerce.number().int().positive().optional().nullable(),
  })
  .passthrough();

/** Instance, quality and folder picked in the app, as StreamForge choices. */
function picked(type: Kind, b: z.infer<typeof askBody>) {
  const kind = type === 'movie' ? 'radarr' : 'sonarr';
  const inst = b.serverId !== undefined && b.serverId !== null ? serverByNumber(kind, b.serverId) : undefined;
  if (b.serverId !== undefined && b.serverId !== null && !inst) throw new HttpError(400, 'Unknown server.');
  const c = { instance: inst?.id, profileId: b.profileId ?? undefined, rootFolder: b.rootFolder ?? undefined };
  return c.instance || c.profileId || c.rootFolder ? c : undefined;
}

r.post('/request', run(async (req) => {
  asked(req);
  const b = askBody.safeParse(req.body ?? {});
  if (!b.success || !b.data.mediaType || !b.data.mediaId) throw new HttpError(400, 'Say what to request (mediaType and mediaId).');
  // Admins can ask on someone else's behalf.
  let who = req.who!.requester;
  if (b.data.userId && b.data.userId !== req.who!.person.id) {
    if (!isAdmin(req)) throw new HttpError(403, 'Only admins can request for someone else.');
    const p = personById(b.data.userId);
    if (!p) throw new HttpError(404, 'Person not found.');
    who = asRequester(p);
  }
  if (!(req.who!.flags & (Flag.asks | Flag.owner))) throw new HttpError(403, 'Your account can’t make requests.');
  const out = await createRequest(who, {
    type: b.data.mediaType,
    tmdbId: b.data.mediaId,
    tvdbId: b.data.tvdbId ?? undefined,
    seasons: Array.isArray(b.data.seasons) ? b.data.seasons.filter((n) => n > 0) : undefined,
    is4k: b.data.is4k,
    choices: picked(b.data.mediaType, b.data),
  }).catch((err: Error) => {
    // Apps show 403 for "over quota".
    if (err instanceof HttpError && err.code === 'quota') throw new HttpError(403, err.message);
    throw err;
  });
  audit({ userId: mine(req), userName: req.who!.person.name, ip: req.ip }, `[requests] requested ${b.data.mediaType} ${b.data.mediaId} from an app`);
  return askOut(requestRow(out.requestId)!);
}, true));

const oneAsk = (req: AppReq) => {
  const row = requestRow(idParam(req.params.id, 'request'));
  if (!row || (row.user_id !== mine(req) && !isAdmin(req))) throw new HttpError(404, 'Request not found.');
  return row;
};

r.get('/request/:id', run((req) => askOut(oneAsk(req))));

r.put('/request/:id', run(async (req) => {
  const row = oneAsk(req);
  const b = askBody.safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, 'Invalid change.');
  if (Array.isArray(b.data.seasons) && row.type === 'tv') await editRequest(row.id, req.who!.requester, { seasons: b.data.seasons.filter((n) => n > 0) });
  const c = picked(row.type, b.data);
  if (c) {
    if (!isAdmin(req) && !(req.who!.flags & Flag.picksQuality)) throw new HttpError(403, 'You can’t change the server or quality.');
    await changeRequestChoices(row.id, c);
  }
  return askOut(requestRow(row.id)!);
}));

r.delete('/request/:id', run((req) => {
  const row = oneAsk(req);
  if (isAdmin(req)) deleteRequest(row.id);
  else cancel(row.id, req.who!.requester);
  return undefined;
}));

r.post('/request/:id/:action', run(async (req) => {
  if (!isAdmin(req)) throw new HttpError(403, 'Only admins approve or decline requests.');
  const row = oneAsk(req);
  const action = String(req.params.action);
  if (action === 'approve') await approve(row.id, { name: req.who!.person.name });
  else if (action === 'decline') await decline(row.id, req.who!.person.name, typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 300) : undefined);
  else throw new HttpError(400, 'Approve or decline.');
  audit({ userId: mine(req), userName: req.who!.person.name, ip: req.ip }, `[requests] request #${row.id} ${action}d from an app`);
  return askOut(requestRow(row.id)!);
}));

r.get('/user/:id/quota', run((req) => {
  const p = personById(idParam(req.params.id, 'person'));
  if (!p) throw new HttpError(404, 'Person not found.');
  if (p.id !== req.who!.person.id && !isAdmin(req)) throw new HttpError(403, 'You can only see your own limits.');
  const q = quotaFor(asRequester(p));
  const part = (x: { used: number; limit: number }) => (x.limit ? { days: q.days, limit: x.limit, used: x.used, remaining: Math.max(0, x.limit - x.used), restricted: x.used >= x.limit } : { used: x.used, restricted: false });
  return { movie: part(q.movies), tv: part(q.seasons) };
}));

/* -------------------------- Sonarr / Radarr servers -------------------------- */

function serverSummary(kind: ArrKind, inst: { id: string; name: string }, defaults?: { profileId?: number; rootFolder?: string }) {
  const routing = requestSettings().routing;
  const uhd = inst.id === (kind === 'radarr' ? routing.radarr4k : routing.sonarr4k);
  return { id: serverNumber(kind, inst.id), name: inst.name, is4k: uhd, isDefault: uhd || inst.id === ((kind === 'radarr' ? routing.radarr : routing.sonarr) || arrInstances(kind)[0]?.id), activeProfileId: defaults?.profileId ?? null, activeDirectory: defaults?.rootFolder ?? null };
}

for (const kind of ['radarr', 'sonarr'] as const) {
  const type: Kind = kind === 'radarr' ? 'movie' : 'tv';
  r.get(`/service/${kind}`, run(async () => Promise.all(arrInstances(kind).map(async (i) => serverSummary(kind, i, (await requestOptions(type, false, i.id).catch(() => undefined))?.defaults)))));
  r.get(`/service/${kind}/:n`, run(async (req) => {
    const inst = serverByNumber(kind, Number(req.params.n));
    if (!inst) throw new HttpError(404, 'Server not found.');
    const [o, tags] = await Promise.all([requestOptions(type, false, inst.id), inst.client.get<{ id: number; label: string }[]>('/api/v3/tag').catch(() => [])]);
    return {
      server: serverSummary(kind, inst, o.defaults),
      profiles: o.profiles.map((p) => ({ id: p.id, name: p.name })),
      rootFolders: o.roots.map((f, n) => ({ id: n + 1, path: f.path, freeSpace: f.freeSpace ?? 0 })),
      tags,
    };
  }));
  /*
   * Admins only: where each instance is, so an app's server plugin can read
   * the download queue and calendar from Sonarr/Radarr itself.
   */
  r.get(`/settings/${kind}`, signedIn(true), run(() =>
    arrInstances(kind).map((i) => {
      const a = instanceAddress(i.id);
      let u: URL | undefined;
      try {
        u = a ? new URL(a.url) : undefined;
      } catch {
        u = undefined;
      }
      return { ...serverSummary(kind, i), hostname: u?.hostname ?? '', port: Number(u?.port) || (u?.protocol === 'https:' ? 443 : 80), useSsl: u?.protocol === 'https:', baseUrl: u?.pathname.replace(/\/+$/, '') ?? '', apiKey: a?.apiKey ?? '', externalUrl: a?.publicUrl ?? '' };
    }),
  ));
}
r.get('/service/sonarr/lookup/:tmdbId', run(async (req) => {
  const inst = arrInstances('sonarr')[0];
  if (!inst) throw new HttpError(404, 'Sonarr isn’t connected.');
  return inst.client.get('/api/v3/series/lookup', { term: `tmdb:${idParam(req.params.tmdbId, 'TMDB id')}` });
}));

/* ---------------------------- recently added (media) ---------------------------- */

r.get('/media', run(async (req) => {
  // What's arrived lately gets a number and an arrival time; requested titles have one already.
  await cache.get('appapi:arrivals', 5 * 60_000, async () => {
    for (const i of await recentlyAdded().catch(() => [])) noteArrival(numberTitle(i.type, i.tmdbId), i.addedAt ?? Date.now());
    for (const x of db.prepare('SELECT DISTINCT type, tmdb_id FROM requests').all() as { type: Kind; tmdb_id: number }[]) numberTitle(x.type, x.tmdb_id);
    return true;
  });
  const { take, skip, info } = pages(req, 20);
  const marks = await titleStatuses(req.who!.ctx).catch(() => new Map<string, string>());
  const wanted = req.query.filter === 'available' ? [State.here] : req.query.filter === 'partial' ? [State.someHere] : req.query.filter === 'allavailable' ? [State.here, State.someHere] : req.query.filter === 'processing' ? [State.onTheWay] : req.query.filter === 'pending' ? [State.waiting] : undefined;
  const rows = allTitles().sort((a, b) => (req.query.sort === 'mediaAdded' ? (b.arrived_at ?? 0) - (a.arrived_at ?? 0) : b.created_at - a.created_at));
  const all = rows.map((x) => titleInfo(x.type, x.tmdb_id, { standing: (marks.get(`${x.type}:${x.tmdb_id}`) ?? 'none') as Standing, always: true, withAsks: false })!).filter((x) => !wanted || wanted.includes(x.status as never));
  return { pageInfo: info(all.length), results: all.slice(skip, skip + take) };
}));

/* ---------------------------------- problems --------------------------------- */

const KIND_NUMBER: Record<IssueKind, number> = { video: 1, audio: 2, subtitles: 3, missing: 4, other: 4 };
const NUMBER_KIND: Record<number, IssueKind> = { 1: 'video', 2: 'audio', 3: 'subtitles', 4: 'other' };
const reporter = (req: AppReq) => ({ id: mine(req), name: req.who!.person.name, isAdmin: isAdmin(req) });

function problemOut(i: IssueRow, withThread = true) {
  const author = personOut(personFor(i.user_id, i.user_name));
  return {
    id: i.id,
    issueType: KIND_NUMBER[i.kind],
    status: i.status === 'open' ? 1 : 2,
    problemSeason: i.season ?? 0,
    problemEpisode: i.episode ?? 0,
    createdAt: when(i.created_at),
    updatedAt: when(i.updated_at),
    media: titleInfo(i.type, i.tmdb_id, { always: true, withAsks: false }),
    createdBy: author,
    // The first message is the start of the thread.
    comments: withThread ? [{ id: -i.id, message: i.message, createdAt: when(i.created_at), user: author }, ...issueComments(i.id).map((c) => ({ id: c.id, message: c.message, createdAt: when(c.at), user: personOut(personFor(c.user_id, c.user_name)) }))] : undefined,
    title: i.title,
  };
}

r.get('/issue', run((req) => {
  const { take, skip, info } = pages(req);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (req.query.filter === 'open' || req.query.filter === 'resolved') {
    where.push('status = ?');
    args.push(String(req.query.filter));
  }
  if (!isAdmin(req)) {
    where.push('user_id = ?');
    args.push(mine(req));
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM issues ${w}`).get(...args) as { n: number }).n;
  const rows = db.prepare(`SELECT * FROM issues ${w} ORDER BY ${req.query.sort === 'modified' ? 'updated_at' : 'created_at'} DESC LIMIT ? OFFSET ?`).all(...args, take, skip) as unknown as IssueRow[];
  return { pageInfo: info(total), results: rows.map((i) => problemOut(i, false)) };
}));

r.get('/issue/count', run((req) => {
  const rows = (isAdmin(req) ? db.prepare('SELECT kind, status FROM issues').all() : db.prepare('SELECT kind, status FROM issues WHERE user_id = ?').all(mine(req))) as { kind: IssueKind; status: string }[];
  const n = (f: (x: { kind: IssueKind; status: string }) => boolean) => rows.filter(f).length;
  return { total: rows.length, video: n((x) => x.kind === 'video'), audio: n((x) => x.kind === 'audio'), subtitles: n((x) => x.kind === 'subtitles'), others: n((x) => x.kind === 'other' || x.kind === 'missing'), open: n((x) => x.status === 'open'), closed: n((x) => x.status === 'resolved') };
}));

r.post('/issue', run(async (req) => {
  const b = z.object({ issueType: z.coerce.number().int().min(1).max(4), message: z.string().max(2000).default(''), mediaId: z.coerce.number().int().positive(), problemSeason: z.coerce.number().int().min(0).optional(), problemEpisode: z.coerce.number().int().min(0).optional() }).passthrough().safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, 'Say what’s wrong and with what.');
  const t = titleById(b.data.mediaId);
  if (!t) throw new HttpError(404, 'Title not found.');
  const n = await nameOf(t.type, t.tmdb_id);
  const out = createIssue(reporter(req), { type: t.type, tmdbId: t.tmdb_id, title: n.title, poster: n.poster, season: b.data.problemSeason || undefined, episode: b.data.problemEpisode || undefined, kind: NUMBER_KIND[b.data.issueType]!, message: b.data.message.trim() || 'Reported from an app.' });
  return problemOut(issueRow(out.id)!);
}));

const oneProblem = (req: AppReq) => {
  const i = issueRow(idParam(req.params.id, 'report'));
  if (!i || !mayViewIssue(i, reporter(req))) throw new HttpError(404, 'Report not found.');
  return i;
};
r.get('/issue/:id', run((req) => problemOut(oneProblem(req))));
r.delete('/issue/:id', run((req) => {
  const i = oneProblem(req);
  // The reporter can take back a report nobody has answered yet.
  if (!isAdmin(req) && issueComments(i.id).length) throw new HttpError(403, 'Only an admin can remove a report that has replies.');
  removeIssue(i.id);
  return undefined;
}));
r.post('/issue/:id/comment', run((req) => {
  const i = oneProblem(req);
  comment(i.id, reporter(req), typeof req.body?.message === 'string' ? req.body.message : '');
  return problemOut(issueRow(i.id)!);
}));
r.post('/issue/:id/:status', run((req) => {
  const i = oneProblem(req);
  const s = String(req.params.status);
  if (s !== 'open' && s !== 'resolved') throw new HttpError(400, 'Open or resolved.');
  setStatus(i.id, reporter(req), s);
  return problemOut(issueRow(i.id)!);
}));

/* ---------------------------------- watchlist --------------------------------- */

r.post('/watchlist', run(async (req) => {
  const b = z.object({ tmdbId: z.coerce.number().int().positive(), mediaType: z.enum(['movie', 'tv']), title: z.string().max(200).optional() }).passthrough().safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, 'Say which title.');
  const title = b.data.title || (await nameOf(b.data.mediaType, b.data.tmdbId)).title;
  const out = await addToWatchlist(req.who!.requester, { type: b.data.mediaType, tmdbId: b.data.tmdbId, title });
  if (!out.added) throw new HttpError(409, 'It’s already on your watchlist.');
  return { tmdbId: b.data.tmdbId, mediaType: b.data.mediaType, title, ratingKey: `${b.data.mediaType}:${b.data.tmdbId}`, requestedBy: personOut(req.who!.person), createdAt: when(Date.now()) };
}, true));
r.delete('/watchlist/:tmdbId', run((req) => {
  const id = idParam(req.params.tmdbId, 'TMDB id');
  const hits = listWatchlist(mine(req)).filter((i) => i.tmdbId === id && (!req.query.mediaType || i.type === req.query.mediaType));
  if (!hits.length) throw new HttpError(404, 'Not on your watchlist.');
  for (const i of hits) removeFromWatchlist(mine(req), i.type, i.tmdbId);
  return undefined;
}));
