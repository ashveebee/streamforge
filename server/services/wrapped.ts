import { db } from '../lib/db.js';
import { HttpError } from '../lib/handle.js';
import type { JfCtx } from './jellyfin.js';
import { summarise, type WrappedPlay } from './wrappedStats.js';
import { titleArt } from './history.js';

/*
 * StreamForge Wrapped: someone's year in review, or the whole server's.
 *
 * Built from the plays StreamForge recorded itself (and any imported from
 * Tautulli), because only those know how long was really watched. People see
 * their own; admins can open anyone's and the server's.
 */

const MIN_WATCHED = 60_000;

interface PlayRow {
  user_id: string | null;
  user_name: string | null;
  title: string;
  series: string | null;
  type: string | null;
  client: string | null;
  device: string | null;
  method: string;
  started_at: number;
  watched_ms: number;
}

const COLUMNS = 'user_id, user_name, title, series, type, client, device, method, started_at, watched_ms';

const toPlay = (r: PlayRow): WrappedPlay => ({
  user: r.user_name ?? 'Unknown',
  title: r.title,
  series: r.series ?? undefined,
  type: r.type ?? undefined,
  device: r.device ?? r.client ?? undefined,
  method: r.method,
  at: r.started_at,
  watchedMs: r.watched_ms,
});

export interface Person {
  id?: string;
  name: string;
}

function playsBetween(from: number, to: number, person?: Person) {
  const rows = person
    ? db
        .prepare(`SELECT ${COLUMNS} FROM plays WHERE started_at >= ? AND started_at < ? AND watched_ms >= ? AND (user_id = ? OR lower(user_name) = lower(?)) ORDER BY started_at`)
        .all(from, to, MIN_WATCHED, person.id ?? '', person.name)
    : db.prepare(`SELECT ${COLUMNS} FROM plays WHERE started_at >= ? AND started_at < ? AND watched_ms >= ? ORDER BY started_at`).all(from, to, MIN_WATCHED);
  return (rows as unknown as PlayRow[]).map(toPlay);
}

/** The first moment of a year, in the server's time zone. */
const startOf = (year: number) => new Date(year, 0, 1).getTime();

/** Years with anything recorded, newest first. */
export function wrappedYears(person?: Person) {
  const row = (
    person
      ? db.prepare('SELECT MIN(started_at) AS a, MAX(started_at) AS b FROM plays WHERE watched_ms >= ? AND (user_id = ? OR lower(user_name) = lower(?))').get(MIN_WATCHED, person.id ?? '', person.name)
      : db.prepare('SELECT MIN(started_at) AS a, MAX(started_at) AS b FROM plays WHERE watched_ms >= ?').get(MIN_WATCHED)
  ) as { a: number | null; b: number | null };
  if (!row.a || !row.b) return [];
  const first = new Date(row.a).getFullYear();
  const last = new Date(row.b).getFullYear();
  return Array.from({ length: last - first + 1 }, (_, i) => last - i);
}

/** Names with plays in a year, most watched first, for an admin to pick from. */
export function wrappedPeople(year: number) {
  return (
    db
      .prepare('SELECT MAX(user_name) AS name, SUM(watched_ms) AS ms FROM plays WHERE started_at >= ? AND started_at < ? AND watched_ms >= ? AND user_name IS NOT NULL GROUP BY lower(user_name) ORDER BY ms DESC LIMIT 200')
      .all(startOf(year), startOf(year + 1), MIN_WATCHED) as { name: string; ms: number }[]
  ).map((r) => r.name);
}

export async function wrapped(ctx: JfCtx, opts: { year?: number; person?: Person }) {
  const years = wrappedYears(opts.person);
  const year = opts.year ?? years[0] ?? new Date().getFullYear();
  if (year < 2000 || year > 2200) throw new HttpError(400, 'Pick a year');
  const plays = playsBetween(startOf(year), startOf(year + 1), opts.person);
  const before = playsBetween(startOf(year - 1), startOf(year), opts.person).reduce((n, p) => n + p.watchedMs, 0);
  const s = summarise(plays, { server: !opts.person });
  const art = await titleArt(ctx).catch(() => () => undefined);
  const withArt =
    (type: 'Series' | 'Movie') =>
    <T extends { title: string }>(x: T) => ({ ...x, ...art(x.title, type) });
  return {
    year,
    years,
    scope: opts.person ? ('person' as const) : ('server' as const),
    name: opts.person?.name,
    /** The year isn't over, so the numbers will still grow. */
    soFar: year === new Date().getFullYear(),
    previousMs: before || undefined,
    ...s,
    topShows: s.topShows.map(withArt('Series')),
    topMovies: s.topMovies.map(withArt('Movie')),
    binge: s.binge && withArt('Series')(s.binge),
  };
}
