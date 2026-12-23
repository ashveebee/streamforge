/*
 * The numbers behind StreamForge Wrapped. Pure, so the demo and tests can use
 * it too. Times are read in the server's time zone.
 */

export interface WrappedPlay {
  user: string;
  title: string;
  series?: string;
  type?: string;
  device?: string;
  method?: string;
  at: number;
  watchedMs: number;
}

export type Personality = 'nightOwl' | 'earlyBird' | 'weekender' | 'marathoner' | 'devotee' | 'filmBuff' | 'explorer' | 'regular';

/** A title without case, accents and punctuation, to compare by. Letters of every script count. */
export const plainTitle = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

/** Plays further apart than this aren't the same sitting. */
const BINGE_GAP_MS = 45 * 60_000;
const HOUR = 3600_000;

const isMusic = (p: WrappedPlay) => /^(audio|track|music|audiobook)/i.test(p.type ?? '');
const isMovie = (p: WrappedPlay) => !p.series && (/^movie$/i.test(p.type ?? '') || !p.type);

const dayKey = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function top<T>(items: T[], key: (x: T) => string, ms: (x: T) => number, count: number) {
  const m = new Map<string, { title: string; ms: number; plays: number }>();
  for (const x of items) {
    const name = key(x);
    const cur = m.get(name.toLowerCase()) ?? { title: name, ms: 0, plays: 0 };
    cur.ms += ms(x);
    cur.plays++;
    m.set(name.toLowerCase(), cur);
  }
  return [...m.values()].sort((a, b) => b.ms - a.ms || b.plays - a.plays).slice(0, count);
}

export interface Binge {
  title: string;
  user: string;
  ms: number;
  episodes: number;
  at: number;
}

/** The longest run of episodes of one show, watched back to back by one person. */
export function longestBinge(plays: WrappedPlay[]): Binge | undefined {
  const last = new Map<string, { run: Binge; end: number; seen: Set<string> }>();
  let best: Binge | undefined;
  for (const p of [...plays].sort((a, b) => a.at - b.at)) {
    if (!p.series) continue;
    const who = p.user.toLowerCase();
    const cur = last.get(who);
    const joined = cur && cur.run.title.toLowerCase() === p.series.toLowerCase() && p.at - cur.end <= BINGE_GAP_MS;
    const state = joined ? cur : { run: { title: p.series, user: p.user, ms: 0, episodes: 0, at: p.at }, end: p.at, seen: new Set<string>() };
    state.run.ms += p.watchedMs;
    // Stopping and resuming an episode is still one episode.
    state.seen.add(p.title.toLowerCase());
    state.run.episodes = state.seen.size;
    state.end = Math.max(state.end, p.at + p.watchedMs);
    last.set(who, state);
    if (state.run.episodes >= 2 && (!best || state.run.ms > best.ms)) best = { ...state.run };
  }
  return best;
}

/** Longest run of days in a row with something watched. */
function longestStreak(days: Iterable<string>) {
  const nums = [...new Set(days)].map((d) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000)).sort((a, b) => a - b);
  let best = 0;
  let run = 0;
  nums.forEach((n, i) => {
    run = i && n === nums[i - 1]! + 1 ? run + 1 : 1;
    best = Math.max(best, run);
  });
  return best;
}

/** The trait that stands out most, measured against how strong it has to be to count. */
export function personality(x: { byHour: number[]; byWeekday: number[]; total: number; bingeMs: number; topShare: number; movieShare: number; titles: number }): Personality {
  if (!x.total) return 'regular';
  const share = (list: number[], pick: (i: number) => boolean) => list.reduce((n, v, i) => n + (pick(i) ? v : 0), 0) / x.total;
  const scores: [Personality, number][] = [
    ['nightOwl', share(x.byHour, (h) => h >= 23 || h < 4) / 0.3],
    ['earlyBird', share(x.byHour, (h) => h >= 5 && h < 9) / 0.25],
    ['weekender', share(x.byWeekday, (d) => d === 0 || d === 6) / 0.5],
    ['marathoner', x.bingeMs / (5 * HOUR)],
    ['devotee', x.topShare / 0.4],
    ['filmBuff', x.movieShare / 0.6],
    ['explorer', x.titles / 60],
  ];
  const [name, score] = scores.sort((a, b) => b[1] - a[1])[0]!;
  return score >= 1 ? name : 'regular';
}

export function summarise(all: WrappedPlay[], opts: { server?: boolean } = {}) {
  const video = all.filter((p) => !isMusic(p));
  const music = all.filter(isMusic);
  const total = video.reduce((n, p) => n + p.watchedMs, 0);
  const byMonth = Array.from({ length: 12 }, () => 0);
  const byHour = Array.from({ length: 24 }, () => 0);
  const byWeekday = Array.from({ length: 7 }, () => 0);
  const days = new Map<string, number>();
  for (const p of video) {
    const d = new Date(p.at);
    byMonth[d.getMonth()]! += p.watchedMs;
    byHour[d.getHours()]! += p.watchedMs;
    byWeekday[d.getDay()]! += p.watchedMs;
    days.set(dayKey(p.at), (days.get(dayKey(p.at)) ?? 0) + p.watchedMs);
  }
  const shows = video.filter((p) => p.series);
  const movies = video.filter(isMovie);
  const topShows = top(shows, (p) => p.series!, (p) => p.watchedMs, 5);
  const topMovies = top(movies, (p) => p.title, (p) => p.watchedMs, 5);
  const devices = top(video.filter((p) => p.device), (p) => p.device!, (p) => p.watchedMs, 3).map((d) => ({ name: d.title, ms: d.ms, share: total ? d.ms / total : 0 }));
  const binge = longestBinge(video);
  const busiest = [...days].sort((a, b) => b[1] - a[1])[0];
  const titles = new Set(video.map((p) => (p.series ?? p.title).toLowerCase())).size;
  const first = video.reduce<WrappedPlay | undefined>((f, p) => (!f || p.at < f.at ? p : f), undefined);
  const known = video.filter((p) => p.method);
  return {
    plays: video.length,
    watchedMs: total,
    musicMs: music.reduce((n, p) => n + p.watchedMs, 0),
    episodes: new Set(shows.map((p) => p.title.toLowerCase())).size,
    movies: new Set(movies.map((p) => p.title.toLowerCase())).size,
    titles,
    topShows,
    topMovies,
    devices,
    binge,
    byMonth,
    byHour,
    byWeekday,
    activeDays: days.size,
    streak: longestStreak(days.keys()),
    busiestDay: busiest ? { date: busiest[0], ms: busiest[1] } : undefined,
    first: first ? { title: first.series ?? first.title, at: first.at } : undefined,
    /** Share of plays the server didn't have to convert. */
    directShare: known.length ? known.filter((p) => p.method !== 'Transcode').length / known.length : undefined,
    personality: personality({
      byHour,
      byWeekday,
      total,
      bingeMs: binge?.ms ?? 0,
      topShare: total && topShows[0] ? topShows[0].ms / total : 0,
      movieShare: total ? movies.reduce((n, p) => n + p.watchedMs, 0) / total : 0,
      titles,
    }),
    people: opts.server ? top(video, (p) => p.user, (p) => p.watchedMs, 10).map((p) => ({ name: p.title, ms: p.ms, plays: p.plays })) : undefined,
  };
}

export type WrappedSummary = ReturnType<typeof summarise>;
