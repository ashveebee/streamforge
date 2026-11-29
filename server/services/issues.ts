import { db } from '../lib/db.js';
import { HttpError } from '../lib/handle.js';
import { emit } from './notify.js';
import { notifyUser } from './personal.js';

/*
 * Issue reports: someone watching a title tells the admins something's wrong
 * with it (picture, sound, subtitles, a missing or wrong episode). Admins
 * answer in a short thread and mark it resolved; the reporter hears about
 * replies and when it's fixed.
 */

export const ISSUE_KINDS = ['video', 'audio', 'subtitles', 'missing', 'other'] as const;
export type IssueKind = (typeof ISSUE_KINDS)[number];

interface Row {
  id: number;
  type: 'movie' | 'tv';
  tmdb_id: number;
  title: string;
  poster: string | null;
  season: number | null;
  episode: number | null;
  kind: IssueKind;
  message: string;
  user_id: string;
  user_name: string;
  status: 'open' | 'resolved';
  created_at: number;
  updated_at: number;
  resolved_at: number | null;
  resolved_by: string | null;
}

interface CommentRow {
  id: number;
  issue_id: number;
  user_id: string;
  user_name: string;
  is_admin: number;
  message: string;
  at: number;
}

export interface Reporter {
  id: string;
  name: string;
  isAdmin: boolean;
}

const one = (id: number) => db.prepare('SELECT * FROM issues WHERE id = ?').get(id) as Row | undefined;
const iso = (t: number | null) => (t ? new Date(t).toISOString() : undefined);
const where = (r: Row) => (r.type === 'tv' && r.season != null ? ` S${String(r.season).padStart(2, '0')}${r.episode != null ? `E${String(r.episode).padStart(2, '0')}` : ''}` : '');

function view(r: Row, comments?: CommentRow[]) {
  return {
    id: r.id,
    type: r.type,
    tmdbId: r.tmdb_id,
    title: r.title,
    poster: r.poster ?? undefined,
    season: r.season ?? undefined,
    episode: r.episode ?? undefined,
    kind: r.kind,
    message: r.message,
    reportedBy: r.user_name,
    reportedById: r.user_id,
    status: r.status,
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
    resolvedAt: iso(r.resolved_at),
    resolvedBy: r.resolved_by ?? undefined,
    comments: comments?.map((c) => ({ id: c.id, by: c.user_name, byAdmin: !!c.is_admin, message: c.message, at: iso(c.at)! })),
    commentCount: comments?.length ?? (db.prepare('SELECT COUNT(*) AS n FROM issue_comments WHERE issue_id = ?').get(r.id) as { n: number }).n,
  };
}

/** Admins see every issue; everyone else sees their own. */
function mayView(r: Row, u: Reporter) {
  return u.isAdmin || r.user_id === u.id;
}

