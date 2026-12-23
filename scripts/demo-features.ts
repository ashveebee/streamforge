import express from 'express';
import { buildJourney, type JourneyFacts } from '../server/services/journeySteps.js';
import { whatIf, type MediaFileSize } from '../server/services/whatIfMath.js';
import { summarise, type WrappedPlay } from '../server/services/wrappedStats.js';

/*
 * Made-up data for Wrapped, movie night, leaving soon, title journeys, Ask,
 * what-if storage, pre-fetch, metrics and the wall display in demo mode. The
 * numbers go through the same calculations as on a real server.
 */

interface DemoTitle {
  title: string;
  year: number;
  kind: string;
  genres: string[];
  rating: number;
  overview: string;
}
interface Demo {
  movies: DemoTitle[];
  series: DemoTitle[];
  users: { id: string; name: string }[];
  rng: (seed: string | number) => () => number;
  slug: (s: string) => string;
  poster: (title: string) => string;
  tmdbOf: (title: string) => number;
  titleLink: (title: string) => string | undefined;
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const GB = 1024 ** 3;
const iso = (t: number) => new Date(t).toISOString();

export function mountFeatures(app: express.Express, d: Demo) {
  const json = (fn: (req: express.Request) => unknown) => (req: express.Request, res: express.Response) => res.set('Cache-Control', 'no-store').json(fn(req));
  const art = (title: string) => ({ itemId: d.slug(title) });
  const people = d.users.slice(0, 5);

  /* ------------------------------- wrapped ------------------------------ */

  const DEVICES = ['Living Room TV', 'iPhone', 'Bedroom Chromecast', 'Chrome'];
  const plays = (year: number): WrappedPlay[] => {
    const r = d.rng(`wrapped-${year}`);
    const end = Math.min(Date.now(), new Date(year + 1, 0, 1).getTime());
    const out: WrappedPlay[] = [];
    for (let day = new Date(year, 0, 1).getTime(); day < end; day += DAY) {
      for (const u of people) {
        if (r() > 0.55) continue;
        let at = day + (18 + Math.floor(r() * 5)) * HOUR;
        if (r() < 0.4) {
          const m = d.movies[Math.floor(r() ** 1.6 * d.movies.length)]!;
          out.push({ user: u.name, title: m.title, type: 'Movie', device: DEVICES[Math.floor(r() ** 2 * 4)], method: r() < 0.82 ? 'DirectPlay' : 'Transcode', at, watchedMs: (85 + r() * 50) * 60_000 });
        } else {
          const s = d.series[Math.floor(r() ** 1.8 * d.series.length)]!;
          const device = DEVICES[Math.floor(r() ** 2 * 4)];
          const n = r() < 0.04 ? 7 : 1 + Math.floor(r() * 3);
          for (let i = 0; i < n; i++, at += 48 * 60_000) out.push({ user: u.name, title: `${s.title} S01E${i + 1}-${Math.floor(r() * 90)}`, series: s.title, type: 'Episode', device, method: r() < 0.88 ? 'DirectPlay' : 'Transcode', at, watchedMs: 46 * 60_000 });
        }
      }
    }
    return out.filter((p) => p.at < end);
  };
  app.get('/api/wrapped', json((req) => {
    const now = new Date();
    const thisYear = now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
    const year = Number(req.query.year) || thisYear;
    const server = req.query.scope === 'server';
    const name = String(req.query.user || people[0]!.name);
    const mine = (y: number) => plays(y).filter((p) => server || p.user === name);
    const w = summarise(mine(year), { server });
    const dress = <T extends { title: string }>(x: T) => ({ ...x, link: d.titleLink(x.title), poster: art(x.title) });
    return {
      ...w,
      year,
      years: [thisYear, thisYear - 1],
      scope: server ? 'server' : 'person',
      me: !server && !req.query.user,
      name: server ? undefined : name,
      others: people.map((p) => p.name),
      soFar: year === now.getFullYear(),
      previousMs: summarise(mine(year - 1)).watchedMs,
      topShows: w.topShows.map(dress),
      topMovies: w.topMovies.map(dress),
      binge: w.binge && dress(w.binge),
    };
  }));

  /* ----------------------------- movie night ---------------------------- */

  const PLAYS = ['direct', 'direct', 'remux', 'audio', 'video'];
  const cards = d.movies.map((m, i) => ({ id: d.slug(m.title), title: m.title, year: m.year, overview: m.overview, minutes: 88 + ((i * 17) % 60), rating: m.rating, certificate: ['PG-13', 'PG', 'R'][i % 3], genres: m.genres, tmdbId: d.tmdbOf(m.title), poster: art(m.title), link: d.titleLink(m.title), plays: PLAYS[i % 5] }));
  type Night = { group: string[]; votes: { user: string; item: string; yes: boolean }[]; skipped: string[]; ended: boolean };
  const nights = new Map<string, Night>();
  const me = people[0]!;
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? id;
  const state = (code: string) => {
    const n = nights.get(code);
    if (!n) return undefined;
    const said = (id: string) => n.votes.filter((v) => v.user === id);
    const yes = (item: string) => n.group.filter((id) => n.votes.some((v) => v.user === id && v.item === item && v.yes)).length;
    const match = cards.find((c) => !n.skipped.includes(c.id) && yes(c.id) === n.group.length);
    const done = n.group.every((id) => said(id).length >= cards.length);
    return {
      code, joined: true, isHost: true, ended: n.ended, total: cards.length,
      cards: cards.filter((c) => !said(me.id).some((v) => v.item === c.id)),
      people: n.group.map((id) => ({ id, name: nameOf(id), here: true, voted: said(id).length, isMe: id === me.id, isHost: id === me.id })),
      match,
      closest: !match && done ? cards.map((c) => ({ ...c, yes: yes(c.id) })).filter((c) => c.yes > 0).sort((a, b) => b.yes - a.yes).slice(0, 3) : undefined,
    };
  };
  const send = (res: express.Response, code: string) => {
    const s = state(code);
    if (s) res.json(s);
    else res.status(404).json({ error: 'not_found', message: 'There’s no movie night with that code.' });
  };
  app.get('/api/movie-night', json(() => ({
    me,
    people: people.slice(1),
    devices: DEVICES.slice(0, 3).map((x) => ({ key: x, device: x, client: 'Jellyfin' })),
    nights: [...nights].filter(([, n]) => !n.ended).map(([code, n]) => ({ code, host: me.name, people: n.group.map(nameOf), matched: !!state(code)?.match })),
  })));
  app.post('/api/movie-night', (req, res) => {
    const code = `DEM${100 + nights.size}`;
    nights.set(code, { group: [me.id, ...((req.body?.people as string[]) ?? [])], votes: [], skipped: [], ended: false });
    res.json({ code });
  });
  app.get('/api/movie-night/:code', (req, res) => send(res, String(req.params.code)));
  app.post('/api/movie-night/:code/:action', (req, res) => {
    const code = String(req.params.code);
    const n = nights.get(code);
    if (n) {
      const action = req.params.action;
      if (action === 'vote') {
        n.votes.push({ user: me.id, item: String(req.body.item), yes: !!req.body.yes });
        // The others swipe along, and mostly like the fourth and later ones.
        for (const id of n.group.slice(1)) n.votes.push({ user: id, item: String(req.body.item), yes: d.rng(`${id}${req.body.item}`)() < 0.6 });
      }
      if (action === 'leave') n.group = n.group.filter((x) => x !== req.body.id);
      const match = state(code)?.match;
      if (action === 'continue' && match) n.skipped.push(match.id);
      if (action === 'end') n.ended = true;
    }
    send(res, code);
  });

  /* ----------------------------- leaving soon --------------------------- */

  let leaving = [['Ember & Ash', 2, 61], ['Paper Kingdoms', 5, 24], ['Copper Valley', 9, 142], ['Lanterns Over Kessa', 12, 38], ['The Long Winter', 13, 96], ['Northbound', 14, 19]].map(([title, days, gb], i) => {
    const t = [...d.movies, ...d.series].find((x) => x.title === title)!;
    return { id: i + 1, kind: t.kind, title: t.title, year: t.year, tmdbId: d.tmdbOf(t.title), poster: d.poster(t.title), size: Number(gb) * GB, leavesAt: iso(Date.now() + Number(days) * DAY - HOUR) };
  });
  const settings = { enabled: true, unwatchedDays: 365, graceDays: 14, shelf: 10, kinds: 'both', minSizeGb: 10, whenFull: null as number | null };
  const history = [
    { id: 90, title: 'Velvet Static', year: 2026, kind: 'movie', size: 22 * GB, status: 'kept', at: iso(Date.now() - 2 * DAY), by: 'Maya' },
    { id: 89, title: 'Low Tide', year: 2023, kind: 'series', size: 88 * GB, status: 'rescued', at: iso(Date.now() - 4 * DAY), note: 'watched' },
    { id: 88, title: 'Iron Bloom', year: 2026, kind: 'movie', size: 54 * GB, status: 'removed', at: iso(Date.now() - 6 * DAY) },
  ];
  const leavingStatus = () => ({ settings, running: false, lastRun: iso(Date.now() - 3 * HOUR), history });
  app.get('/api/leaving', json(() => ({ enabled: settings.enabled, items: settings.enabled ? leaving : [] })));
  app.get('/api/leaving/settings', json(leavingStatus));
  app.put('/api/leaving/settings', (req, res) => {
    Object.assign(settings, req.body);
    res.json(leavingStatus());
  });
  app.post('/api/leaving/preview', json(() => ({ total: 23, size: 812 * GB, waiting: false, items: leaving.map((x) => ({ key: String(x.id), ...x })) })));
  app.post('/api/leaving/:id/keep', (req, res) => {
    const item = leaving.find((x) => x.id === Number(req.params.id));
    if (item) history.unshift({ id: item.id, title: item.title, year: item.year, kind: item.kind, size: item.size, status: 'kept', at: iso(Date.now()), by: me.name });
    leaving = leaving.filter((x) => x !== item);
    res.json({ ok: true });
  });

  /* ------------------------------- journey ------------------------------ */

  const now = Date.now();
  const approved = { status: 'approved' as const, createdAt: now - 9 * DAY, decidedAt: now - 8.9 * DAY, decidedBy: 'Alex' };
  const radarr = { name: 'Radarr', monitored: true, complete: false, released: true, added: now - 8.9 * DAY, history: [] };
  const journeys: Record<string, JourneyFacts> = {
    'Iron Bloom': { now, request: approved, app: { ...radarr, lastSearch: now - 3 * HOUR } },
    'Velvet Static': { now, request: approved, app: { ...radarr, lastSearch: now - 2 * HOUR, history: [{ type: 'grabbed', at: now - HOUR, detail: 'Velvet.Static.2026.1080p.WEB-DL' }], queue: { phase: 'downloading', percent: 64, eta: iso(now + 24 * 60_000) } } },
    'The Last Lighthouse': { now, request: approved, app: { ...radarr, released: false, releaseDate: now + 40 * DAY } },
  };
  app.get('/api/requests/journey/:type/:id', json((req) => {
    const title = req.params.type === 'movie' ? Object.keys(journeys).find((x) => d.tmdbOf(x) === Number(req.params.id)) : undefined;
    return { canCheck: true, journeys: title ? [{ id: `j-${d.slug(title)}`, requestedBy: 'Maya', is4k: false, seasons: [], instance: 'radarr', ...buildJourney(journeys[title]!) }] : [] };
  }));
  app.post('/api/requests/journey/check', json(() => ({
    app: 'Radarr', total: 17, accepted: 0,
    reasons: [
      { kind: 'quality', count: 9, example: 'CAM is not wanted in profile' },
      { kind: 'size', count: 5, example: '31.2 GB is larger than maximum allowed 20 GB' },
      { kind: 'seeders', count: 3, example: 'Not enough seeders: 0. Minimum seeders: 1' },
    ],
  })));

  /* --------------------------------- ask -------------------------------- */

  const ask = { provider: 'claude', members: false, claudeModel: 'claude-opus-5-6', localUrl: '', localModel: '', ready: true, models: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'], claudeKeyHint: '…demo' };
  app.get('/api/ask/settings', json(() => ask));
  app.put('/api/ask/settings', (req, res) => {
    const { claudeKey: _c, localKey: _l, ...rest } = req.body ?? {};
    res.json(Object.assign(ask, rest));
  });
  app.post('/api/ask', (req, res) => {
    const short = /90|unseen|haven.t/i.test(String(req.body?.question));
    setTimeout(
      () =>
        res.json(
          short
            ? { answer: 'Three movies under 90 minutes you haven’t seen:\n\n• The Glass Meridian (88 min, rated 8.1)\n• Paper Kingdoms (89 min, rated 8.0)\n• Small Hours (86 min, rated 7.1)\n\nAll three play directly on your Living Room TV.', looked: ['find_unseen_movies'] }
            : { answer: 'The server was the bottleneck. From 21:14 to 21:52 it converted Quiet Orbit from 4K to 1080p for the Bedroom Chromecast at 0.8× speed, so playback kept catching up with it.\n\nThe Chromecast can’t play the movie’s HDR format. A 1080p copy would play directly.', looked: ['stream_problems', 'watch_history'] },
        ),
      900,
    );
  });

  /* ------------------------------- what-if ------------------------------ */

  app.get('/api/storage/what-if', json(() => {
    const files: MediaFileSize[] = [];
    for (let i = 0; i < 60; i++) {
      const m = d.movies[i % d.movies.length]!;
      const r = d.rng(`file-${i}`);
      const [resolution, remux, codec, perHour] = ([[2160, true, 'HEVC', 27], [2160, false, 'HEVC', 11], [1080, true, 'AVC', 14], [1080, false, 'x264', 5], [1080, false, 'x265', 2.6]] as const)[Math.floor(r() * 5)]!;
      const minutes = 90 + Math.floor(r() * 50);
      const part = Math.floor(i / d.movies.length);
      files.push({ key: `m${i}`, title: part ? `${m.title} ${part + 1}` : m.title, year: m.year - part, kind: 'movie', tmdbId: d.tmdbOf(m.title), poster: d.poster(m.title), size: (minutes / 60) * perHour * GB, minutes, resolution, remux, codec, volume: 'inf:pool' });
    }
    return {
      checkedAt: iso(Date.now()), failed: [], files: files.length, scenarios: whatIf(files),
      volumes: [{ key: 'inf:pool', label: 'Media pool', used: 33.6 * 1024 * GB, total: 48 * 1024 * GB, growthPerDay: 9 * GB, daysLeft: 1638 }],
    };
  }));

  /* -------------------------- pre-fetch and metrics --------------------- */

  const prefetch = { enabled: true, episodesLeft: 2 };
  const prefetchStatus = () => ({ settings: prefetch, ready: true, log: [{ title: 'Signal Fire', season: 3, at: iso(Date.now() - 20 * HOUR), missing: 8 }, { title: 'Kitchen Brigade', season: 2, at: iso(Date.now() - 5 * DAY), missing: 10 }] });
  app.get('/api/prefetch', json(prefetchStatus));
  app.put('/api/prefetch', (req, res) => {
    Object.assign(prefetch, req.body);
    res.json(prefetchStatus());
  });
  const metrics = { enabled: false, tokenSet: false };
  app.get('/api/metrics/settings', json(() => metrics));
  app.put('/api/metrics/settings', (req, res) => {
    metrics.enabled = !!req.body?.enabled;
    const first = metrics.enabled && !metrics.tokenSet;
    metrics.tokenSet ||= metrics.enabled;
    res.json({ ...metrics, token: first ? 'sfm_demo-token' : undefined });
  });
  app.post('/api/metrics/token', json(() => ({ ...metrics, token: 'sfm_another-demo-token' })));

  /* ------------------------------- ambient ------------------------------ */

  app.get('/api/ambient', json(() => {
    const at = (day: number, h: number) => iso(new Date().setHours(h, 0, 0, 0) + day * DAY);
    return {
      arriving: [
        { title: 'Signal Fire S02E07', start: at(0, 9), allDay: false, kind: 'episode', here: true },
        { title: 'Atlas Station S01E04', start: at(0, 21), allDay: false, kind: 'episode', here: false },
        { title: 'Kitchen Brigade S02E01', start: at(1, 20), allDay: false, kind: 'episode', here: false },
        { title: 'The Last Lighthouse', start: at(1, 12).slice(0, 10), allDay: true, kind: 'movie', here: false },
      ],
      downloads: [
        { title: 'Velvet Static', poster: d.poster('Velvet Static'), progress: 0.64, eta: iso(Date.now() + 24 * 60_000) },
        { title: 'Low Tide', subtitle: 'S02E03', poster: d.poster('Low Tide'), progress: 0.22, eta: iso(Date.now() + 71 * 60_000) },
      ],
      storage: [{ label: 'Media pool', usage: 0.86, daysLeft: 74 }],
    };
  }));
}
