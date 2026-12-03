import { cache } from '../lib/cache.js';
import { HttpError } from '../lib/handle.js';
import { createClient } from '../lib/http.js';
import { serviceSettings } from '../settings.js';
import { seerr, seerrUserFor } from './seerr.js';
import type { IssueKind, Reporter } from './issues.js';

/*
 * Problem reports through Seerr's own issues, when Seerr is the request
 * system: the same Problems page and Report a problem button, shaped like
 * StreamForge's own reports. People act as their linked Seerr user (the
 * X-API-User header), so reports and comments are in their name in Seerr too.
 */

const TMDB_IMG = 'https://image.tmdb.org/t/p';
const KIND_TO_SEERR: Record<IssueKind, number> = { video: 1, audio: 2, subtitles: 3, missing: 4, other: 4 };
const SEERR_TO_KIND: Record<number, IssueKind> = { 1: 'video', 2: 'audio', 3: 'subtitles', 4: 'other' };

interface SeerrUser {
  id: number;
  displayName?: string;
  email?: string;
}
interface SeerrIssue {
  id: number;
  issueType: number;
  status: number;
  problemSeason?: number;
  problemEpisode?: number;
  createdAt: string;
  updatedAt: string;
  createdBy?: SeerrUser;
  modifiedBy?: SeerrUser;
  media?: { tmdbId?: number; mediaType?: 'movie' | 'tv' };
  comments?: { id: number; message: string; createdAt: string; user?: SeerrUser }[];
}

const nameOf = (u?: SeerrUser) => u?.displayName ?? u?.email ?? 'Someone';

function client() {
  const c = seerr();
  if (!c) throw new HttpError(404, 'Seerr isn’t connected', 'not_configured');
  return c;
}

/** A client acting as this person's Seerr user (admins without a linked user act as the API key's owner). */
async function asUser(u: Reporter) {
  const s = serviceSettings('seerr');
  if (!s?.url || !s.apiKey) throw new HttpError(404, 'Seerr isn’t connected', 'not_configured');
  const linked = await seerrUserFor(u.id).catch(() => undefined);
  if (!linked && !u.isAdmin) throw new HttpError(403, 'Your account isn’t linked to a Seerr user yet. Sign in to Seerr once, then try again.');
  return { c: createClient('seerr', s.url, { 'X-Api-Key': s.apiKey, ...(linked ? { 'X-API-User': String(linked.id) } : {}) }), seerrId: linked?.id };
}

/** A title's name and poster, from Seerr (cached). */
async function titleOf(type: 'movie' | 'tv', tmdbId: number) {
  const d = await cache
    .get(`seerr:issue-title:${type}:${tmdbId}`, 6 * 3600_000, () => client().get<{ title?: string; name?: string; posterPath?: string; mediaInfo?: { id?: number } }>(`/api/v1/${type}/${tmdbId}`))
    .catch(() => undefined);
  return { title: d?.title ?? d?.name ?? `${type === 'tv' ? 'Series' : 'Movie'} ${tmdbId}`, poster: d?.posterPath ? `${TMDB_IMG}/w342${d.posterPath}` : undefined, mediaId: d?.mediaInfo?.id };
}

/** `me`: the signed-in person, so their own reports carry their StreamForge id (the page compares it). */
async function view(i: SeerrIssue, withComments: boolean, me?: { userId: string; seerrId?: number }) {
  const type = i.media?.mediaType ?? 'movie';
  const tmdbId = i.media?.tmdbId ?? 0;
  const t = await titleOf(type, tmdbId);
  // The first comment is the report itself in Seerr.
  const [first, ...rest] = [...(i.comments ?? [])].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const resolved = i.status === 2;
  return {
    id: i.id,
    type,
    tmdbId,
    title: t.title,
    poster: t.poster,
    season: type === 'tv' && i.problemSeason ? i.problemSeason : undefined,
    episode: type === 'tv' && i.problemEpisode ? i.problemEpisode : undefined,
    kind: SEERR_TO_KIND[i.issueType] ?? 'other',
    message: first?.message ?? '',
    reportedBy: nameOf(i.createdBy),
    reportedById: me?.seerrId !== undefined && i.createdBy?.id === me.seerrId ? me.userId : `seerr:${i.createdBy?.id ?? ''}`,
    status: resolved ? ('resolved' as const) : ('open' as const),
    createdAt: i.createdAt,
    updatedAt: i.updatedAt,
    resolvedAt: resolved ? i.updatedAt : undefined,
    resolvedBy: resolved ? nameOf(i.modifiedBy) : undefined,
    comments: withComments ? rest.map((c) => ({ id: c.id, by: nameOf(c.user), byAdmin: c.user?.id !== i.createdBy?.id, message: c.message, at: c.createdAt })) : undefined,
    commentCount: rest.length,
  };
}

