import { z } from 'zod';
import { downloadSnapshot, healthSnapshot } from '../../health.js';
import type { Area } from '../../access.js';
import { arrQueue } from '../arr.js';
import { allEvents } from '../calendar.js';
import { diagnosisStatus, explain } from '../diagnosis/index.js';
import { watchHistory } from '../history.js';
import { arrInstances } from '../instances.js';
import type { JfCtx } from '../jellyfin.js';
import { titleJourneys } from '../journey.js';
import { mainNowPlaying } from '../mainServer.js';
import { requestRows } from '../requests.js';
import { search } from '../search.js';
import { storageForecast } from '../storage.js';
import { unseenMovies, withDetails, type MovieCard } from '../unseen.js';

/*
 * What Ask StreamForge can look up. Every tool only reads, and only what the
 * person asking could open themselves: areas they can't see have no tool, and
 * members only ever get their own watch history and requests.
 */

export interface Asker {
  id: string;
  name: string;
  isAdmin: boolean;
  ctx: JfCtx;
  can: (area: Area) => boolean;
}

export interface AskTool {
  name: string;
  description: string;
  input: z.ZodObject;
  run: (input: never) => Promise<unknown>;
}

/** Long answers cost money and patience; lists are cut before they get here, this is the backstop. */
const MAX_CHARS = 14_000;
export const asResult = (value: unknown) => {
  const s = JSON.stringify(value);
  return s.length > MAX_CHARS ? `${s.slice(0, MAX_CHARS)}… (cut off: ask for less)` : s;
};

const tool = <S extends z.ZodObject>(name: string, description: string, input: S, run: (i: z.infer<S>) => Promise<unknown>): AskTool => ({ name, description, input, run: run as AskTool['run'] });

const has = (text: string | undefined, part?: string) => !part || (text ?? '').toLowerCase().includes(part.toLowerCase());
const mins = (ms?: number) => (ms === undefined ? undefined : Math.round(ms / 60_000));

/** Who a name means: an exact match, or everyone it's part of. */
export function pickPerson(names: string[], name: string) {
  const n = name.trim().toLowerCase();
  const exact = names.filter((x) => x.toLowerCase() === n);
  return exact.length ? exact.slice(0, 1) : names.filter((x) => has(x, n));
}