export function createIssue(u: Reporter, input: { type: 'movie' | 'tv'; tmdbId: number; title: string; poster?: string; season?: number; episode?: number; kind: IssueKind; message: string }) {
  const message = input.message.trim();
  if (message.length < 3) throw new HttpError(400, 'Say what’s wrong.');
  // One open report per person per title (and episode) is enough.
  const dupe = db
    .prepare("SELECT id FROM issues WHERE user_id = ? AND type = ? AND tmdb_id = ? AND status = 'open' AND COALESCE(season, -1) = ? AND COALESCE(episode, -1) = ?")
    .get(u.id, input.type, input.tmdbId, input.season ?? -1, input.episode ?? -1) as { id: number } | undefined;
  if (dupe) throw new HttpError(409, 'You’ve already reported a problem with this. Add to that report instead.', 'exists');
  const now = Date.now();
  const r = db
    .prepare('INSERT INTO issues (type, tmdb_id, title, poster, season, episode, kind, message, user_id, user_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(input.type, input.tmdbId, input.title.slice(0, 200), input.poster ?? null, input.type === 'tv' ? (input.season ?? null) : null, input.type === 'tv' ? (input.episode ?? null) : null, input.kind, message.slice(0, 2000), u.id, u.name, 'open', now, now);
  const row = one(Number(r.lastInsertRowid))!;
  emit('issue_reported', { title: `Problem reported: ${row.title}${where(row)}`, message: `${u.name} (${input.kind}): ${message.slice(0, 300)}`, url: `/issues?id=${row.id}` });
  return view(row, []);
}

export function listIssues(u: Reporter, opts: { status?: 'open' | 'resolved'; type?: 'movie' | 'tv'; tmdbId?: number } = {}) {
  const conds: string[] = [];
  const args: (string | number)[] = [];
  if (!u.isAdmin) {
    conds.push('user_id = ?');
    args.push(u.id);
  }
  if (opts.status) {
    conds.push('status = ?');
    args.push(opts.status);
  }
  if (opts.type && opts.tmdbId) {
    conds.push('type = ? AND tmdb_id = ?');
    args.push(opts.type, opts.tmdbId);
  }
  const rows = db.prepare(`SELECT * FROM issues ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''} ORDER BY status = 'open' DESC, updated_at DESC LIMIT 200`).all(...args) as unknown as Row[];
  const counts = u.isAdmin
    ? (db.prepare("SELECT SUM(status = 'open') AS open, SUM(status = 'resolved') AS resolved FROM issues").get() as { open: number | null; resolved: number | null })
    : (db.prepare("SELECT SUM(status = 'open') AS open, SUM(status = 'resolved') AS resolved FROM issues WHERE user_id = ?").get(u.id) as { open: number | null; resolved: number | null });
  return { issues: rows.map((r) => view(r)), counts: { open: counts.open ?? 0, resolved: counts.resolved ?? 0 } };
}

export function getIssue(id: number, u: Reporter) {
  const r = one(id);
  if (!r || !mayView(r, u)) throw new HttpError(404, 'That report isn’t here', 'not_found');
  return view(r, db.prepare('SELECT * FROM issue_comments WHERE issue_id = ? ORDER BY at').all(id) as unknown as CommentRow[]);
}

export function comment(id: number, u: Reporter, message: string) {
  const r = one(id);
  if (!r || !mayView(r, u)) throw new HttpError(404, 'That report isn’t here', 'not_found');
  const text = message.trim();
  if (!text) throw new HttpError(400, 'Write something first.');
  const now = Date.now();
  db.prepare('INSERT INTO issue_comments (issue_id, user_id, user_name, is_admin, message, at) VALUES (?, ?, ?, ?, ?, ?)').run(id, u.id, u.name, u.isAdmin ? 1 : 0, text.slice(0, 2000), now);
  db.prepare('UPDATE issues SET updated_at = ? WHERE id = ?').run(now, id);
  // The reporter hears from admins; admins hear from the reporter.
  if (u.id !== r.user_id) void notifyUser(r.user_id, 'issues', { title: `Reply about ${r.title}${where(r)}`, message: `${u.name}: ${text.slice(0, 300)}`, url: `/issues?id=${id}` });
  else emit('issue_reported', { title: `New reply: ${r.title}${where(r)}`, message: `${u.name}: ${text.slice(0, 300)}`, url: `/issues?id=${id}` });
  return getIssue(id, u);
}

export function setStatus(id: number, u: Reporter, status: 'open' | 'resolved') {
  const r = one(id);
  if (!r || !mayView(r, u)) throw new HttpError(404, 'That report isn’t here', 'not_found');
  // Admins resolve and reopen; the reporter can close their own report.
  if (!u.isAdmin && !(r.user_id === u.id && status === 'resolved')) throw new HttpError(403, 'Only an admin can reopen this.', 'forbidden');
  if (r.status === status) return getIssue(id, u);
  const now = Date.now();
  db.prepare('UPDATE issues SET status = ?, updated_at = ?, resolved_at = ?, resolved_by = ? WHERE id = ?').run(status, now, status === 'resolved' ? now : null, status === 'resolved' ? u.name : null, id);
  if (status === 'resolved' && u.id !== r.user_id) void notifyUser(r.user_id, 'issues', { title: `Fixed: ${r.title}${where(r)}`, message: `${u.name} marked the problem you reported as resolved.`, url: `/issues?id=${id}` });
  return getIssue(id, u);
}

export function removeIssue(id: number) {
  if (!one(id)) throw new HttpError(404, 'That report isn’t here', 'not_found');
  db.prepare('DELETE FROM issue_comments WHERE issue_id = ?').run(id);
  db.prepare('DELETE FROM issues WHERE id = ?').run(id);
}

export const openIssueCount = () => (db.prepare("SELECT COUNT(*) AS n FROM issues WHERE status = 'open'").get() as { n: number }).n;

/* -------------------- comments, for the Seerr-compatible API -------------------- */

const oneComment = (id: number) => db.prepare('SELECT * FROM issue_comments WHERE id = ?').get(id) as CommentRow | undefined;

export function getComment(id: number, u: Reporter) {
  const c = oneComment(id);
  const r = c && one(c.issue_id);
  if (!c || !r || !mayView(r, u)) throw new HttpError(404, 'Issue comment not found.', 'not_found');
  return { ...c, issue: r };
}

/** People edit their own comments; admins can edit any. */
export function editComment(id: number, u: Reporter, message: string) {
  const c = getComment(id, u);
  if (c.user_id !== u.id && !u.isAdmin) throw new HttpError(403, 'You can only edit your own comments.', 'forbidden');
  const text = message.trim();
  if (!text) throw new HttpError(400, 'Write something first.');
  db.prepare('UPDATE issue_comments SET message = ? WHERE id = ?').run(text.slice(0, 2000), id);
  return getComment(id, u);
}

export function deleteComment(id: number, u: Reporter) {
  const c = getComment(id, u);
  if (c.user_id !== u.id && !u.isAdmin) throw new HttpError(403, 'You can only delete your own comments.', 'forbidden');
  db.prepare('DELETE FROM issue_comments WHERE id = ?').run(id);
}

/** Raw rows, for the Seerr-compatible API. */
export type IssueRow = Row;
export type IssueCommentRow = CommentRow;
export const issueRow = one;
export const issueComments = (id: number) => db.prepare('SELECT * FROM issue_comments WHERE issue_id = ? ORDER BY at').all(id) as unknown as CommentRow[];
export const mayViewIssue = mayView;