/** Admins see every report; everyone else sees their own. */
async function mayView(i: SeerrIssue, u: Reporter) {
  if (u.isAdmin) return true;
  const linked = await seerrUserFor(u.id).catch(() => undefined);
  return !!linked && i.createdBy?.id === linked.id;
}

async function fetchIssue(id: number) {
  return client()
    .get<SeerrIssue>(`/api/v1/issue/${id}`)
    .catch(() => {
      throw new HttpError(404, 'That report no longer exists');
    });
}

export async function listIssues(u: Reporter, opts: { status?: 'open' | 'resolved'; type?: 'movie' | 'tv'; tmdbId?: number } = {}) {
  const res = await client().get<{ results: SeerrIssue[] }>('/api/v1/issue', { take: 100, skip: 0, sort: 'modified', filter: opts.status ?? 'all' });
  const linked = u.isAdmin ? undefined : await seerrUserFor(u.id).catch(() => undefined);
  const mine = res.results.filter(
    (i) =>
      (u.isAdmin || (!!linked && i.createdBy?.id === linked.id)) &&
      (!opts.type || i.media?.mediaType === opts.type) &&
      (!opts.tmdbId || i.media?.tmdbId === opts.tmdbId),
  );
  // List items carry no comments; the first comment (the report) comes with each issue.
  const full = await Promise.all(mine.map((i) => (i.comments ? i : fetchIssue(i.id).catch(() => i))));
  const me = { userId: u.id, seerrId: (linked ?? (await seerrUserFor(u.id).catch(() => undefined)))?.id };
  const issues = await Promise.all(full.map((i) => view(i, false, me)));
  issues.sort((a, b) => Number(b.status === 'open') - Number(a.status === 'open') || Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return { issues, counts: { open: issues.filter((i) => i.status === 'open').length, resolved: issues.filter((i) => i.status === 'resolved').length } };
}

export async function getIssue(id: number, u: Reporter) {
  const i = await fetchIssue(id);
  if (!(await mayView(i, u))) throw new HttpError(404, 'That report no longer exists');
  return view(i, true, await meOf(u));
}

async function meOf(u: Reporter) {
  return { userId: u.id, seerrId: (await seerrUserFor(u.id).catch(() => undefined))?.id };
}

export async function createIssue(u: Reporter, input: { type: 'movie' | 'tv'; tmdbId: number; title: string; season?: number; episode?: number; kind: IssueKind; message: string }) {
  const message = input.message.trim();
  if (message.length < 3) throw new HttpError(400, 'Say what’s wrong.');
  const t = await titleOf(input.type, input.tmdbId);
  if (!t.mediaId) throw new HttpError(409, 'Seerr doesn’t know this title yet, so a problem can’t be reported there.', 'conflict');
  const { c, seerrId } = await asUser(u);
  try {
    const i = await c.post<SeerrIssue>('/api/v1/issue', {
      issueType: KIND_TO_SEERR[input.kind],
      message: input.kind === 'missing' ? `Missing: ${message}` : message,
      mediaId: t.mediaId,
      problemSeason: input.type === 'tv' ? (input.season ?? 0) : 0,
      problemEpisode: input.type === 'tv' ? (input.episode ?? 0) : 0,
    });
    cache.delete('seerr:issue-count');
    return view(await fetchIssue(i.id).catch(() => i), true, { userId: u.id, seerrId });
  } catch (err) {
    if (err instanceof HttpError) throw err;
    const m = (err as Error).message.match(/"message"\s*:\s*"([^"]+)"/);
    throw new HttpError(400, m ? `Seerr: ${m[1]}` : (err as Error).message);
  }
}

export async function comment(id: number, u: Reporter, message: string) {
  const text = message.trim();
  if (!text) throw new HttpError(400, 'Write something first.');
  const i = await fetchIssue(id);
  if (!(await mayView(i, u))) throw new HttpError(404, 'That report no longer exists');
  const { c } = await asUser(u);
  await c.post(`/api/v1/issue/${id}/comment`, { message: text.slice(0, 2000) });
  return view(await fetchIssue(id), true, await meOf(u));
}

export async function setStatus(id: number, u: Reporter, status: 'open' | 'resolved') {
  const i = await fetchIssue(id);
  if (!(await mayView(i, u))) throw new HttpError(404, 'That report no longer exists');
  // Admins resolve and reopen; the reporter can close their own report.
  if (!u.isAdmin && status !== 'resolved') throw new HttpError(403, 'Only an admin can reopen this.', 'forbidden');
  const { c } = await asUser(u);
  await c.post(`/api/v1/issue/${id}/${status}`, {});
  cache.delete('seerr:issue-count');
  return view(await fetchIssue(id), true, await meOf(u));
}

export async function removeIssue(id: number) {
  await client().del(`/api/v1/issue/${id}`);
  cache.delete('seerr:issue-count');
}

export async function openIssueCount() {
  const n = await cache.get('seerr:issue-count', 30_000, () => client().get<{ open?: number }>('/api/v1/issue/count')).catch(() => undefined);
  return n?.open ?? 0;
}