export function toolsFor(a: Asker): AskTool[] {
  const list: AskTool[] = [];
  const any = (...areas: Area[]) => areas.some(a.can);

  if (a.can('now-playing')) {
    list.push(
      tool('now_playing', 'Who is watching what right now, on which device, and whether the server is converting it.', z.object({}), async () =>
        ((await mainNowPlaying()) ?? []).map((n) => ({
          person: n.user.name,
          title: [n.item.seriesName, n.item.title].filter(Boolean).join(' – '),
          device: n.device,
          app: n.client,
          paused: n.state.isPaused,
          percent: Math.round(n.state.progress * 100),
          method: n.state.playMethod,
          convertedBecause: n.transcode?.reasons,
        })),
      ),
    );
  }

  list.push(
    tool(
      'watch_history',
      `What was watched, newest first${a.isAdmin ? ', by anyone on the server' : ' (only the person asking)'}. Use it for "what did I watch", "when did we last see…", totals and habits.`,
      z.object({
        days: z.number().int().min(1).max(3650).describe('How many days back to look'),
        title: z.string().max(100).optional().describe('Only titles containing this'),
        ...(a.isAdmin ? { person: z.string().max(100).optional().describe('Only this person (name)') } : {}),
      }),
      async (i) => {
        // Members only ever ask about themselves, whatever the question says.
        let user: string | undefined = a.name;
        if (a.isAdmin) {
          const person = (i as { person?: string }).person;
          const who = person ? pickPerson((await watchHistory(a.ctx, { days: i.days })).users.map((u) => u.name), person) : [];
          if (who.length > 1) return { found: 0, note: `More than one person matches “${person}”. Ask which one is meant.`, people: who.slice(0, 20) };
          user = who[0];
          if (person && !user) return { found: 0, note: `Nobody called ${person} watched anything in that time.` };
        }
        const { rows, total, summary } = await watchHistory(a.ctx, { days: i.days, q: i.title, user });
        return { shown: Math.min(rows.length, 60), found: total, totals: { plays: summary.plays, minutesWatched: mins(summary.watchedMs), titles: summary.titles, moviePlays: summary.movies, episodePlays: summary.episodes, mostPlayed: summary.top.map((t) => ({ title: t.title, plays: t.plays })) }, plays: rows.slice(0, 60).map((r) => ({ person: r.user, title: r.title, episode: r.subtitle, at: r.at, device: r.device, method: r.method, minutesWatched: mins(r.watchedMs) })) };
      },
    ),
  );

  if (a.isAdmin) {
    list.push(
      tool(
        'stream_problems',
        'Streams that stalled or buffered, with StreamForge’s own diagnosis of the cause, the evidence and what to do about it. Use it for "why was it choppy", "why does it buffer".',
        z.object({
          hours: z.number().int().min(1).max(24 * 14).describe('How many hours back to look'),
          person: z.string().max(100).optional(),
          title: z.string().max(100).optional(),
        }),
        async (i) => {
          const s = diagnosisStatus();
          const since = Date.now() - i.hours * 3600_000;
          const found = s.incidents.filter((x) => x.start >= since && has(x.user, i.person) && has(x.title, i.title)).sort((x, y) => y.lostMs - x.lostMs);
          return {
            recording: s.recording,
            recordsBegin: s.since ? new Date(s.since).toISOString() : undefined,
            stallsFound: found.length,
            worst: found.slice(0, 3).map((x) => {
              const e = explain({ incident: x.id });
              return { person: x.user, title: x.title, device: x.device, away: x.remote, method: x.method, at: new Date(x.start).toISOString(), secondsLost: Math.round(x.lostMs / 1000), causes: e.findings.slice(0, 3).map((f) => ({ cause: f.title, detail: f.detail, confidence: f.confidence, evidence: f.evidence, fixes: f.fixes })) };
            }),
          };
        },
      ),
    );
  }

  if (a.can('jellyfin')) {
    list.push(
      tool(
        'find_unseen_movies',
        'Movies in the library that the person asking hasn’t watched, best rated first. Use it to suggest something to watch.',
        z.object({
          maxMinutes: z.number().int().min(10).max(600).optional().describe('Longest running time'),
          genre: z.string().max(40).optional().describe('Only this genre, in English, such as Comedy'),
          text: z.string().max(60).optional().describe('Only titles or descriptions containing this'),
        }),
        async (i) => {
          const lacks = (m: MovieCard) => (i.maxMinutes && !m.minutes) || (i.genre && !m.genres.length);
          const unseen = (await unseenMovies({ id: a.id, name: a.name })).filter((m) => !i.maxMinutes || !m.minutes || m.minutes <= i.maxMinutes);
          // Look up what the media server left out, within reason.
          const looked = new Map((await withDetails(unseen.filter(lacks).slice(0, 200))).map((m) => [m.id, m]));
          const known = unseen.map((m) => looked.get(m.id) ?? m);
          const all = known.filter((m) => (!i.maxMinutes || (m.minutes !== undefined && m.minutes <= i.maxMinutes)) && (!i.genre || m.genres.some((g) => has(g, i.genre))) && (has(m.title, i.text) || has(m.overview, i.text)));
          return { found: all.length, notCheckedForLackOfDetails: known.filter(lacks).length || undefined, movies: all.sort((x, y) => (y.rating ?? 0) - (x.rating ?? 0)).slice(0, 25).map((m) => ({ title: m.title, year: m.year, minutes: m.minutes, rating: m.rating, genres: m.genres, about: m.overview?.slice(0, 160) })) };
        },
      ),
      tool('search_library', 'Whether a movie, series or episode is in the library or known to the apps, by name.', z.object({ title: z.string().min(1).max(100) }), async (i) => {
        const r = await search(a.ctx, i.title, (area) => a.can(area as Area), a.isAdmin);
        return [...r.library, ...r.managed, ...r.discover].slice(0, 15).map((h) => ({ title: h.title, detail: h.subtitle, year: h.year, status: h.status, from: h.source }));
      }),
    );
  }

  list.push(
    tool(
      'requests',
      `Requested titles and exactly where each one is: approved, searched for, downloading, or why it is stuck${a.isAdmin ? '' : ' (only the person asking’s own)'}. Use it for "where’s my movie".`,
      z.object({ title: z.string().max(100).optional() }),
      async (i) => {
        const rows = (a.isAdmin ? requestRows('ORDER BY id DESC LIMIT 300') : requestRows('WHERE user_id = ? ORDER BY id DESC LIMIT 300', a.id)).filter((r) => has(r.title, i.title));
        // With no title asked for, what's still open matters most.
        const pick = (i.title ? rows : [...rows.filter((r) => r.status === 'pending' || r.status === 'approved' || r.status === 'failed'), ...rows.filter((r) => r.status === 'available' || r.status === 'declined')]).slice(0, 5);
        return {
          found: rows.length,
          requests: await Promise.all(
            pick.map(async (r) => {
              const [j] = await titleJourneys(r.type, r.tmdb_id, { mayRead: (x) => x.id === r.id, apps: false });
              return { title: r.title, year: r.year, type: r.type, by: r.user_name, status: r.status, asked: new Date(r.created_at).toISOString(), stuckBecause: j?.stuck, steps: j?.steps.map((s) => ({ step: s.id, state: s.state, at: s.at, percent: s.percent, eta: s.eta })) };
            }),
          ),
        };
      },
    ),
  );

  if (any('sonarr', 'radarr')) {
    const kinds = (['sonarr', 'radarr'] as const).filter(a.can);
    list.push(
      tool('downloads', 'What is downloading or waiting to be imported right now, with progress and any problem.', z.object({}), async () => ({
        bytesPerSecond: downloadSnapshot().current,
        items: (await Promise.all(arrInstances().filter((i) => kinds.includes(i.kind)).map((i) => arrQueue(i).catch(() => ({ items: [] })))))
          .flatMap((q) => q.items)
          .slice(0, 30)
          .map((q) => ({ title: q.title, detail: q.subtitle, status: q.status, state: q.trackedState, percent: Math.round(q.progress * 100), eta: q.estimatedCompletion, problem: q.errorMessage ?? q.warnings[0] })),
      })),
      tool('coming_up', 'Episodes and movie releases coming up, from the calendar.', z.object({ days: z.number().int().min(1).max(60) }), async (i) => {
        const now = Date.now() - 12 * 3600_000;
        return (await allEvents())
          .filter((e) => kinds.includes(e.kind === 'episode' ? 'sonarr' : 'radarr') && Date.parse(e.start) >= now && Date.parse(e.start) <= Date.now() + i.days * 86_400_000)
          .slice(0, 40)
          .map((e) => ({ title: e.title, when: e.start }));
      }),
    );
  }

  list.push(
    tool('service_health', 'Whether each connected app and server is up, its version, and any problem it reports.', z.object({}), async () =>
      healthSnapshot(a.can).services.map((s) => ({ name: s.name, status: s.status, version: s.version, error: s.error, uptimePercent: s.uptime === undefined ? undefined : Math.round(s.uptime * 1000) / 10, problems: s.issues.slice(0, 5).map((x) => x.message) })),
    ),
  );

  if (a.can('system')) {
    list.push(
      tool('storage', 'How full each disk is, how fast it is filling up and when it will be full.', z.object({}), async () =>
        storageForecast().volumes.map((v) => ({ name: v.label, usedGB: Math.round(v.used / 1e9), totalGB: Math.round(v.total / 1e9), percentFull: Math.round(v.usage * 100), growsGBPerDay: v.growthPerDay === undefined ? undefined : Math.round(v.growthPerDay / 1e8) / 10, daysLeft: v.daysLeft })),
      ),
    );
  }
  return list;
}
