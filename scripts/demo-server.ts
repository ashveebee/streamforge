/**
 * StreamForge demo API.
 *
 * Serves realistic, entirely fictional data in the same shapes as the real
 * backend, so the UI can be explored (and the README screenshots re-created)
 * without a Jellyfin server or any *arr services. All titles, people and
 * artwork are made up; artwork is generated SVG.
 *
 *   npm run demo      → UI on http://localhost:5173, already signed in
 */
import express from 'express';
import { analyse, findIncidents } from '../server/services/diagnosis/analyse.js';
import { demoTicks } from './demo-diagnosis.js';
import { mountConfigure } from './demo-configure.js';
import { mountFeatures } from './demo-features.js';
import { demoLibrary, demoProfiles } from './demo-playability.js';
import { parseNotes } from '../server/services/updates.js';
import { VERSION as APP_VERSION } from '../server/version.js';
import { libraryReport, statusOf, titleReport } from '../server/services/playability/report.js';
import { scoreReleases } from '../server/services/playability/releases.js';
import type {
  ActivityEntry,
  AutoImportEntry,
  AutoImportStatus,
  CleanupStatus,
  NotificationsStatus,
  MemberAccess,
  DownloadSnapshot,
  HealthSnapshot,
  HostSnapshot,
  InfinidiskOverview,
  JellyfinOverview,
  LatestItem,
  NowPlaying,
  PlayDay,
  ProwlarrOverview,
  QueueItem,
  RadarrOverview,
  SeerrOverview,
  SeerrRequest,
  ServiceHealth,
  ServiceId,
  ServiceSettingsView,
  SonarrOverview,
  UpcomingItem,
} from '../src/lib/types.js';

const PORT = Number(process.env.DEMO_PORT ?? 4010);
// Each install watches one media server, so the demo shows one: Jellyfin by
// default, or Plex/Emby with DEMO_MAIN. (Leftover multi-server data below is
// filtered out by SINGLE.)
const SINGLE = true;
// DEMO_APPS=1 shows setup step 2 ("Set up your apps") partway through.
const APPS_SETUP = process.env.DEMO_APPS === '1';
const APPS_CONNECTED = new Set<ServiceId>(['jellyfin', 'sonarr', 'seerr']);
/** The label the demo OpenSubsonic server goes by; it replaces the generic name in the GUI. */
const SUBSONIC_NAME = 'Homelab Music';
// DEMO_REQUESTS=own uses StreamForge's own requests instead of Seerr.
const OWN_REQUESTS = process.env.DEMO_REQUESTS === 'own';
const START = Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const GB = 1024 ** 3;
const TB = 1024 ** 4;

/* -------------------------------------------------------------------------- */
/* Deterministic randomness                                                    */
/* -------------------------------------------------------------------------- */

function hash(s: string) {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}
function rng(seed: string | number) {
  let a = typeof seed === 'number' ? seed : hash(seed);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();

/* -------------------------------------------------------------------------- */
/* Catalogue (all fictional)                                                   */
/* -------------------------------------------------------------------------- */

interface Title {
  title: string;
  year: number;
  kind: 'movie' | 'series';
  genres: string[];
  rating: number;
  network?: string;
  overview: string;
}

const MOVIES: Title[] = [
  { title: 'The Glass Meridian', year: 2025, kind: 'movie', genres: ['Sci-Fi', 'Mystery'], rating: 8.1, overview: 'A cartographer of collapsing timelines must chart a way home before her map forgets her.' },
  { title: 'Neon Harbor', year: 2024, kind: 'movie', genres: ['Thriller', 'Crime'], rating: 7.6, overview: 'A dockside fixer takes one last job in a city that never turns its lights off.' },
  { title: 'Saltwind', year: 2025, kind: 'movie', genres: ['Drama', 'Adventure'], rating: 7.9, overview: 'Three sisters sail their late father’s boat across an ocean he never finished crossing.' },
  { title: 'Quiet Orbit', year: 2024, kind: 'movie', genres: ['Sci-Fi', 'Drama'], rating: 8.4, overview: 'The last engineer aboard a silent station starts hearing music from the dark side of the moon.' },
  { title: 'Ember & Ash', year: 2023, kind: 'movie', genres: ['Fantasy', 'Action'], rating: 7.2, overview: 'A disgraced fire-keeper and a thief steal back the flame that keeps their valley alive.' },
  { title: 'The Last Lighthouse', year: 2026, kind: 'movie', genres: ['Horror', 'Mystery'], rating: 6.9, overview: 'A keeper takes a winter post on an island where the light must never go out.' },
  { title: 'Paper Kingdoms', year: 2023, kind: 'movie', genres: ['Animation', 'Family'], rating: 8.0, overview: 'Origami creatures come to life to save the bookshop that folded them.' },
  { title: 'Northbound', year: 2025, kind: 'movie', genres: ['Drama'], rating: 7.4, overview: 'Estranged brothers drive their grandmother’s ashes to the top of the world.' },
  { title: 'Velvet Static', year: 2026, kind: 'movie', genres: ['Music', 'Romance'], rating: 7.0, overview: 'Two late-night radio hosts fall for each other’s voices without ever meeting.' },
  { title: 'Iron Bloom', year: 2026, kind: 'movie', genres: ['Action', 'Sci-Fi'], rating: 7.3, overview: 'In a city of machines, a gardener grows the first living flower in a century.' },
  { title: 'Lanterns Over Kessa', year: 2024, kind: 'movie', genres: ['Adventure'], rating: 7.7, overview: 'A balloon courier delivers letters across a war that everyone else has forgotten.' },
  { title: 'Small Hours', year: 2025, kind: 'movie', genres: ['Comedy', 'Drama'], rating: 7.1, overview: 'A night-shift pharmacist and her regulars try to save the store from closing.' },
];

const SERIES: Title[] = [
  { title: 'Signal Fire', year: 2024, kind: 'series', genres: ['Drama', 'Thriller'], rating: 8.6, network: 'Northlight', overview: 'Wildfire lookouts uncover a conspiracy hidden in the smoke.' },
  { title: 'The Cartographers', year: 2025, kind: 'series', genres: ['Mystery', 'Fantasy'], rating: 8.3, network: 'Atlas+', overview: 'Mapmakers discover a town that appears on only one map in the world.' },
  { title: 'Low Tide', year: 2023, kind: 'series', genres: ['Crime', 'Drama'], rating: 8.0, network: 'Harbor TV', overview: 'A coastal detective reopens the case that drowned her career.' },
  { title: 'Starfall Academy', year: 2025, kind: 'series', genres: ['Sci-Fi', 'Animation'], rating: 8.2, network: 'Orbit Kids', overview: 'Cadets at a school built inside a comet learn to steer it home.' },
  { title: 'Copper Valley', year: 2022, kind: 'series', genres: ['Western', 'Drama'], rating: 7.8, network: 'Frontier', overview: 'Rival mining families share one river and a century of grudges.' },
  { title: 'Atlas Station', year: 2026, kind: 'series', genres: ['Sci-Fi'], rating: 8.5, network: 'Atlas+', overview: 'Life, politics and murder on the first city at the bottom of the sea.' },
  { title: 'Kitchen Brigade', year: 2024, kind: 'series', genres: ['Comedy'], rating: 7.9, network: 'Northlight', overview: 'A burned-out chef takes over her uncle’s chaotic seaside diner.' },
  { title: 'The Long Winter', year: 2023, kind: 'series', genres: ['Drama', 'History'], rating: 8.1, network: 'Frontier', overview: 'A mountain village survives the year the sun didn’t rise.' },
];

const ALL = [...MOVIES, ...SERIES];
const byTitle = new Map(ALL.map((t) => [slug(t.title), t]));
const find = (title: string) => byTitle.get(slug(title))!;
/** Fictional TMDB ids for the demo catalogue. */
const tmdbOf = (title: string) => 1000 + ALL.findIndex((t) => slug(t.title) === slug(title));
/** A demo title's details page, when it's in the demo catalogue. */
const titleLink = (title: string) => (byTitle.has(slug(title)) ? `/media/${find(title).kind === 'series' ? 'tv' : 'movie'}/${tmdbOf(title)}` : undefined);

const USERS = [
  { id: 'u-alex', name: 'Alex', isAdmin: true },
  { id: 'u-maya', name: 'Maya', isAdmin: false },
  { id: 'u-jonah', name: 'Jonah', isAdmin: false },
  { id: 'u-priya', name: 'Priya', isAdmin: false },
  { id: 'u-leo', name: 'Leo', isAdmin: false },
  { id: 'u-sam', name: 'Sam', isAdmin: true },
];

/* -------------------------------------------------------------------------- */
/* Generated artwork                                                           */
/* -------------------------------------------------------------------------- */

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Layered landscape silhouette path across a width. */
function ridge(r: () => number, w: number, h: number, base: number, amp: number) {
  const pts: string[] = [`M0 ${h}`, `L0 ${base}`];
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    const x = (w / steps) * i;
    const y = base - amp * (0.3 + r() * 0.7) + (i % 2 ? 0 : amp * 0.35);
    const cx = x - w / steps / 2;
    pts.push(`Q${cx.toFixed(0)} ${(y - amp * r() * 0.5).toFixed(0)} ${x.toFixed(0)} ${y.toFixed(0)}`);
  }
  pts.push(`L${w} ${h}`, 'Z');
  return pts.join(' ');
}

function art(seed: string, shape: 'poster' | 'backdrop' | 'wide', title?: string, subtitle?: string) {
  const r = rng(seed);
  const [w, h] = shape === 'poster' ? [600, 900] : shape === 'wide' ? [960, 540] : [1920, 1080];
  const hue = Math.floor(r() * 360);
  const hue2 = (hue + 30 + Math.floor(r() * 80)) % 360;
  const sky1 = `hsl(${hue} 70% ${18 + r() * 10}%)`;
  const sky2 = `hsl(${hue2} 75% ${42 + r() * 14}%)`;
  const sunX = w * (0.25 + r() * 0.5);
  const sunY = h * (shape === 'poster' ? 0.32 : 0.38);
  const sunR = Math.min(w, h) * (0.12 + r() * 0.1);
  const layers = [0.62, 0.72, 0.84]
    .map((f, i) => {
      const l = 8 + i * 4;
      return `<path d="${ridge(r, w, h, h * f, h * (0.16 - i * 0.03))}" fill="hsl(${hue} 45% ${l}%)" opacity="${0.75 + i * 0.1}"/>`;
    })
    .join('');
  const stars = Array.from({ length: 40 }, () => `<circle cx="${(r() * w).toFixed(0)}" cy="${(r() * h * 0.5).toFixed(0)}" r="${(r() * 1.6 + 0.3).toFixed(1)}" fill="#fff" opacity="${(r() * 0.6 + 0.2).toFixed(2)}"/>`).join('');
  const text =
    shape === 'poster' && title
      ? `<rect y="${h * 0.66}" width="${w}" height="${h * 0.34}" fill="url(#fade)"/>
         <text x="${w / 2}" y="${h * 0.86}" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="${title.length > 16 ? 44 : 56}" font-weight="700" letter-spacing="2" fill="#fff">${esc(title.toUpperCase())}</text>
         ${subtitle ? `<text x="${w / 2}" y="${h * 0.92}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="22" letter-spacing="6" fill="#fff" opacity="0.7">${esc(subtitle)}</text>` : ''}`
      : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky1}"/><stop offset="0.7" stop-color="${sky2}"/></linearGradient>
    <radialGradient id="glow"><stop offset="0" stop-color="hsl(${hue2} 100% 85%)" stop-opacity="0.95"/><stop offset="0.35" stop-color="hsl(${hue2} 100% 70%)" stop-opacity="0.45"/><stop offset="1" stop-color="hsl(${hue2} 100% 60%)" stop-opacity="0"/></radialGradient>
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.75"/></linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#sky)"/>
  ${stars}
  <circle cx="${sunX}" cy="${sunY}" r="${sunR * 3}" fill="url(#glow)"/>
  <circle cx="${sunX}" cy="${sunY}" r="${sunR * 0.55}" fill="hsl(${hue2} 100% 88%)"/>
  ${layers}
  ${text}
</svg>`;
}

const poster = (t: string) => `/api/demo/art/poster/${slug(t)}.svg`;
const backdropUrl = (t: string) => `/api/demo/art/backdrop/${slug(t)}.svg`;
/** Jellyfin-style artwork reference; served by the image route below. */
const jfArt = (t: string, type: 'Primary' | 'Backdrop' | 'Thumb') => ({ itemId: slug(t), type, tag: 'demo' });

/* -------------------------------------------------------------------------- */
/* Jellyfin                                                                    */
/* -------------------------------------------------------------------------- */

interface Stream {
  user: (typeof USERS)[number];
  title: string;
  episode?: { season: number; number: number; name: string };
  runtimeMin: number;
  startedMinAgo: number;
  paused?: boolean;
  client: string;
  device: string;
  resolution: string;
  hdr?: string;
  videoCodec: string;
  audio: string;
  transcode?: NowPlaying['transcode'];
  /** Set for streams on an extra media server. */
  server?: { id: string; name: string; type: 'emby' | 'plex' };
}

/** Extra media servers in the demo: an Emby and a Plex server next to the main Jellyfin one. */
const EMBY = { id: 'emby-office', name: 'Office', type: 'emby' as const };
const PLEX = { id: 'plex-cabin', name: 'Cabin', type: 'plex' as const };

const STREAMS: Stream[] = [
  {
    user: USERS[1]!,
    title: 'Signal Fire',
    episode: { season: 2, number: 5, name: 'The Smoke Line' },
    runtimeMin: 54,
    startedMinAgo: 31,
    client: 'Jellyfin Android TV',
    device: 'Living Room TV',
    resolution: '4K',
    hdr: 'Dolby Vision',
    videoCodec: 'HEVC',
    audio: 'EAC3 5.1',
  },
  {
    user: USERS[2]!,
    title: 'Quiet Orbit',
    runtimeMin: 128,
    startedMinAgo: 47,
    client: 'Jellyfin Web',
    device: 'Firefox on Linux',
    resolution: '1080p',
    videoCodec: 'HEVC',
    audio: 'TrueHD 7.1',
    transcode: {
      videoCodec: 'h264',
      audioCodec: 'aac',
      container: 'ts',
      bitrate: 12_000_000,
      resolution: '1080p',
      framerate: 23.976,
      isVideoDirect: false,
      isAudioDirect: false,
      completion: 62,
      hwAccel: 'VAAPI',
      reasons: ['VideoCodecNotSupported', 'AudioCodecNotSupported'],
    },
  },
  {
    user: USERS[3]!,
    title: 'The Cartographers',
    episode: { season: 1, number: 3, name: 'Here Be Dragons' },
    runtimeMin: 48,
    startedMinAgo: 12,
    paused: true,
    client: 'Jellyfin iOS',
    device: 'iPad',
    resolution: '1080p',
    hdr: 'HDR10',
    videoCodec: 'HEVC',
    audio: 'AAC 2.0',
  },
  {
    user: USERS[4]!,
    title: 'Low Tide',
    episode: { season: 3, number: 4, name: 'Undertow' },
    runtimeMin: 52,
    startedMinAgo: 18,
    client: 'Plex for Apple TV',
    device: 'Cabin Apple TV',
    resolution: '4K',
    hdr: 'HDR10',
    videoCodec: 'HEVC',
    audio: 'EAC3 5.1',
    server: PLEX,
  },
  {
    user: USERS[5]!,
    title: 'Northbound',
    runtimeMin: 112,
    startedMinAgo: 64,
    client: 'Emby Theater',
    device: 'Office PC',
    resolution: '1080p',
    videoCodec: 'H264',
    audio: 'AC3 5.1',
    server: EMBY,
  },
];

function nowPlaying(): NowPlaying[] {
  const order = [STREAMS[0]!, STREAMS[3]!, STREAMS[1]!, STREAMS[4]!, STREAMS[2]!];
  return order.map((s, i) => {
    const t = find(s.title);
    const runtimeMs = s.runtimeMin * MIN;
    const elapsed = s.paused ? s.startedMinAgo * MIN : s.startedMinAgo * MIN + (Date.now() - START);
    const positionMs = elapsed % runtimeMs;
    const art = (type: 'Primary' | 'Backdrop' | 'Thumb') => ({ ...jfArt(t.title, type), ...(s.server ? { server: s.server.id } : {}) });
    return {
      sessionId: `demo-session-${i}`,
      ...(s.server ? { server: s.server.id, serverName: s.server.name, serverType: s.server.type } : {}),
      user: { id: s.user.id, name: s.user.name },
      client: s.client,
      device: s.device,
      appVersion: s.server?.type === 'plex' ? '8.45' : s.server ? '3.0.20' : '10.11.2',
      lastActivity: iso(5_000),
      item: {
        id: `${slug(s.title)}${s.episode ? `-s${s.episode.season}e${s.episode.number}` : ''}`,
        type: s.episode ? 'Episode' : 'Movie',
        mediaType: 'Video',
        title: s.episode ? s.episode.name : t.title,
        seriesName: s.episode ? t.title : undefined,
        seasonNumber: s.episode?.season,
        episodeNumber: s.episode?.number,
        year: t.year,
        overview: t.overview,
        genres: t.genres,
        officialRating: s.episode ? 'TV-14' : 'PG-13',
        communityRating: t.rating,
        runtimeMs,
        resolution: s.resolution,
        hdr: s.hdr,
        videoCodec: s.videoCodec,
        audio: s.audio,
        poster: art('Primary'),
        backdrop: art('Backdrop'),
        thumb: art('Thumb'),
      },
      state: {
        positionMs,
        progress: positionMs / runtimeMs,
        isPaused: !!s.paused,
        isMuted: false,
        playMethod: s.transcode ? 'Transcode' : 'DirectPlay',
      },
      transcode: s.transcode,
    };
  });
}

/** The extra server a demo request asks for with `?instance=`, if any. */
function demoServer(req: express.Request) {
  const id = req.query.instance;
  return id === EMBY.id ? EMBY : id === PLEX.id ? PLEX : undefined;
}

function extraOverview(srv: typeof EMBY | typeof PLEX): JellyfinOverview {
  const plex = srv.type === 'plex';
  const streams = STREAMS.filter((s) => s.server?.id === srv.id).length;
  return {
    server: plex
      ? { name: 'Cabin', version: '1.41.2', os: 'Linux 6.8', hasUpdateAvailable: true, hasPendingRestart: false }
      : { name: 'Office', version: '4.8.10', os: 'Windows 11', architecture: 'X64', hasUpdateAvailable: false, hasPendingRestart: false },
    counts: plex
      ? { movies: 412, series: 64, episodes: 2310, albums: 0, songs: 0, artists: 0, books: 0, musicVideos: 0, collections: 0 }
      : { movies: 236, series: 31, episodes: 1180, albums: 52, songs: 690, artists: 40, books: 0, musicVideos: 0, collections: 12 },
    libraries: plex
      ? [
          { id: '1', name: 'Films', type: 'movies', locations: ['/data/films'], itemCount: 412, refreshing: false, image: jfArt('Saltwind', 'Backdrop') },
          { id: '2', name: 'Television', type: 'tvshows', locations: ['/data/tv'], itemCount: 64, refreshing: false, image: jfArt('Low Tide', 'Backdrop') },
        ]
      : [
          { id: '101', name: 'Movies', type: 'movies', locations: ['D:\\Movies'], itemCount: 236, refreshing: false, image: jfArt('Northbound', 'Backdrop') },
          { id: '102', name: 'Shows', type: 'tvshows', locations: ['D:\\Shows'], itemCount: 31, refreshing: false, image: jfArt('Kitchen Brigade', 'Backdrop') },
          { id: '103', name: 'Music', type: 'music', locations: ['D:\\Music'], itemCount: 52, refreshing: false, image: jfArt('Velvet Static', 'Backdrop') },
        ],
    users: {
      total: plex ? 3 : 2,
      active24h: plex ? 2 : 1,
      list: (plex ? [USERS[0]!, USERS[4]!, USERS[1]!] : [USERS[5]!, USERS[0]!]).map((u, i) => ({
        id: u.id,
        name: u.name,
        isAdmin: i === 0,
        lastActivity: iso([5, 18, 30 * 60][i]! * MIN),
      })),
    },
    sessions: { active: streams + 1, streams, transcoding: 0, directPlay: streams },
  };
}

function jellyfinOverview(): JellyfinOverview {
  return {
    server: { name: 'Homelab', version: '10.11.2', os: 'Linux', architecture: 'X64', hasUpdateAvailable: false, hasPendingRestart: false },
    counts: { movies: 1284, series: 212, episodes: 9640, albums: 486, songs: 7213, artists: 391, books: 0, musicVideos: 0, collections: 38 },
    libraries: [
      { id: 'lib-movies', name: 'Movies', type: 'movies', locations: ['/media/movies'], itemCount: 1284, refreshing: false, image: jfArt('Lanterns Over Kessa', 'Backdrop') },
      { id: 'lib-shows', name: 'TV Shows', type: 'tvshows', locations: ['/media/tv'], itemCount: 212, refreshing: true, refreshProgress: 64, image: jfArt('Atlas Station', 'Backdrop') },
      { id: 'lib-music', name: 'Music', type: 'music', locations: ['/media/music'], itemCount: 486, refreshing: false, image: jfArt('Velvet Static', 'Backdrop') },
      { id: 'lib-kids', name: 'Kids', type: 'mixed', locations: ['/media/kids'], itemCount: 174, refreshing: false, image: jfArt('Paper Kingdoms', 'Backdrop') },
    ],
    users: {
      total: USERS.length,
      active24h: 4,
      list: USERS.map((u, i) => ({ id: u.id, name: u.name, isAdmin: u.isAdmin, lastActivity: iso([2, 1, 1, 3, 26 * 60, 9 * 60][i]! * MIN) })),
    },
    sessions: { active: 5, streams: STREAMS.filter((s) => !s.server).length, transcoding: 1, directPlay: 2 },
  };
}

const LATEST_ORDER = ['Iron Bloom', 'Atlas Station', 'The Last Lighthouse', 'Velvet Static', 'Kitchen Brigade', 'The Glass Meridian', 'Saltwind', 'Starfall Academy', 'Northbound', 'Small Hours', 'Neon Harbor', 'Low Tide'];

function latest(server?: string): LatestItem[] {
  const names = server === PLEX.id ? ['Saltwind', 'Low Tide', 'Neon Harbor', 'Iron Bloom', 'Atlas Station', 'Small Hours'] : server === EMBY.id ? ['Northbound', 'Kitchen Brigade', 'Velvet Static', 'The Glass Meridian', 'Starfall Academy'] : LATEST_ORDER;
  return names.map((name, i) => {
    const t = find(name);
    return {
      id: slug(name),
      type: t.kind === 'movie' ? 'Movie' : 'Series',
      title: t.title,
      subtitle: t.kind === 'series' ? `${1 + (i % 3)} new episodes` : t.genres.join(' · '),
      year: t.year,
      added: iso((i * 7 + 2) * HOUR),
      rating: t.rating,
      poster: jfArt(name, 'Primary'),
      backdrop: jfArt(name, 'Backdrop'),
      thumb: jfArt(name, 'Thumb'),
    };
  });
}

function extraActivity(srv: typeof EMBY | typeof PLEX): ActivityEntry[] {
  const e: [string, string, string, number, string?][] =
    srv.type === 'plex'
      ? [
          ['Leo watched Low Tide S3·E4', 'VideoPlayback', 'Information', 18, 'u-leo'],
          ['Alex watched Saltwind', 'VideoPlayback', 'Information', 5 * 60, 'u-alex'],
          ['Maya watched Atlas Station S1·E3', 'VideoPlayback', 'Information', 30 * 60, 'u-maya'],
          ['Leo watched Low Tide S3·E3', 'VideoPlayback', 'Information', 26 * 60, 'u-leo'],
        ]
      : [
          ['Sam is playing Northbound on Office PC', 'VideoPlayback', 'Information', 64, 'u-sam'],
          ['Sam successfully authenticated', 'AuthenticationSucceeded', 'Information', 66, 'u-sam'],
          ['Kitchen Brigade - S2E1 was added to Shows', 'ItemAdded', 'Information', 7 * 60],
          ['Scan Media Library completed', 'TaskCompleted', 'Information', 8 * 60],
        ];
  return e.map(([name, type, severity, minAgo, userId], i) => ({ id: 500 - i, name, type, severity, date: iso(minAgo * MIN), userId }));
}

function activity(): ActivityEntry[] {
  const e: [string, string, string, number, string?][] = [
    ['Maya is playing Signal Fire - S2E5 - The Smoke Line on Living Room TV', 'VideoPlayback', 'Information', 31, 'u-maya'],
    ['Jonah is playing Quiet Orbit on Firefox on Linux', 'VideoPlayback', 'Information', 47, 'u-jonah'],
    ['Priya successfully authenticated', 'AuthenticationSucceeded', 'Information', 58, 'u-priya'],
    ['Iron Bloom was added to Movies', 'ItemAdded', 'Information', 2 * 60],
    ['Leo has finished playing Starfall Academy - S1E8', 'VideoPlaybackStopped', 'Information', 3 * 60, 'u-leo'],
    ['Scan Media Library completed', 'TaskCompleted', 'Information', 4 * 60],
    ['Subtitles failed to download for Low Tide - S3E2', 'SubtitleDownloadFailure', 'Warning', 6 * 60],
    ['Atlas Station - S1E4 was added to TV Shows', 'ItemAdded', 'Information', 9 * 60],
    ['Sam successfully authenticated', 'AuthenticationSucceeded', 'Information', 9 * 60 + 5, 'u-sam'],
    ['Failed login attempt from 203.0.113.24', 'AuthenticationFailed', 'Error', 14 * 60],
  ];
  return e.map(([name, type, severity, minAgo, userId], i) => ({ id: 1000 - i, name, type, severity, date: iso(minAgo * MIN), userId }));
}

function plays(): PlayDay[] {
  const r = rng('plays');
  return Array.from({ length: 30 }, (_, i) => {
    const d = new Date(Date.now() - (29 - i) * DAY);
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    const plays = Math.round(14 + r() * 12 + (weekend ? 14 : 0) + i * 0.3);
    return { date: d.toISOString().slice(0, 10), plays, users: Math.min(USERS.length, 2 + Math.round(r() * 3) + (weekend ? 1 : 0)) };
  });
}

/* -------------------------------------------------------------------------- */
/* Health, host, downloads                                                     */
/* -------------------------------------------------------------------------- */

const VERSIONS: Record<ServiceId, string> = {
  jellyfin: '10.11.2',
  sonarr: '4.0.15.2941',
  radarr: '6.0.4.10291',
  prowlarr: '2.1.5.5216',
  seerr: '3.0.1',
  infinidisk: '2.0.0',
  bazarr: '1.5.3',
  lidarr: '2.13.3.4711',
  readarr: '0.4.18.2805',
  whisparr: '3.0.0.1093',
  tdarr: '2.45.01',
  unmanic: '0.3.0',
  audiobookshelf: '2.30.0',
  opensubsonic: '1.16.1',
  autobrr: '1.68.0',
  spokarr: '1.4.0',
  shoko: '6.0.1',
};
const BASE_MS: Record<ServiceId, number> = { jellyfin: 38, sonarr: 64, radarr: 71, prowlarr: 112, seerr: 55, infinidisk: 22, bazarr: 48, lidarr: 69, readarr: 83, whisparr: 77, tdarr: 41, unmanic: 36, audiobookshelf: 29, opensubsonic: 31, autobrr: 18, spokarr: 24, shoko: 33 };

function health(): HealthSnapshot {
  const now = Date.now();
  const services: ServiceHealth[] = (Object.keys(VERSIONS) as ServiceId[]).map((id) => {
    const r = rng(id);
    const history = Array.from({ length: 60 }, (_, i) => ({
      t: now - (59 - i) * 30_000,
      ms: Math.round(BASE_MS[id] * (0.75 + r() * 0.5) + (r() > 0.95 ? BASE_MS[id] * 2 : 0)),
    }));
    const issues: ServiceHealth['issues'] =
      id === 'prowlarr'
        ? [{ level: 'warning', message: 'Indexers unavailable due to failures for more than 6 hours: Stormfront', source: 'IndexerLongTermStatusCheck' }]
        : id === 'sonarr'
          ? [{ level: 'info', message: 'New update is available', source: 'UpdateCheck' }]
          : [];
    return {
      id,
      kind: id,
      name: id === 'autobrr' ? 'autobrr' : id === 'opensubsonic' ? SUBSONIC_NAME : id[0]!.toUpperCase() + id.slice(1),
      configured: true,
      status: id === 'prowlarr' ? 'degraded' : 'healthy',
      reason: id === 'prowlarr' ? issues[0]!.message : undefined,
      version: VERSIONS[id],
      latencyMs: history.at(-1)!.ms!,
      lastCheck: iso(4_000),
      lastSuccess: iso(4_000),
      issues,
      meta: id === 'jellyfin' ? { server: 'Homelab' } : undefined,
      publicUrl: id === 'infinidisk' ? undefined : `https://${id}.example.com`,
      uptime: 1,
      history,
    };
  });
  return {
    services,
    checkedAt: iso(4_000),
    intervalMs: 30_000,
    summary: { healthy: 5, degraded: 1, offline: 0, unconfigured: 0 },
  };
}

function host(): HostSnapshot {
  const now = Date.now();
  const r = rng(Math.floor(now / 5000));
  const wave = (i: number, p: number) => Math.sin((now / 1000 + i * 5) / p);
  const history = Array.from({ length: 60 }, (_, i) => ({
    t: now - (59 - i) * 5_000,
    cpu: 0.22 + 0.12 * wave(i, 40) + 0.05 * Math.sin(i * 1.7),
    mem: 0.58 + 0.03 * wave(i, 90),
    rx: 9_000_000 + 6_000_000 * (wave(i, 25) + 1),
    tx: 3_000_000 + 2_500_000 * (wave(i, 33) + 1),
    gpu: 100 * Math.max(0.04, 0.31 + 0.16 * wave(i, 30) + 0.06 * Math.sin(i * 1.3)),
  }));
  const cur = history.at(-1)!;
  return {
    enabled: true,
    info: { hostname: 'homelab', platform: 'linux', distro: 'Debian GNU/Linux 13', cpuModel: 'AMD Ryzen 7 5700G', cores: 16, memTotal: 64 * GB },
    current: {
      cpu: cur.cpu,
      perCore: Array.from({ length: 16 }, (_, i) => Math.max(0.02, Math.min(0.98, cur.cpu + (r() - 0.5) * 0.35 + (i === 3 ? 0.3 : 0)))),
      memUsed: cur.mem * 64 * GB,
      memTotal: 64 * GB,
      swapUsed: 0.4 * GB,
      swapTotal: 8 * GB,
      rx: cur.rx,
      tx: cur.tx,
      load: [2.41, 2.18, 1.97],
      uptime: 23 * DAY + 4 * HOUR,
      temperature: 54,
      gpus: [
        {
          id: '01:00.0',
          vendor: 'nvidia',
          name: 'NVIDIA GeForce RTX 3060',
          load: cur.gpu,
          memUsed: (2.1 + 0.4 * wave(59, 60)) * GB,
          memTotal: 12 * GB,
          temperature: 58,
          encoder: Math.max(0, cur.gpu! * 0.8 + (r() - 0.5) * 6),
          decoder: Math.max(0, cur.gpu! * 0.55 + (r() - 0.5) * 6),
        },
      ],
    },
    history,
    filesystems: [
      { mount: '/', fs: '/dev/nvme0n1p2', type: 'ext4', size: 1 * TB, used: 0.31 * TB, available: 0.69 * TB, usage: 0.31 },
      { mount: '/mnt/media', fs: 'pool/media', type: 'zfs', size: 48 * TB, used: 33.6 * TB, available: 14.4 * TB, usage: 0.7 },
      { mount: '/mnt/downloads', fs: '/dev/sdb1', type: 'xfs', size: 4 * TB, used: 1.1 * TB, available: 2.9 * TB, usage: 0.275 },
    ],
  };
}

function queue(source: 'sonarr' | 'radarr'): QueueItem[] {
  const elapsed = (Date.now() - START) / 1000;
  const items =
    source === 'sonarr'
      ? [
          { title: 'Atlas Station', subtitle: 'S1E5 · Pressure', size: 3.2 * GB, pct: 0.42, rate: 9e6, quality: 'WEBDL-2160p' },
          { title: 'Kitchen Brigade', subtitle: 'S2E1 · Family Meal', size: 1.4 * GB, pct: 0.81, rate: 4e6, quality: 'WEBDL-1080p' },
          { title: 'The Long Winter', subtitle: 'S1E7 · First Thaw', size: 2.1 * GB, pct: 0.08, rate: 0, quality: 'Bluray-1080p', queued: true },
        ]
      : [
          { title: 'Iron Bloom', subtitle: '2026', size: 18.4 * GB, pct: 0.57, rate: 22e6, quality: 'Bluray-2160p' },
          { title: 'Lanterns Over Kessa', subtitle: '2024', size: 8.7 * GB, pct: 0.23, rate: 11e6, quality: 'Remux-1080p' },
        ];
  const stuck: QueueItem[] =
    source === 'sonarr'
      ? [
          {
            id: 9,
            source,
            instance: source,
            title: 'Low Tide',
            subtitle: 'S3E3 · Riptide',
            releaseTitle: 'Low.Tide.UK.S03E03.1080p.WEB.H264-DEMO',
            status: 'completed',
            trackedState: 'importPending',
            trackedStatus: 'warning',
            protocol: 'torrent',
            client: 'qBittorrent',
            quality: 'WEBDL-1080p',
            size: 1.9 * GB,
            sizeLeft: 0,
            progress: 1,
            warnings: ['Found matching series via grab history, but release was matched to series by ID. Automatic import is not possible.'],
            poster: poster('Low Tide'),
          },
        ]
      : [];
  return [...items.map((it, i) => {
    const left = Math.max(0.05 * it.size, it.size * (1 - it.pct) - it.rate * elapsed);
    const progress = 1 - left / it.size;
    return {
      id: i + 1,
      source,
      instance: source,
      title: it.title,
      subtitle: it.subtitle,
      releaseTitle: `${it.title.replace(/\s+/g, '.')}.${it.quality}.DEMO-GROUP`,
      status: 'queued' in it ? 'queued' : 'downloading',
      trackedState: 'downloading',
      trackedStatus: 'ok',
      protocol: i % 2 ? 'torrent' : 'usenet',
      client: i % 2 ? 'qBittorrent' : 'SABnzbd',
      quality: it.quality,
      size: it.size,
      sizeLeft: left,
      progress,
      timeLeft: it.rate ? new Date((left / it.rate) * 1000).toISOString().slice(11, 19) : undefined,
      estimatedCompletion: it.rate ? ahead((left / it.rate) * 1000) : undefined,
      warnings: [],
      poster: poster(it.title),
    };
  }), ...stuck];
}

function downloads(): DownloadSnapshot {
  const now = Date.now();
  const history = Array.from({ length: 120 }, (_, i) => ({
    t: now - (119 - i) * 5_000,
    sonarr: Math.round(13e6 + 4e6 * Math.sin((now / 1000 + i * 5) / 60) + 2e6 * Math.sin(i)),
    radarr: Math.round(33e6 + 8e6 * Math.sin((now / 1000 + i * 5) / 45) + 3e6 * Math.cos(i * 1.3)),
    lidarr: Math.round(6e6 + 2e6 * Math.sin((now / 1000 + i * 5) / 30)),
    readarr: 0,
  }));
  const last = history.at(-1)!;
  return {
    available: true,
    current: last.sonarr + last.radarr + last.lidarr,
    peak: Math.max(...history.map((h) => h.sonarr + h.radarr + h.lidarr)),
    history,
    itemSpeeds: { 'sonarr:1': 9e6, 'sonarr:2': 4e6, 'sonarr:3': 0, 'radarr:1': 22e6, 'radarr:2': 11e6, 'lidarr:1': 6e6 },
    stalled: { 'sonarr:3': iso(2 * HOUR + 14 * MIN) },
    sampleIntervalMs: 5_000,
  };
}

/* -------------------------------------------------------------------------- */
/* *arr, Seerr, Infinidisk                                                     */
/* -------------------------------------------------------------------------- */

function upcoming(source: 'sonarr' | 'radarr'): UpcomingItem[] {
  if (source === 'sonarr') {
    const eps: [string, string, number][] = [
      ['Signal Fire', 'S2E6 · Backburn', 0.4],
      ['Atlas Station', 'S1E6 · Crush Depth', 1.3],
      ['The Cartographers', 'S1E4 · Terra Incognita', 2.2],
      ['Kitchen Brigade', 'S2E2 · Mise en Place', 3.5],
      ['Starfall Academy', 'S2E1 · Perihelion', 5.1],
      ['Low Tide', 'S3E4 · Undertow', 6.4],
    ];
    return eps.map(([t, sub, d], i) => ({
      id: `sonarr-up-${i}`,
      source,
      title: t,
      subtitle: sub,
      date: ahead(d * DAY),
      kind: 'episode',
      hasFile: false,
      monitored: true,
      network: find(t).network,
      poster: poster(t),
    }));
  }
  const films: [string, UpcomingItem['kind'], number][] = [
    ['The Last Lighthouse', 'digital', 1.8],
    ['Velvet Static', 'cinema', 4.2],
    ['Iron Bloom', 'physical', 9],
    ['Small Hours', 'digital', 12],
  ];
  return films.map(([t, kind, d], i) => ({
    id: `radarr-up-${i}-${kind}`,
    source,
    title: t,
    subtitle: String(find(t).year),
    date: ahead(d * DAY),
    kind,
    hasFile: false,
    monitored: true,
    poster: poster(t),
  }));
}

function sonarr(): SonarrOverview {
  const q = queue('sonarr');
  return {
    stats: { series: 212, monitored: 187, continuing: 64, ended: 148, episodes: 10_412, episodeFiles: 9_640, sizeOnDisk: 21.7 * TB, missing: 38 },
    queue: { total: q.length, items: q },
    upcoming: upcoming('sonarr'),
    recent: SERIES.map((t, i) => ({
      id: i + 1,
      title: t.title,
      year: t.year,
      network: t.network,
      status: i % 3 === 2 ? 'ended' : 'continuing',
      progress: [1, 0.92, 1, 0.75, 1, 0.4, 0.88, 1][i]!,
      poster: poster(t.title),
    })),
    disks: [
      { path: '/mnt/media', label: 'media', free: 14.4 * TB, total: 48 * TB },
      { path: '/mnt/downloads', label: 'downloads', free: 2.9 * TB, total: 4 * TB },
    ],
  };
}

function radarr(): RadarrOverview {
  const q = queue('radarr');
  return {
    stats: { movies: 1342, monitored: 1210, downloaded: 1284, missing: 41, unreleased: 17, sizeOnDisk: 11.9 * TB },
    qualities: [
      { name: 'Bluray-1080p', count: 512 },
      { name: 'WEBDL-1080p', count: 341 },
      { name: 'Bluray-2160p', count: 218 },
      { name: 'Remux-1080p', count: 96 },
      { name: 'WEBDL-2160p', count: 74 },
      { name: 'DVD', count: 43 },
    ],
    queue: { total: q.length, items: q },
    upcoming: upcoming('radarr'),
    recent: MOVIES.map((t, i) => ({ id: i + 1, title: t.title, year: t.year, hasFile: i !== 5 && i !== 9, poster: poster(t.title) })),
    disks: [{ path: '/mnt/media', label: 'media', free: 14.4 * TB, total: 48 * TB }],
  };
}

function prowlarr(): ProwlarrOverview {
  const defs: [string, string, string, number, number, number, number, number, ProwlarrOverview['indexers'][number]['health']][] = [
    ['NewsHarbor', 'usenet', 'private', 180, 4120, 612, 3, 0, 'healthy'],
    ['Binary Bay', 'usenet', 'private', 240, 3890, 455, 11, 1, 'healthy'],
    ['Lumen Trackers', 'torrent', 'private', 410, 2930, 201, 24, 2, 'healthy'],
    ['OpenReel', 'torrent', 'public', 690, 2110, 96, 61, 4, 'healthy'],
    ['Archivist', 'torrent', 'semiPrivate', 520, 1450, 73, 18, 0, 'healthy'],
    ['Stormfront', 'torrent', 'public', 2900, 840, 12, 402, 9, 'failing'],
    ['Old Faithful', 'usenet', 'private', 0, 0, 0, 0, 0, 'disabled'],
  ];
  const indexers = defs.map(([name, protocol, privacy, ms, queries, grabs, failedQ, failedG, health], i) => ({
    id: i + 1,
    name,
    enabled: health !== 'disabled',
    protocol,
    privacy,
    priority: 25,
    implementation: protocol === 'usenet' ? 'Newznab' : 'Cardigann',
    health,
    disabledUntil: health === 'failing' ? ahead(2 * HOUR) : undefined,
    lastFailure: health === 'failing' ? iso(20 * MIN) : undefined,
    stats: {
      avgResponseMs: ms,
      queries,
      grabs,
      rssQueries: Math.round(queries * 0.6),
      authQueries: Math.round(queries * 0.1),
      failedQueries: failedQ,
      failedGrabs: failedG,
      successRate: queries ? 1 - failedQ / queries : undefined,
    },
  }));
  const sum = (k: keyof (typeof indexers)[number]['stats']) => indexers.reduce((a, x) => a + (x.stats[k] ?? 0), 0);
  return {
    summary: {
      total: indexers.length,
      enabled: indexers.filter((x) => x.enabled).length,
      healthy: indexers.filter((x) => x.health === 'healthy').length,
      failing: 1,
      disabled: 1,
      torrent: indexers.filter((x) => x.protocol === 'torrent').length,
      usenet: indexers.filter((x) => x.protocol === 'usenet').length,
      avgResponseMs: 612,
      queries: sum('queries'),
      grabs: sum('grabs'),
      failedQueries: sum('failedQueries'),
      failedGrabs: sum('failedGrabs'),
    },
    indexers,
    applications: [
      { id: 1, name: 'Sonarr', type: 'Sonarr', syncLevel: 'fullSync' },
      { id: 2, name: 'Radarr', type: 'Radarr', syncLevel: 'fullSync' },
    ],
  };
}

function seerr(): SeerrOverview {
  const reqs: [string, SeerrRequest['status'], string, number, number[]?, boolean?][] = [
    ['The Long Winter', 'pending', 'Leo', 40, [2]],
    ['Lanterns Over Kessa', 'pending', 'Priya', 3 * 60],
    ['Copper Valley', 'pending', 'Maya', 7 * 60, [3, 4]],
    ['Iron Bloom', 'approved', 'Jonah', 20 * 60, undefined, true],
    ['Atlas Station', 'completed', 'Maya', 26 * 60, [1]],
    ['Paper Kingdoms', 'completed', 'Leo', 2 * 24 * 60],
    ['Small Hours', 'approved', 'Sam', 3 * 24 * 60],
    ['Low Tide', 'declined', 'Jonah', 4 * 24 * 60, [1]],
  ];
  const list: SeerrRequest[] = reqs.map(([t, status, by, minAgo, seasons, is4k], i) => {
    const x = find(t);
    return {
      id: 500 - i,
      type: x.kind === 'movie' ? 'movie' : 'tv',
      tmdbId: tmdbOf(x.title),
      title: x.title,
      year: x.year,
      poster: poster(t),
      backdrop: backdropUrl(t),
      status,
      mediaStatus: status === 'completed' ? 'available' : status === 'approved' ? 'processing' : 'pending',
      is4k: !!is4k,
      seasons: seasons ?? [],
      requestedBy: by,
      modifiedBy: status === 'pending' ? undefined : 'Alex',
      createdAt: iso(minAgo * MIN),
    };
  });
  if (SILO) {
    // Where Silo sent each request, and how the download is going.
    const progress: Record<string, SeerrRequest['delivery']> = {
      'Iron Bloom': { phase: 'downloading', server: 'Radarr · 4K', percent: 62, eta: ahead(18 * MIN) },
      'Small Hours': { phase: 'queued', server: 'Radarr' },
    };
    for (const r of list) r.delivery = progress[r.title];
  }
  return {
    counts: { total: 342, movie: 219, tv: 123, pending: 3, approved: 12, declined: 9, processing: 6, available: 312 },
    recent: list,
    pending: list.filter((r) => r.status === 'pending'),
  };
}

function infinidisk(): InfinidiskOverview {
  const drives: InfinidiskOverview['drives'] = [
    { id: 'nvme0', name: 'Cache NVMe', mount: '/mnt/cache', filesystem: 'btrfs', total: 2 * TB, used: 0.64 * TB, free: 1.36 * TB, usage: 0.32, health: 'healthy', temperature: 41, source: 'remote' },
    { id: 'pool-a', name: 'Media Pool A', mount: '/mnt/media/a', filesystem: 'zfs', total: 24 * TB, used: 17.3 * TB, free: 6.7 * TB, usage: 0.72, health: 'healthy', temperature: 36, source: 'remote' },
    { id: 'pool-b', name: 'Media Pool B', mount: '/mnt/media/b', filesystem: 'zfs', total: 24 * TB, used: 21.6 * TB, free: 2.4 * TB, usage: 0.9, health: 'warning', healthDetail: 'Running low on space', temperature: 38, source: 'remote' },
    { id: 'backup', name: 'Backup', mount: '/mnt/backup', filesystem: 'ext4', total: 8 * TB, used: 3.1 * TB, free: 4.9 * TB, usage: 0.39, health: 'healthy', temperature: 33, source: 'remote' },
  ];
  const totals = drives.reduce((a, d) => ({ total: a.total + d.total, used: a.used + d.used, free: a.free + d.free }), { total: 0, used: 0, free: 0 });
  return {
    drives,
    totals: { ...totals, usage: totals.used / totals.total },
    counts: { total: 4, healthy: 3, warning: 1, critical: 0, offline: 0 },
    version: '2.0.0',
    sources: { remote: true, local: 0 },
  };
}

const disabledServices = new Set<ServiceId>();
// What the settings card "saved" during this demo run — enough for the
// Extended info switch to visibly do something without a real database.
const demoSaved: Partial<Record<ServiceId, { extendedInfo?: boolean; [k: string]: unknown }>> = {};
const autoImport: AutoImportStatus = {
  settings: { enabled: true, intervalMinutes: 15 },
  intervals: [5, 15, 30, 60, 180, 360],
  running: false,
  lastRun: iso(6 * 60_000),
  nextRun: ahead(9 * 60_000),
  stuck: 1,
  log: [
    {
      id: 'demo-1',
      at: iso(2 * HOUR),
      trigger: 'queue',
      instance: 'sonarr',
      title: 'Signal Fire',
      release: 'Signal.Fire.2025.S02E05.Containment.Line.1080p.AMZN.WEB-DL-DEMO',
      outcome: 'imported',
      message: 'Imported 1 of 1 file',
      files: [{ name: 'Signal.Fire.2025.S02E05.Containment.Line.1080p.AMZN.WEB-DL-DEMO.mkv', title: 'Signal Fire', detail: 'S02E05', titleMethod: 'title-match', detailMethod: 'numbering', ok: true }],
    },
    {
      id: 'demo-2',
      at: iso(9 * HOUR),
      trigger: 'schedule',
      instance: 'sonarr',
      title: 'Starfall Academy',
      release: 'Starfall.Academy.Season.1.Complete.1080p.WEB-DEMO',
      outcome: 'imported',
      message: 'Imported 8 of 9 files',
      files: [
        { name: 'Starfall.Academy.S01E01.mkv', title: 'Starfall Academy', detail: 'S01E01', titleMethod: 'grab-history', detailMethod: 'parser', ok: true },
        { name: 'Starfall.Academy.Extras.Featurette.mkv', title: 'Starfall Academy', titleMethod: 'grab-history', ok: false, reason: 'Could not work out which episode(s) this is' },
      ],
    },
    {
      id: 'demo-3',
      at: iso(26 * HOUR),
      trigger: 'schedule',
      instance: 'sonarr',
      title: 'The Cartographers',
      release: 'The.Cartographers.S01E02.720p.HDTV-DEMO',
      outcome: 'skipped',
      message: 'Not an upgrade for existing episode file(s)',
      files: [{ name: 'The.Cartographers.S01E02.720p.HDTV-DEMO.mkv', ok: false, reason: 'Not an upgrade for existing episode file(s)' }],
    },
  ],
};

function settings(): ServiceSettingsView[] {
  const hints: Record<ServiceId, string | undefined> = { jellyfin: '••••7f3a', sonarr: '••••b21c', radarr: '••••9e04', prowlarr: '••••4d18', seerr: '••••0aa9', infinidisk: undefined, bazarr: '••••c55e', lidarr: '••••12fd', readarr: '••••e771', whisparr: '••••5b07', tdarr: undefined, unmanic: undefined, audiobookshelf: '••••a3c9', opensubsonic: '••••9c2e', autobrr: '••••77de', spokarr: '••••', shoko: undefined };
  return (Object.keys(VERSIONS) as ServiceId[]).map((id) => ({
    id,
    name: id === 'autobrr' ? 'autobrr' : id === 'opensubsonic' ? SUBSONIC_NAME : id[0]!.toUpperCase() + id.slice(1),
    source: id === 'infinidisk' ? 'environment' : 'database',
    configured: !APPS_SETUP || APPS_CONNECTED.has(id),
    enabled: !disabledServices.has(id),
    canDisable: id !== 'jellyfin',
    envAvailable: id === 'infinidisk',
    updatedAt: id === 'infinidisk' ? undefined : iso((id.length * 5 + 3) * HOUR),
    updatedBy: id === 'infinidisk' ? undefined : 'Alex',
    url: `http://${id}:8080`,
    publicUrl: id === 'infinidisk' ? '' : `https://${id}.example.com`,
    apiKeySet: !!hints[id],
    apiKeyHint: hints[id],
    ...(id === 'infinidisk' ? { authHeader: 'X-Api-Key', statusPath: '/api/v1/status', healthPath: '', mounts: [] } : {}),
    ...(id === 'spokarr' ? { username: 'alex' } : id === 'shoko' ? { username: 'Default' } : id === 'opensubsonic' ? { username: '', serverName: SUBSONIC_NAME, extendedInfo: demoSaved.opensubsonic?.extendedInfo !== false } : {}),
  }));
}

/* -------------------------------------------------------------------------- */
/* Server                                                                      */
/* -------------------------------------------------------------------------- */

const app = express();
app.use(express.json());
const json = (fn: () => unknown) => (_req: express.Request, res: express.Response) => res.set('Cache-Control', 'no-store').json(fn());

// DEMO_LOCAL=1 signs in as a StreamForge account (requests only) instead of an admin.
const DEMO_LOCAL = process.env.DEMO_LOCAL === '1';
const demoUser = DEMO_LOCAL
  ? { id: 'sf-0123456789abcdef', name: 'Robin', isAdmin: false, local: true, expiresAt: ahead(12 * HOUR) }
  : { id: 'u-alex', name: 'Alex', isAdmin: true, expiresAt: ahead(12 * HOUR) };

// DEMO_SETUP=1 shows the first-run screen of a fresh install instead of a signed-in dashboard.
const FRESH = process.env.DEMO_SETUP === '1';
if (FRESH) {
  app.get('/api/auth/me', (_req, res) => res.status(401).json({ error: 'unauthenticated', message: 'Sign in' }));
  app.get('/api/auth/server', json(() => ({ online: false, configured: false })));
  app.post('/api/auth/setup/discover', (req, res, next) => (req.query.type === 'emby' ? next('route') : next()), json(() => ({
    servers: [
      { id: 'a1', name: 'Homelab', url: 'http://192.168.1.10:8096', version: '10.11.2', reachable: true },
      { id: 'a2', name: 'Basement', url: 'http://192.168.1.22:8096', version: '10.10.7', reachable: true },
    ],
  })));
}
// DEMO_MAIN=plex or DEMO_MAIN=emby shows a household that only runs that server: people sign in with it and every page reads it.
// DEMO_MAIN=silo shows a Silo household, with Silo's own requests and their download progress.
const MAIN_KIND = process.env.DEMO_MAIN === 'plex' || process.env.DEMO_MAIN === 'emby' || process.env.DEMO_MAIN === 'silo' ? process.env.DEMO_MAIN : undefined;
const PLEX_ONLY = !!MAIN_KIND;
const SILO = MAIN_KIND === 'silo';
const MAIN_NAME = MAIN_KIND === 'emby' ? 'Emby' : SILO ? 'Silo' : 'Plex';
const MAIN_VERSION = MAIN_KIND === 'emby' ? '4.8.10' : SILO ? '0a631fb9 (build 3105)' : '1.41.2';
const PLEX_HOME = { id: `${MAIN_KIND ?? 'plex'}-home`, name: 'Home', type: (MAIN_KIND ?? 'plex') as 'plex' | 'emby' | 'silo' };
// An Emby household's second server is Emby too.
const SECOND = MAIN_KIND === 'emby' ? { id: 'emby-cabin', name: 'Cabin', type: 'emby' as const } : PLEX;
// DEMO_SIGNED_OUT=1 shows the sign-in screen of a set-up install.
if (process.env.DEMO_SIGNED_OUT === '1') app.get('/api/auth/me', (_req, res) => res.status(401).json({ error: 'unauthenticated', message: 'Sign in' }));
if (MAIN_KIND) {
  if (FRESH) {
    app.post('/api/auth/plex/start', json(() => ({ handle: 'demo-handle-0123456789abcdef', authUrl: 'about:blank' })));
    app.post('/api/auth/plex/poll', json(() => ({ servers: [{ id: 'm1', name: 'Home', version: '1.41.2' }, { id: 'm2', name: 'Cabin', version: '1.41.2' }] })));
    app.post('/api/auth/setup/discover', (req, res, next) =>
      req.query.type === 'emby'
        ? res.json({ servers: [{ id: 'e1', name: 'Home', url: 'http://192.168.1.10:8096', version: '4.8.10', reachable: true }, { id: 'e2', name: 'Cabin', url: 'http://192.168.1.40:8096', version: '4.8.10', reachable: true }] })
        : next(),
    );
  } else {
    app.get('/api/auth/server', json(() => ({ type: MAIN_KIND, name: 'Home', version: MAIN_VERSION, online: true, configured: true })));
  }
  const plexStream = (s: NowPlaying): NowPlaying => {
    const second = s.serverType === 'plex';
    const server = second ? SECOND.id : PLEX_HOME.id;
    return {
      ...s,
      server,
      serverName: second ? SECOND.name : PLEX_HOME.name,
      serverType: PLEX_HOME.type,
      client: SILO
        ? s.client?.replace('Jellyfin', 'Silo')
        : s.client?.replace('Jellyfin', MAIN_KIND === 'emby' ? 'Emby for' : 'Plex for').replace('Plex for Apple TV', MAIN_KIND === 'emby' ? 'Emby for Apple TV' : 'Plex for Apple TV'),
      appVersion: MAIN_KIND === 'emby' ? '3.0.20' : SILO ? '1.4.0' : '8.45',
      item: {
        ...s.item,
        poster: s.item.poster && { ...s.item.poster, server },
        backdrop: s.item.backdrop && { ...s.item.backdrop, server },
        thumb: s.item.thumb && { ...s.item.thumb, server },
      },
    };
  };
  // One server: the streams that were on the demo's second server are left out.
  app.get('/api/jellyfin/now-playing', json(() => nowPlaying().filter((s) => !s.serverType).map(plexStream)));
  const home = (req: express.Request) => !req.query.instance || req.query.instance === PLEX_HOME.id;
  app.get('/api/jellyfin/overview', (req, res) => {
    if (!home(req)) return res.json(extraOverview(PLEX));
    const o = jellyfinOverview();
    res.json({
      ...o,
      server: { ...o.server, name: 'Home', version: MAIN_VERSION, os: MAIN_KIND === 'emby' ? 'Windows 11' : SILO ? undefined : 'Linux 6.8', architecture: MAIN_KIND === 'emby' ? 'X64' : undefined },
      libraries: o.libraries.map((l) => ({ ...l, image: l.image && { ...l.image, server: PLEX_HOME.id } })),
    });
  });
  app.get('/api/jellyfin/latest', (req, res) => res.json(home(req) ? latest().map((i) => ({ ...i, poster: i.poster && { ...i.poster, server: PLEX_HOME.id } })) : latest(PLEX.id)));
  app.get('/api/jellyfin/activity', (req, res) => {
    if (!home(req)) return res.json(extraActivity(PLEX));
    if (MAIN_KIND === 'emby') return res.json(activity());
    res.json(
      STREAMS.filter((s) => !s.server)
        .map((s, i) => ({ id: 900 - i, name: `${s.user.name} watched ${s.title}${s.episode ? ` S${s.episode.season}·E${s.episode.number}` : ''}`, type: 'VideoPlayback', severity: 'Information', date: iso(s.startedMinAgo * MIN), userId: s.user.id })),
    );
  });
  app.get('/api/health', json(() => {
    const h = enabledHealth();
    const jf = h.services.find((s) => s.id === 'jellyfin')!;
    const row = (id: string, name: string, ms: number): ServiceHealth => ({ ...jf, id, instance: id, serverType: PLEX_HOME.type, name: `${MAIN_NAME} · ${name}`, version: MAIN_VERSION, latencyMs: ms, meta: { server: name } });
    // A Silo household uses Silo's own requests, so it has no Seerr.
    const rest = h.services.filter((s) => s.id !== 'jellyfin' && !s.serverType && !(SILO && s.id === 'seerr'));
    return { ...h, services: [row(PLEX_HOME.id, 'Home', 34), ...rest] };
  }));
  const port = MAIN_KIND === 'emby' ? 8096 : SILO ? 8090 : 32400;
  app.get('/api/settings/media-servers', json(() => ({
    servers: [
      { id: PLEX_HOME.id, type: PLEX_HOME.type, name: 'Home', url: `http://192.168.1.10:${port}`, publicUrl: '', enabled: true, apiKeySet: true, apiKeyHint: '••••K2pa', createdAt: '2026-08-01T10:00:00.000Z', main: true },
    ],
    ignored: [],
  })));
}

app.get('/api/auth/me', json(() => ({ user: demoUser })));
app.post('/api/auth/login', json(() => ({ user: demoUser })));
app.post('/api/auth/logout', json(() => ({ ok: true })));
app.get('/api/auth/server', json(() => ({ name: 'Homelab', version: '10.11.2', online: true, configured: true, sso: { label: 'Authentik', hidePassword: false } })));

app.get('/api/config', json(() => ({
  services: Object.fromEntries((Object.keys(VERSIONS) as ServiceId[]).map((k) => [k, !disabledServices.has(k)])),
  enabled: Object.fromEntries((Object.keys(VERSIONS) as ServiceId[]).map((k) => [k, !disabledServices.has(k)])),
  // Only the names that differ from the defaults — OpenSubsonic wears your server's label.
  names: { opensubsonic: SUBSONIC_NAME },
  instances: [
    { id: 'sonarr', kind: 'sonarr', name: 'Sonarr', primary: true },
    { id: 'radarr', kind: 'radarr', name: 'Radarr', primary: true },
    { id: 'radarr-4k', kind: 'radarr', name: '4K', primary: false },
  ].filter((i) => !disabledServices.has(i.kind as ServiceId)),
  jellyfinServers: PLEX_ONLY
    ? [{ ...PLEX_HOME, primary: true }]
    : [
        { id: 'jellyfin', type: 'jellyfin', name: 'Homelab', primary: true },
        ...(SINGLE ? [] : [{ ...EMBY, primary: false }, { ...PLEX, primary: false }]),
      ],
  mainServer: MAIN_KIND ?? 'jellyfin',
  // With Silo, requests go through Silo's own request system.
  requests: SILO ? 'silo' : OWN_REQUESTS ? 'streamforge' : 'seerr',
  discover: true,
  issues: !SILO,
  openIssues: demoIssues.filter((i) => i.status === 'open').length,
  kometa: true,
  leaving: true,
  ask: true,
  access: null,
  downloadClients: true,
  moonfin: moonfin.enabled ? { openIn: moonfin.openIn, web: 'https://jellyfin.example.com/Moonfin/Web/' } : undefined,
})));
const moonfin = { enabled: true, openIn: 'web' as 'web' | 'app' };
app.get('/api/settings/moonfin', json(() => ({ ...moonfin, webUrl: 'https://jellyfin.example.com/Moonfin/Web/', status: { installed: true, version: '1.6.2' } })));
app.put('/api/settings/moonfin', (req, res) => {
  Object.assign(moonfin, req.body);
  res.json({ ...moonfin, webUrl: 'https://jellyfin.example.com/Moonfin/Web/' });
});
const members: MemberAccess = { signIn: true, areas: ['now-playing', 'jellyfin', 'seerr', 'stats'], available: ['now-playing', 'stats', 'library', 'system', 'downloads', 'requests', 'jellyfin', 'sonarr', 'radarr', 'lidarr', 'readarr', 'bazarr', 'prowlarr', 'seerr', 'infinidisk'] };
app.get('/api/settings/members', json(() => members));
app.put('/api/settings/members', (req, res) => {
  Object.assign(members, req.body);
  res.json(members);
});
const enabledHealth = () => {
  const h = health();
  const radarr = h.services.find((s) => s.id === 'radarr')!;
  const extra: ServiceHealth = { ...radarr, id: 'radarr-4k', instance: 'radarr-4k', name: 'Radarr · 4K', latencyMs: 83, publicUrl: undefined };
  const jf = h.services.find((s) => s.id === 'jellyfin')!;
  const emby: ServiceHealth = { ...jf, id: EMBY.id, instance: EMBY.id, serverType: 'emby', name: 'Emby · Office', version: '4.8.10', latencyMs: 46, meta: { server: 'Office' }, publicUrl: 'http://192.168.1.31:8096' };
  const plex: ServiceHealth = {
    ...jf,
    id: PLEX.id,
    instance: PLEX.id,
    serverType: 'plex',
    name: 'Plex · Cabin',
    version: '1.41.2',
    latencyMs: 61,
    meta: { server: 'Cabin' },
    publicUrl: 'http://192.168.1.40:32400/web',
  };
  // Extra media servers listed right after the main Jellyfin server.
  const [main, ...rest] = h.services;
  return { ...h, services: [main!, ...(SINGLE ? [] : [emby, plex]), ...rest, extra].filter((s) => !disabledServices.has(s.kind)) };
};
app.get('/api/health', json(enabledHealth));
app.post('/api/health/recheck', json(enabledHealth));
app.get('/api/system/host', json(host));
app.get('/api/downloads', json(downloads));

app.get('/api/jellyfin/now-playing', json(() => (SINGLE ? nowPlaying().filter((x) => !x.server || x.server === 'jellyfin') : nowPlaying())));
app.get('/api/jellyfin/overview', (req, res) => {
  const srv = demoServer(req);
  res.json(srv ? extraOverview(srv) : jellyfinOverview());
});
app.get('/api/jellyfin/latest', (req, res) => res.json(latest(demoServer(req)?.id)));
app.get('/api/jellyfin/activity', (req, res) => {
  const srv = demoServer(req);
  res.json(srv ? extraActivity(srv) : activity());
});
app.get('/api/jellyfin/plays', json(plays));
app.get('/api/sonarr/overview', json(sonarr));
const radarrAutoImport: AutoImportStatus = { ...autoImport, settings: { enabled: false, intervalMinutes: 30 }, nextRun: undefined, stuck: 0, log: [] };
app.get('/api/radarr/auto-import', json(() => radarrAutoImport));
app.put('/api/radarr/auto-import', (req, res) => {
  Object.assign(radarrAutoImport.settings, req.body);
  res.json(radarrAutoImport);
});
app.post('/api/radarr/auto-import/run', (_req, res) => res.json({ results: [], status: radarrAutoImport }));
// Kometa: last night's run, one error and some collection changes, as its webhooks would report them.
const kometaRun = (daysAgo: number, errors: number, id: number) => ({
  id,
  at: iso(daysAgo * DAY + 3 * HOUR),
  event: 'run_end',
  startTime: '2026-11-25 03:00:00',
  endTime: '2026-11-25 03:14:12',
  runTime: `0:${12 + (id % 5)}:${String(10 + id * 7).slice(-2)}`,
  created: daysAgo ? 0 : 2,
  modified: 14 - (id % 4),
  deleted: daysAgo ? 0 : 1,
  added: 48 - id,
  removed: 7,
  toRadarr: daysAgo ? 0 : 3,
  toSonarr: 0,
  errors,
});
app.get('/api/kometa/status', json(() => ({
  enabled: true,
  waiting: false,
  running: false,
  lastRun: kometaRun(0, 1, 14),
  runs: Array.from({ length: 14 }, (_, i) => kometaRun(i, i === 0 || i === 5 ? 1 : 0, 14 - i)),
  errors: [{ id: 99, at: iso(3 * HOUR + 7 * MIN), event: 'error', error: 'Collection Error: TMDb list 8273 not found', critical: false, library: 'Movies', collection: 'Staff Picks' }],
  version: { current: '2.1.0', latest: '2.2.1' },
  changes: [
    { id: 98, at: iso(3 * HOUR), event: 'changes', library: 'Movies', collection: 'Oscar Winners', created: true, addedCount: 24, removedCount: 0 },
    { id: 97, at: iso(3 * HOUR), event: 'changes', library: 'Movies', collection: 'Trending This Week', addedCount: 6, removedCount: 5 },
    { id: 96, at: iso(3 * HOUR), event: 'changes', library: 'TV Shows', collection: 'New Episodes', addedCount: 9, removedCount: 11 },
    { id: 95, at: iso(3 * HOUR), event: 'delete', message: 'Collection “Halloween 2025” deleted', library: 'Movies' },
  ],
})));
// Collections made in StreamForge and on the server, for the Kometa page.
const demoLibraries = [
  { server: 'jellyfin', serverType: 'jellyfin', serverName: 'Homelab', id: 'lib-movies', name: 'Movies', kind: 'movie', kometaFile: 'config/streamforge/jellyfin-homelab-movies.yml' },
  { server: 'jellyfin', serverType: 'jellyfin', serverName: 'Homelab', id: 'lib-shows', name: 'TV Shows', kind: 'show', kometaFile: 'config/streamforge/jellyfin-homelab-tv-shows.yml' },
  { server: 'jellyfin', serverType: 'jellyfin', serverName: 'Homelab', id: 'lib-kids', name: 'Kids Movies', kind: 'movie', kometaFile: 'config/streamforge/jellyfin-homelab-kids-movies.yml' },
  { server: 'jellyfin', serverType: 'jellyfin', serverName: 'Homelab', id: 'lib-4k', name: '4K Movies', kind: 'movie', kometaFile: 'config/streamforge/jellyfin-homelab-4k-movies.yml' },
];
const colArt = (t: string, server?: string) => ({ itemId: slug(t), type: 'Primary', tag: 'demo', ...(server ? { server } : {}) });
const demoCollections = [
  { id: 'sf-oscars', name: 'Oscar Winners', managed: true, library: demoLibraries[2], source: { type: 'tmdb_list', value: '28' }, schedule: 'always', count: 8, poster: colArt('Lanterns Over Kessa'), builtAt: Date.now() - 3 * HOUR, createdBy: 'Alex', status: 'built' },
  { id: 'sf-trending', name: 'Trending This Week', managed: true, library: demoLibraries[0], source: { type: 'tmdb_trending_weekly', limit: 30 }, schedule: 'always', count: 22, poster: colArt('Neon Harbor'), builtAt: Date.now() - 3 * HOUR, createdBy: 'Alex', status: 'built' },
  { id: 'sf-staff', name: 'Staff Picks', managed: true, library: demoLibraries[2], source: { type: 'tmdb_list', value: '8273' }, schedule: 'always', poster: colArt('Paper Kingdoms'), status: 'error', error: 'TMDb list 8273 not found', createdBy: 'Sam', updatedAt: iso(9 * DAY) },
  { id: 'sf-xmas', name: 'Christmas Movies', managed: true, library: demoLibraries[2], source: { type: 'imdb_list', value: 'https://www.imdb.com/list/ls000096828/' }, schedule: { from: '12/01', to: '12/31' }, status: 'waiting', waitingForRun: true, createdBy: 'Alex', updatedAt: iso(20 * MIN) },
  { id: 'sf-family', name: 'Family Night', managed: true, library: demoLibraries[3], source: { type: 'manual', ids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14] }, schedule: 'always', status: 'waiting', waitingForRun: true, createdBy: 'Alex', updatedAt: iso(15 * MIN) },
  { id: 'srv~jellyfin~~bx1', name: 'New Episodes', managed: false, library: { ...demoLibraries[1], id: '', name: 'Collections' }, count: 41, poster: colArt('Atlas Station'), status: 'built' },
];
app.get('/api/kometa/collections', json(() => ({
  settings: { configDir: '/kometa', runTimes: ['03:00'], tmdbKeySet: false, tmdbKeyFromKometa: true, folder: { ok: true, hasConfig: true } },
  nextRun: (() => { const d = new Date(); d.setHours(27, 0, 0, 0); return d.toISOString(); })(),
  libraries: demoLibraries,
  collections: demoCollections,
})));
const OSCAR_TITLES = ['Velvet Static', 'Iron Bloom', 'The Last Lighthouse', 'Saltwind', 'Northbound', 'Quiet Orbit', 'Small Hours', 'Neon Harbor', 'The Glass Meridian', 'Paper Kingdoms', 'Lanterns Over Kessa', 'Atlas Station'];
app.get('/api/kometa/collections/:id', (req, res) => {
  const c = demoCollections.find((x) => x.id === req.params.id) ?? demoCollections[0]!;
  const missing = new Set(['Northbound', 'Paper Kingdoms', 'Small Hours', 'Quiet Orbit']);
  const titles = OSCAR_TITLES.map((t, i) => ({
    tmdbId: 1000 + i,
    title: t,
    year: find(t).year,
    poster: colArt(t),
    inLibrary: !missing.has(t),
    inCollection: !missing.has(t),
    new: i < 3,
  }));
  res.json({
    id: c.id,
    name: c.name,
    managed: c.managed,
    collection: c.managed ? { ...c, order: 'custom', addMissing: false, visibleHome: true, createdAt: iso(53 * DAY), updatedAt: iso(53 * DAY) } : undefined,
    library: c.library,
    kometaFile: c.library.kometaFile,
    yaml: c.managed ? `collections:\n  "${c.name}":\n    tmdb_list: "28"\n    collection_order: custom\n    sync_mode: sync\n    visible_home: true` : undefined,
    poster: c.poster,
    openUrl: 'https://plex.example.com/web/index.html',
    status: c.status,
    nextRun: iso(-14 * HOUR),
    sourceKnown: true,
    counts: { onList: titles.length, inLibrary: titles.filter((x) => x.inLibrary).length, missing: titles.filter((x) => !x.inLibrary).length, inCollection: titles.filter((x) => x.inCollection).length },
    titles,
    history: [
      { at: iso(3 * HOUR), event: 'changes', addedCount: 3, removedCount: 1, additions: ['Velvet Static', 'Iron Bloom', 'The Last Lighthouse'] },
      { at: iso(2 * DAY + 3 * HOUR), event: 'changes', addedCount: 1, removedCount: 0, additions: ['Saltwind'] },
      { at: iso(5 * DAY + 3 * HOUR), event: 'error', error: 'TMDb didn’t answer; kept the existing titles' },
      { at: iso(52 * DAY), event: 'changes', created: true, addedCount: 95, removedCount: 0, additions: [] },
    ],
  });
});
app.get('/api/arr/add-options', (req, res) => {
  const radarr = req.query.kind !== 'sonarr';
  res.json({
    kind: radarr ? 'radarr' : 'sonarr',
    instance: radarr ? (req.query.instance === 'radarr-4k' ? 'radarr-4k' : 'radarr') : 'sonarr',
    instances: radarr ? [{ id: 'radarr', name: 'Radarr', primary: true }, { id: 'radarr-4k', name: '4K', primary: false }] : [{ id: 'sonarr', name: 'Sonarr', primary: true }],
    profiles: [{ id: 1, name: 'Any' }, { id: 4, name: 'HD-1080p' }, { id: 5, name: 'Ultra-HD' }],
    roots: [{ path: radarr ? '/media/movies' : '/media/tv', freeSpace: 14.4e12, accessible: true }],
    defaults: { qualityProfileId: 4, rootFolderPath: radarr ? '/media/movies' : '/media/tv', minimumAvailability: radarr ? 'released' : undefined, seriesMonitor: radarr ? undefined : 'all', monitored: true, search: true, tag: false },
  });
});
app.post('/api/arr/add-check', (req, res) => {
  const items = (req.body as { items: { tmdbId?: number; title?: string; year?: number }[] }).items;
  res.json({ items: items.map((i, n) => ({ key: `tmdb:${i.tmdbId}`, title: i.title, year: i.year, status: n === items.length - 1 && items.length > 2 ? 'exists' : 'new', instance: n === items.length - 1 && items.length > 2 ? '4K' : undefined })) });
});
app.post('/api/arr/add', (req, res) => {
  const items = (req.body as { items: { tmdbId?: number; title?: string }[] }).items;
  res.json({ instance: 'Radarr', searching: true, results: items.map((i) => ({ key: `tmdb:${i.tmdbId}`, title: i.title, status: 'added' })) });
});
app.get('/api/settings/kometa', json(() => ({
  enabled: true,
  path: '/api/hooks/kometa/k7Qe2mXv9TzLwR4nB8sYc1Pd',
  collections: { configDir: '/kometa', runTimes: ['03:00'], tmdbKeySet: false, tmdbKeyFromKometa: true, folder: { ok: true, hasConfig: true } },
})));

// With Jellyfin, the media server lives in the service settings: no Plex/Emby server stored.
app.get('/api/settings/media-servers', json(() => ({ servers: [], ignored: [] })));
app.post('/api/settings/media-servers/test', (req, res) =>
  res.json({ ok: true, version: (req.body as { type?: string })?.type === 'plex' ? '1.41.2' : '4.8.10', latencyMs: 42, issues: [] }),
);
app.put('/api/settings/media-servers/:id', (_req, res) => res.status(403).json({ error: 'demo', message: 'Changes are switched off in the demo.' }));

/* Setup step 2: your apps. DEMO_APPS=1 shows it partway through. */
app.get('/api/settings/setup', json(() => ({ appsDone: !APPS_SETUP })));
app.put('/api/settings/setup', json(() => ({ appsDone: true, disabled: [] })));
app.post('/api/settings/apps/discover', async (_req, res) => {
  await new Promise((r) => setTimeout(r, 600));
  res.json({
    found: [
      { service: 'sonarr', name: 'Sonarr', url: 'http://sonarr:8989', via: 'docker' },
      { service: 'radarr', name: 'Radarr', url: 'http://radarr:7878', via: 'docker' },
      { service: 'seerr', name: 'Jellyseerr', url: 'http://jellyseerr:5055', via: 'docker' },
      { service: 'prowlarr', name: 'Prowlarr', url: 'http://prowlarr:9696', via: 'docker' },
      { service: 'bazarr', name: 'Bazarr', url: 'https://bazarr.example.com', via: 'domain' },
    ].map((f) => ({ ...f, configured: !APPS_SETUP || APPS_CONNECTED.has(f.service as ServiceId) })),
    importable: APPS_SETUP ? [{ service: 'radarr', from: 'seerr', url: 'http://radarr:7878' }] : [],
  });
});
app.post('/api/settings/apps/import', json(() => ({ results: [{ service: 'radarr', from: 'seerr', url: 'http://radarr:7878', ok: true }] })));
app.get('/api/settings/instances', json(() => ({
  instances: [{ id: 'radarr-4k', kind: 'radarr', name: '4K', url: 'https://radarr-4k.example.com', enabled: true, apiKeySet: true, apiKeyHint: '••••77ab', createdAt: iso(20 * DAY) }],
})));
app.post('/api/settings/instances/test', (_req, res) => res.json({ ok: true, version: VERSIONS.radarr, latencyMs: 80, issues: [] }));
app.get('/api/sonarr/auto-import', json(() => autoImport));
app.put('/api/sonarr/auto-import', (req, res) => {
  Object.assign(autoImport.settings, req.body);
  autoImport.nextRun = autoImport.settings.enabled ? ahead(autoImport.settings.intervalMinutes * 60_000) : undefined;
  res.json(autoImport);
});
app.post('/api/sonarr/auto-import/run', (req, res) => {
  const entry: AutoImportEntry = {
    id: `demo-${Date.now()}`,
    at: new Date().toISOString(),
    trigger: 'manual',
    instance: 'sonarr',
    title: 'Low Tide',
    release: 'Low.Tide.UK.S03E03.1080p.WEB.H264-DEMO',
    outcome: req.body?.dryRun ? 'preview' : 'imported',
    message: req.body?.dryRun ? 'Would import 1 of 1 file' : 'Imported 1 of 1 file',
    files: [{ name: 'Low.Tide.UK.S03E03.1080p.WEB.H264-DEMO.mkv', title: 'Low Tide', detail: 'S03E03', titleMethod: 'grab-history', detailMethod: 'parser', ok: true }],
  };
  if (!req.body?.dryRun) {
    autoImport.log.unshift(entry);
    autoImport.lastRun = entry.at;
  }
  res.json({ results: [entry], status: autoImport });
});
app.get('/api/radarr/overview', (req, res) => {
  const d = radarr();
  const inst = req.query.instance === 'radarr-4k' ? 'radarr-4k' : 'radarr';
  if (inst === 'radarr') return res.set('Cache-Control', 'no-store').json(d);
  // The 4K instance: same library, a smaller queue.
  const items = d.queue.items.slice(0, 1).map((i) => ({ ...i, instance: inst, instanceName: '4K', quality: 'Remux-2160p' }));
  res.set('Cache-Control', 'no-store').json({ ...d, queue: { total: items.length, items } });
});
app.get('/api/prowlarr/overview', json(prowlarr));
app.get('/api/seerr/overview', json(() => (OWN_REQUESTS ? ownOverview() : seerr())));

/* StreamForge's own requests (DEMO_REQUESTS=own): the same requests, followed through Sonarr/Radarr. */
function withDelivery<T extends { status: string; type: string; mediaStatus: string }>(r: T, i: number) {
  if (i % 3 === 0) Object.assign(r, { profile: r.type === 'tv' ? 'HD-1080p' : i % 2 ? 'Ultra-HD' : 'HD-1080p' });
  if (r.status !== 'approved' || r.mediaStatus === 'available') return r;
  const phases = [
    { phase: 'downloading', percent: 64, eta: ahead(38 * MIN) },
    { phase: 'queued' },
    { phase: 'importing', percent: 100 },
    { phase: 'downloading', percent: 12, eta: ahead(3 * HOUR) },
  ];
  return { ...r, mediaStatus: 'processing', delivery: { ...phases[i % phases.length], server: r.type === 'tv' ? 'Sonarr' : 'Radarr' } };
}
function ownOverview() {
  const d = seerr();
  return { ...d, recent: d.recent.map(withDelivery), pending: d.pending };
}
const ownSettings = {
  mode: 'auto' as 'auto' | 'on' | 'off',
  autoApprove: 'trusted' as string,
  allow4k: 'trusted' as string,
  trusted: ['u-maya'] as string[],
  quota: { movies: 5, seasons: 6, days: 7 },
  routing: { radarr4k: 'radarr-4k' } as Record<string, string | undefined>,
  chooseOptions: 'admins' as string,
  autoApproveSeries: 'admins' as string | null,
  availableWhen: 'library' as string,
  rules: [
    { id: 'r1', name: 'Anime', type: 'tv', genres: ['Animation'], keywords: ['anime'], languages: ['Japanese'], target: { instance: 'sonarr', rootFolder: '/media/anime', tags: ['anime'] } },
    { id: 'r2', name: 'Kids films', type: 'movie', genres: ['Family'], keywords: [], languages: [], target: { instance: 'radarr', rootFolder: '/media/kids' } },
  ] as unknown[],
  people: { 'u-leo': { autoApprove: 'movies', quota: { movies: 10, seasons: 4 } }, 'u-sam': { blocked: true } } as Record<string, unknown>,
  blocklist: [{ type: 'movie', tmdbId: 1003, title: 'Velvet Static' }] as { type: string; tmdbId: number; title: string }[],
};
app.get('/api/requests/options', (req, res) => {
  const tv = req.query.type === 'tv';
  const four = req.query.is4k === 'true' || req.query.instance === 'radarr-4k';
  res.json({
    instances: tv ? [{ id: 'sonarr', name: 'Sonarr' }] : [{ id: 'radarr', name: 'Radarr' }, { id: 'radarr-4k', name: '4K' }],
    instance: tv ? 'sonarr' : four ? 'radarr-4k' : 'radarr',
    profiles: four ? [{ id: 2, name: 'Ultra-HD' }] : [{ id: 1, name: 'HD-1080p' }, { id: 2, name: 'Ultra-HD' }, { id: 3, name: 'Any' }, { id: 4, name: 'HD-720p' }],
    roots: tv ? [{ path: '/data/media/tv', freeSpace: 3.1 * TB, accessible: true }, { path: '/data/media/anime', freeSpace: 3.1 * TB, accessible: true }] : four ? [{ path: '/data/media/movies-4k', freeSpace: 1.2 * TB, accessible: true }] : [{ path: '/data/media/movies', freeSpace: 3.1 * TB, accessible: true }, { path: '/data/media/kids', freeSpace: 3.1 * TB, accessible: true }],
    defaults: { profileId: four ? 2 : 1, rootFolder: tv ? '/data/media/tv' : four ? '/data/media/movies-4k' : '/data/media/movies' },
  });
});
const ownView = () => ({
  settings: ownSettings,
  source: OWN_REQUESTS || ownSettings.mode === 'on' ? 'streamforge' : 'seerr',
  seerr: ownSettings.mode !== 'on',
  seerrSaved: true,
  instances: [
    { id: 'sonarr', kind: 'sonarr', name: 'Sonarr', primary: true },
    { id: 'radarr', kind: 'radarr', name: 'Radarr', primary: true },
    { id: 'radarr-4k', kind: 'radarr', name: '4K', primary: false },
  ],
  people: [
    { id: 'u-alex', name: 'Alex' },
    { id: 'u-jordan', name: 'Jordan' },
    { id: 'u-leo', name: 'Leo' },
    { id: 'u-maya', name: 'Maya' },
    { id: 'u-priya', name: 'Priya' },
    { id: 'u-sam', name: 'Sam' },
  ],
  count: 48,
});
app.get('/api/requests/settings', json(ownView));

/* Discover: the demo catalogue in TMDB-like lists, marked with what's in the library or requested. */
const demoStatus = (t: Title, i: number) => (['available', 'none', 'none', 'requested', 'none', 'partial', 'none'] as const)[(i + t.title.length) % 7]!;
const demoItem = (t: Title, i: number) => ({
  type: t.kind === 'movie' ? 'movie' : 'tv',
  tmdbId: tmdbOf(t.title),
  title: t.title,
  year: t.year,
  poster: poster(t.title),
  backdrop: backdropUrl(t.title),
  overview: t.overview,
  rating: t.rating,
  status: t.kind === 'movie' && demoStatus(t, i) === 'partial' ? 'none' : demoStatus(t, i),
});
const rotate = <T,>(list: T[], n: number) => [...list.slice(n % list.length), ...list.slice(0, n % list.length)];
const DEMO_ROWS: Record<string, Title[]> = {
  trending: rotate(ALL, 3),
  'popular-movies': rotate(MOVIES, 2),
  'popular-tv': rotate(SERIES, 1),
  'upcoming-movies': MOVIES.filter((m) => m.year >= 2025),
  'airing-tv': SERIES.filter((s) => s.year >= 2024),
  'top-movies': [...MOVIES].sort((a, b) => b.rating - a.rating),
  'top-tv': [...SERIES].sort((a, b) => b.rating - a.rating),
};
const demoGenres = (kind: 'movie' | 'series') => [...new Set((kind === 'movie' ? MOVIES : SERIES).flatMap((t) => t.genres))].sort().map((name) => ({ id: hash(name) % 10_000, name }));
// Made-up studios and networks (the demo catalogue's networks, and invented movie studios).
const DEMO_STUDIOS = {
  movie: ['Lantern Pictures', 'Bluefin Studios', 'Paper Moon Films', 'Ironwood', 'Kessa Animation', 'Northstar Pictures', 'Harborlight', 'Velvet Reel'].map((name, i) => ({ kind: 'company', id: 9100 + i, name })),
  tv: ['Northlight', 'Atlas+', 'Harbor TV', 'Frontier', 'Orbit Kids', 'Signal One'].map((name, i) => ({ kind: 'network', id: 9200 + i, name })),
};
const demoType = (q: unknown) => (q === 'movie' ? 'movie' : q === 'tv' ? 'series' : undefined);
app.get('/api/discover/studio/:kind/:id', (req, res) => {
  const kind = req.params.kind === 'network' ? 'series' : 'movie';
  const list = ALL.filter((t) => t.kind === kind && (kind === 'movie' || t.network === DEMO_STUDIOS.tv[Number(req.params.id) - 9200]?.name || Number(req.params.id) % 2 === hash(t.title) % 2));
  res.json({ page: 1, totalPages: 1, items: (list.length ? list : ALL.filter((t) => t.kind === kind)).map(demoItem) });
});
app.get('/api/discover/studios/search', (req, res) => {
  const q = String(req.query.q ?? '').toLowerCase();
  res.json({ studios: DEMO_STUDIOS.movie.filter((s) => s.name.toLowerCase().includes(q)) });
});
/* Discover: hiding what's already in the library, and picks from watch history (demo). */
const demoPrefs = { own: null as null | 'none' | 'available' | 'requested', default: 'none' as 'none' | 'available' | 'requested' };
const demoHide = () => demoPrefs.own ?? demoPrefs.default;
const prefsOut = () => ({ hide: demoHide(), own: demoPrefs.own, default: demoPrefs.default });
const shown = <T extends { status: string }>(list: T[]) => list.filter((i) => (demoHide() === 'available' ? i.status !== 'available' : demoHide() === 'requested' ? i.status !== 'available' && i.status !== 'requested' : true));
app.get('/api/discover/prefs', json(prefsOut));
app.put('/api/discover/prefs', (req, res) => {
  demoPrefs.own = req.body?.hide ?? null;
  res.json(prefsOut());
});
app.put('/api/discover/prefs/default', (req, res) => {
  demoPrefs.default = req.body?.hide ?? 'none';
  res.json(prefsOut());
});
const askable = <T extends { status: string }>(list: T[]) => list.filter((i) => i.status === 'none' || i.status === 'partial');
const demoPicks = (only?: string) => {
  const seeds = [SERIES[0]!, MOVIES[1]!].filter((t) => !only || t.kind === only);
  // Never suggest what was just watched.
  const pool = ALL.filter((t) => (!only || t.kind === only) && !seeds.includes(t));
  return {
    picked: askable(rotate(pool, 3).map((t, i) => ({ ...demoItem(t, i), reason: seeds[i % Math.max(1, seeds.length)]?.title }))).slice(0, 12),
    watched: seeds.map((s, n) => ({ title: s.title, type: s.kind === 'movie' ? 'movie' : 'tv', tmdbId: tmdbOf(s.title), items: askable(rotate(pool.filter((t) => t.kind === s.kind), 5 + n * 3).map(demoItem)).slice(0, 10) })).filter((w) => w.items.length >= 3),
  };
};
app.get('/api/discover', (req, res, next) => {
  const only = demoType(req.query.type);
  if (!only) return next();
  const rows = Object.entries(DEMO_ROWS).map(([id, list]) => ({ id, page: 1, totalPages: 2, items: shown(list.filter((t) => t.kind === only).map(demoItem)) })).filter((r) => r.items.length);
  res.json({ source: 'tmdb', rows, ...demoPicks(only), prefs: prefsOut(), genres: { movie: demoGenres('movie'), tv: demoGenres('series') }, studios: DEMO_STUDIOS, canRequest: process.env.DEMO_REQUESTS !== 'off' });
});
app.get('/api/discover', json(() => ({
  source: 'tmdb',
  rows: Object.entries(DEMO_ROWS).map(([id, list]) => ({ id, page: 1, totalPages: 2, items: shown(list.map(demoItem)) })),
  ...demoPicks(),
  because: { title: 'Quiet Orbit', type: 'movie', tmdbId: tmdbOf('Quiet Orbit'), items: shown(rotate(ALL, 7).slice(0, 10).map(demoItem)) },
  prefs: prefsOut(),
  genres: { movie: demoGenres('movie'), tv: demoGenres('series') },
  studios: DEMO_STUDIOS,
  custom: demoRows.rows.map((c) => ({ ...c, items: rotate(MOVIES, 4).slice(0, 10).map(demoItem) })),
  recent: rotate(ALL, 5).slice(0, 10).map((t, i) => ({ ...demoItem(t, i), status: 'available' })),
  canRequest: process.env.DEMO_REQUESTS !== 'off',
})));
app.get('/api/discover/row/:id', (req, res) => {
  const list = DEMO_ROWS[req.params.id] ?? [];
  const page = Number(req.query.page) || 1;
  res.json({ id: req.params.id, page, totalPages: 2, items: shown(rotate(list, page - 1).map((t, i) => demoItem(t, i + page))) });
});
app.get('/api/discover/genre/:type/:id', (req, res) => {
  const kind = req.params.type === 'tv' ? 'series' : 'movie';
  const name = demoGenres(kind).find((g) => String(g.id) === req.params.id)?.name;
  res.json({ page: 1, totalPages: 1, items: ALL.filter((t) => t.kind === kind && (!name || t.genres.includes(name))).map(demoItem) });
});
/* Issue reports, watchlists, personal notifications, collections and people (demo). */
type DemoIssue = { id: number; type: string; tmdbId: number; title: string; poster?: string; season?: number; episode?: number; kind: string; message: string; reportedBy: string; reportedById: string; status: string; createdAt: string; updatedAt: string; resolvedAt?: string; resolvedBy?: string; commentCount: number; comments: { id: number; by: string; byAdmin: boolean; message: string; at: string }[] };
const demoIssues: DemoIssue[] = [
  { id: 3, type: 'tv', tmdbId: tmdbOf(SERIES[1]!.title), title: SERIES[1]!.title, poster: poster(SERIES[1]!.title), season: 2, episode: 4, kind: 'audio', message: 'The sound drifts out of sync from about 20 minutes in.', reportedBy: 'Maya', reportedById: 'u-maya', status: 'open', createdAt: iso(5 * HOUR), updatedAt: iso(2 * HOUR), commentCount: 1, comments: [{ id: 1, by: 'Alex', byAdmin: true, message: 'Thanks, looking for a better copy now.', at: iso(2 * HOUR) }] },
  { id: 2, type: 'movie', tmdbId: tmdbOf(MOVIES[2]!.title), title: MOVIES[2]!.title, poster: poster(MOVIES[2]!.title), kind: 'subtitles', message: 'English subtitles are missing.', reportedBy: 'Jordan', reportedById: 'u-jordan', status: 'open', createdAt: iso(DAY), updatedAt: iso(DAY), commentCount: 0, comments: [] },
  { id: 1, type: 'movie', tmdbId: tmdbOf(MOVIES[4]!.title), title: MOVIES[4]!.title, poster: poster(MOVIES[4]!.title), kind: 'video', message: 'Blocky picture in the night scenes.', reportedBy: 'Leo', reportedById: 'u-leo', status: 'resolved', createdAt: iso(6 * DAY), updatedAt: iso(4 * DAY), resolvedAt: iso(4 * DAY), resolvedBy: 'Alex', commentCount: 1, comments: [{ id: 2, by: 'Alex', byAdmin: true, message: 'Swapped for the 4K remux.', at: iso(4 * DAY) }] },
];
const issueCounts = () => ({ open: demoIssues.filter((i) => i.status === 'open').length, resolved: demoIssues.filter((i) => i.status === 'resolved').length });
app.get('/api/issues', (req, res) => res.json({ issues: demoIssues.filter((i) => !req.query.status || i.status === req.query.status).map(({ comments: _c, ...i }) => i), counts: issueCounts() }));
app.get('/api/issues/:id', (req, res) => res.json(demoIssues.find((i) => i.id === Number(req.params.id))));
app.post('/api/issues', (req, res) => {
  const i: DemoIssue = { ...req.body, id: demoIssues.length + 1, reportedBy: 'Alex', reportedById: 'u-alex', status: 'open', createdAt: iso(0), updatedAt: iso(0), commentCount: 0, comments: [] };
  demoIssues.unshift(i);
  res.json(i);
});
app.post('/api/issues/:id/comments', (req, res) => {
  const i = demoIssues.find((x) => x.id === Number(req.params.id))!;
  i.comments.push({ id: Date.now(), by: 'Alex', byAdmin: true, message: req.body.message, at: iso(0) });
  i.commentCount = i.comments.length;
  res.json(i);
});
app.post('/api/issues/:id/status', (req, res) => {
  const i = demoIssues.find((x) => x.id === Number(req.params.id))!;
  Object.assign(i, { status: req.body.status, resolvedBy: req.body.status === 'resolved' ? 'Alex' : undefined, resolvedAt: req.body.status === 'resolved' ? iso(0) : undefined });
  res.json(i);
});
const demoWatchlist = [MOVIES[5]!, SERIES[3]!, MOVIES[8]!, SERIES[0]!].map((t, i) => ({ type: t.kind === 'movie' ? 'movie' : 'tv', tmdbId: tmdbOf(t.title), title: t.title, year: t.year, poster: poster(t.title), addedAt: iso((i + 1) * DAY), source: i === 1 ? 'plex' : 'streamforge' }));
const demoWatchSettings = { autoRequest: true, plex: { enabled: true, lastSync: iso(12 * 60_000) } };
app.get('/api/watchlist', json(() => ({ items: demoWatchlist, settings: demoWatchSettings, plexAvailable: true })));
app.post('/api/watchlist', (req, res) => {
  demoWatchlist.unshift({ ...req.body, addedAt: iso(0), source: 'streamforge' });
  res.json({ added: true, requested: demoWatchSettings.autoRequest ? { ok: true } : undefined });
});
app.delete('/api/watchlist/:type/:id', (req, res) => {
  const n = demoWatchlist.findIndex((w) => w.tmdbId === Number(req.params.id));
  if (n >= 0) demoWatchlist.splice(n, 1);
  res.json({ ok: true });
});
app.put('/api/watchlist/settings', (req, res) => {
  Object.assign(demoWatchSettings, req.body);
  res.json(demoWatchSettings);
});
app.post('/api/watchlist/sync', json(() => ({ added: 1 })));
const demoPersonal = { channels: { email: 'alex@example.com', ntfyTopic: 'alex-streamforge', events: { ready: true, declined: true, issues: true } }, available: { email: true, ntfy: true, pushover: true, telegram: false, discord: true } };
app.get('/api/me/notify', json(() => demoPersonal));
const DEMO_TOKENS = [
  { id: 'a1b2c3d4e5f6', kind: 'calendar', name: 'Only what I asked for', userId: 'u1', userName: 'Alex', readOnly: true, hint: 'x9Qa', createdAt: iso(12 * DAY), lastUsedAt: iso(40 * MIN) },
  { id: 'b1b2c3d4e5f6', kind: 'api', name: 'Home Assistant', userId: 'u1', userName: 'Alex', readOnly: true, hint: 'Lm3e', createdAt: iso(30 * DAY), lastUsedAt: iso(2 * MIN) },
];
const DEMO_STATUS_SERVICES = ['Jellyfin', 'Sonarr', 'Radarr', 'Seerr', 'Prowlarr', 'qBittorrent'];
app.get('/api/public/status', json(() => ({
  title: 'Home media status',
  message: 'Planned maintenance Sunday 09:00–10:00: Jellyfin restarts for an update.',
  overall: 'degraded',
  checkedAt: iso(20_000),
  services: DEMO_STATUS_SERVICES.map((name, i) => ({ id: name.toLowerCase(), name, status: i === 4 ? 'degraded' : 'healthy', uptime: i === 4 ? 0.933 : 1, checks: Array.from({ length: 30 }, (_, j) => !(i === 4 && (j === 12 || j === 27))) })),
})));
let demoPolicies = {
  enabled: true,
  policies: [
    { id: 'kids', name: 'School nights', enabled: true, everyone: false, users: [{ name: 'Mia' }], except: [], curfew: { from: '21:30', to: '06:30', days: 'weekdays' }, action: 'stop', message: '', graceSeconds: 300 },
    { id: 'all', name: 'Fair use', enabled: true, everyone: true, users: [], except: [{ name: 'Alex' }], maxStreams: 2, maxRemote: 1, action: 'message', message: '', graceSeconds: 120 },
  ] as unknown[],
};
const policyView = () => ({
  ...demoPolicies,
  last: { at: iso(20_000), streams: 3, breaches: 0 },
  recent: [{ at: iso(26 * HOUR), policy: 'School nights', user: 'Mia', title: 'Low Tide – Signal Fire', breach: 'curfew', did: 'stopped' }, { at: iso(26 * HOUR + 300_000), policy: 'School nights', user: 'Mia', title: 'Low Tide – Signal Fire', breach: 'curfew', did: 'messaged' }],
  viewers: ['Alex', 'Sam', 'Mia', 'Jordan', 'Priya'].map((name) => ({ name })),
  canMessage: true,
});
app.get('/api/settings/stream-policies', json(policyView));
app.put('/api/settings/stream-policies', (req, res) => {
  demoPolicies = { ...demoPolicies, ...(req.body as object) };
  res.json(policyView());
});
app.get('/api/settings/status-page', json(() => ({ settings: { enabled: true, title: 'Home media status', message: 'Planned maintenance Sunday 09:00–10:00: Jellyfin restarts for an update.', hidden: ['qbittorrent'] }, services: DEMO_STATUS_SERVICES.map((name) => ({ id: name.toLowerCase(), name })) })));
app.get('/api/settings/mqtt', json(() => ({ settings: { enabled: true, url: 'mqtt://homeassistant.local:1883', username: 'streamforge', passwordSet: true, baseTopic: 'streamforge', discoveryPrefix: 'homeassistant', intervalSeconds: 30 }, status: { enabled: true, connected: true, since: iso(3 * DAY), lastPublish: iso(12_000) } })));
app.get('/api/settings/tautulli', json(() => ({ running: false, read: 18234, total: 18234, imported: 17012, skipped: 1222, startedAt: iso(6 * DAY + 4 * MIN), finishedAt: iso(6 * DAY) })));
app.get('/api/me/tokens', json(() => ({ tokens: DEMO_TOKENS, apiBlocked: null, calendarAll: true })));
app.get('/api/settings/tokens', json(() => ({ tokens: [...DEMO_TOKENS, { id: 'c1b2c3d4e5f6', kind: 'calendar', name: 'Only what I asked for', userId: 'u2', userName: 'Jonah', readOnly: true, hint: 'Pq7r', createdAt: iso(3 * DAY) }] })));
app.put('/api/me/notify', (req, res) => {
  const { events, ...rest } = req.body ?? {};
  Object.assign(demoPersonal.channels, rest, { events: { ...demoPersonal.channels.events, ...events } });
  res.json(demoPersonal);
});
app.post('/api/me/notify/test', json(() => ({ sent: 3, failed: [] })));
const demoShared = { smtp: { host: 'smtp.example.com', port: 587, secure: false, user: 'streamforge', from: 'StreamForge <streamforge@example.com>', passSet: true }, telegram: false, pushover: true, ntfyServer: 'https://ntfy.sh' };
app.get('/api/notify/personal', json(() => demoShared));
app.put('/api/notify/personal', json(() => demoShared));
app.post('/api/requests/blocklist', (req, res) => {
  const { blocked, ...item } = req.body;
  ownSettings.blocklist = ownSettings.blocklist.filter((b) => b.tmdbId !== item.tmdbId);
  if (blocked) ownSettings.blocklist.push(item);
  res.json({ blocklist: ownSettings.blocklist });
});
app.post('/api/requests/bulk', (req, res) => res.json({ requested: req.body.items.length, results: req.body.items.map((i: { tmdbId: number; title?: string }) => ({ ...i, ok: true })) }));
app.put(/^\/api\/requests\/\d+$/, json(() => ({ ok: true })));
app.get('/api/discover/collection/:id', json(() => ({
  id: 7001,
  name: 'The Lighthouse Collection',
  overview: 'Three films about the keepers of the last lighthouse on the edge of the map, and the ships that still find it.',
  poster: poster(MOVIES[0]!.title),
  backdrop: backdropUrl(MOVIES[0]!.title),
  items: MOVIES.slice(0, 4).map((t, i) => ({ ...demoItem(t, i), status: (['available', 'available', 'none', 'none'] as const)[i] })),
})));
app.get('/api/discover/person/:id', (req, res) => {
  const n = Math.max(0, Number(req.params.id) - 5000);
  const name = CAST[n] ?? CAST[0]!;
  res.json({
    id: Number(req.params.id),
    name,
    department: 'Acting',
    birthday: '1986-04-12',
    placeOfBirth: 'Portsmouth, England',
    biography: `${name} started out in theatre before a run of small film parts led to a breakout role as Captain Vale. Since then they have moved between quiet dramas and big science fiction, and lately behind the camera too.`,
    credits: rotate(ALL, n + 2).slice(0, 14).map((t, i) => ({ ...demoItem(t, i), role: ['Captain Vale', 'Ada', 'The Keeper', 'Herself', 'Jonas', 'Mira', 'Director'][i % 7] })),
  });
});
app.get('/api/discover/browse/:type', (req, res) => {
  const kind = req.params.type === 'tv' ? 'series' : 'movie';
  const g = demoGenres(kind).find((x) => String(x.id) === req.query.genre)?.name;
  let list = ALL.filter((t) => t.kind === kind && (!g || t.genres.includes(g)) && (!req.query.yearFrom || t.year >= Number(req.query.yearFrom)) && (!req.query.yearTo || t.year <= Number(req.query.yearTo)) && (!req.query.minRating || t.rating >= Number(req.query.minRating)));
  if (req.query.sort === 'rating') list = [...list].sort((a, b) => b.rating - a.rating);
  if (req.query.sort === 'newest') list = [...list].sort((a, b) => b.year - a.year);
  res.json({ page: 1, totalPages: 1, items: list.map(demoItem) });
});
const demoRows: { rows: { id: string; name: string; type: string; filters: Record<string, unknown>; keywordName?: string }[] } = { rows: [{ id: 'row1', name: 'Space adventures', type: 'movie', filters: { keyword: 9882, sort: 'popular' }, keywordName: 'space' }] };
app.get('/api/discover/rows', json(() => demoRows));
app.put('/api/discover/rows', (req, res) => {
  demoRows.rows = req.body.rows;
  res.json(demoRows);
});
app.get('/api/discover/keywords', (req, res) => res.json({ keywords: ['space', 'space station', 'spaceship'].filter((k) => k.includes(String(req.query.q ?? '').toLowerCase())).map((name, i) => ({ id: 9882 + i, name })) }));

/* Requests API for apps (demo). */
const demoAppApi = { enabled: true, key: 'demo-app-key-0123456789abcdefghijklmnop', people: 4, tmdb: true, ownRequests: true };
app.get('/api/app-api', json(() => demoAppApi));
app.put('/api/app-api', (req, res) => {
  demoAppApi.enabled = !!req.body?.enabled;
  res.json(demoAppApi);
});
app.post('/api/app-api/new-key', json(() => demoAppApi));

/* StreamForge accounts (demo). */
const demoAccounts = {
  settings: { signIn: true },
  accounts: [
    { id: 'sf-1a2b3c4d5e6f7a8b', username: 'robin', name: 'Robin', createdAt: iso(21 * DAY), createdBy: 'Alex', disabled: false, lastLoginAt: iso(2 * HOUR) },
    { id: 'sf-9f8e7d6c5b4a3210', username: 'grandma.june', name: 'June', createdAt: iso(60 * DAY), createdBy: 'Alex', disabled: false, lastLoginAt: iso(4 * DAY) },
    { id: 'sf-00aa11bb22cc33dd', username: 'theo', name: 'Theo', createdAt: iso(90 * DAY), createdBy: 'Maya', disabled: true },
  ],
  invites: [{ id: 'Zk3pQ9wLx1aB', note: 'Uncle Pete', createdAt: iso(1 * DAY), createdBy: 'Alex', expiresAt: ahead(6 * DAY) }],
};
app.get('/api/accounts', json(() => demoAccounts));
app.put('/api/accounts/settings', (req, res) => {
  demoAccounts.settings.signIn = !!req.body?.signIn;
  res.json(demoAccounts);
});
app.post('/api/accounts/invites', (req, res) => res.json({ ...demoAccounts, token: 'demo-invite-0123456789abcdefghijklmnopqrstu', kind: 'invite', expiresAt: ahead((req.body?.days ?? 7) * DAY) }));
app.delete('/api/accounts/invites/:id', (req, res) => {
  demoAccounts.invites = demoAccounts.invites.filter((i) => i.id !== req.params.id);
  res.json(demoAccounts);
});
app.put('/api/accounts/:id', (req, res) => {
  const a = demoAccounts.accounts.find((x) => x.id === req.params.id);
  if (a && req.body?.disabled !== undefined) a.disabled = req.body.disabled;
  res.json(demoAccounts);
});
app.post('/api/accounts/:id/reset', (_req, res) => res.json({ ...demoAccounts, token: 'demo-reset-0123456789abcdefghijklmnopqrstuvw', kind: 'reset', expiresAt: ahead(2 * DAY) }));
app.delete('/api/accounts/:id', (req, res) => {
  demoAccounts.accounts = demoAccounts.accounts.filter((x) => x.id !== req.params.id);
  res.json(demoAccounts);
});
app.get('/api/auth/local', json(() => ({ enabled: true })));
app.get('/api/auth/invite/:token', (req, res) =>
  res.json(req.params.token.startsWith('demo-reset') ? { valid: true, kind: 'reset', username: 'robin', name: 'Robin', expiresAt: ahead(2 * DAY) } : req.params.token.startsWith('demo') ? { valid: true, kind: 'invite', note: 'Uncle Pete', expiresAt: ahead(6 * DAY) } : { valid: false }),
);
app.post('/api/auth/invite/:token', json(() => ({ user: demoUser })));
app.post('/api/auth/local/login', json(() => ({ user: demoUser })));
app.post('/api/auth/password', json(() => ({ ok: true })));

const demoTmdb = { keySet: false, builtIn: true, language: 'en-US', region: 'GB' as string | undefined };
app.get('/api/requests/tmdb/options', json(() => ({
  languages: ['de-DE', 'en-AU', 'en-GB', 'en-US', 'es-ES', 'es-MX', 'fr-CA', 'fr-FR', 'it-IT', 'ja-JP', 'nl-NL', 'pt-BR', 'pt-PT', 'sv-SE'],
  countries: [['AU', 'Australia'], ['BR', 'Brazil'], ['CA', 'Canada'], ['DE', 'Germany'], ['ES', 'Spain'], ['FR', 'France'], ['GB', 'United Kingdom'], ['IE', 'Ireland'], ['JP', 'Japan'], ['NL', 'Netherlands'], ['NZ', 'New Zealand'], ['US', 'United States of America'], ['ZA', 'South Africa']].map(([code, name]) => ({ code, name })),
})));
app.put('/api/requests/system', (req, res) => {
  ownSettings.mode = req.body?.system === 'streamforge' ? 'on' : 'off';
  res.json(ownView());
});
app.get('/api/requests/tmdb', json(() => demoTmdb));
app.put('/api/requests/tmdb', (req, res) => {
  if (req.body?.key === null) demoTmdb.keySet = false;
  else if (req.body?.key) demoTmdb.keySet = true;
  if (req.body?.language) demoTmdb.language = req.body.language;
  if (req.body?.region !== undefined) demoTmdb.region = req.body.region ?? undefined;
  res.json(demoTmdb);
});
app.put('/api/requests/settings', (req, res) => {
  Object.assign(ownSettings, req.body);
  res.json(ownView());
});
app.post('/api/requests/import-seerr', json(() => ({ added: 41, skipped: 0, total: 41 })));
app.get('/api/requests/me', json(() => (OWN_REQUESTS ? { source: 'streamforge', own: true, quota: { exempt: true, days: 7, movies: { used: 1, limit: 0 }, seasons: { used: 2, limit: 0 } }, can4k: { movie: true, tv: false }, canChoose: true, pushDevices: 1 } : { source: 'seerr', own: false })));
app.get('/api/requests/push-key', json(() => ({ publicKey: 'BDemoDemoDemo' })));
app.post('/api/requests/push/:action', json(() => ({ subscribed: true, devices: 1 })));
app.post('/api/requests/:id/cancel', json(() => ({ ok: true })));
app.get('/api/infinidisk/overview', json(infinidisk));

/* ------------------------- newer features (demo) ------------------------- */

const ALBUMS = [
  { title: 'Paper Satellites', creator: 'The Quiet Hours' },
  { title: 'Northern Static', creator: 'Mira Vale' },
  { title: 'Tidelines', creator: 'Harbor Lights' },
  { title: 'Glasshouse', creator: 'Ember Choir' },
];
const BOOKS = [
  { title: 'The Cartographer’s Daughter', creator: 'Elin Marsh' },
  { title: 'A Lantern for Kessa', creator: 'Tomas Reed' },
  { title: 'Salt and Signal', creator: 'Iris Okafor' },
];
app.get(['/api/lidarr/overview', '/api/readarr/overview'], (req, res) => {
  const music = req.path.includes('lidarr');
  const list = music ? ALBUMS : BOOKS;
  res.json({
    kind: music ? 'lidarr' : 'readarr',
    stats: music ? { creators: 214, monitored: 188, releases: 1630, files: 18_402, total: 19_120, sizeOnDisk: 1.6 * TB } : { creators: 96, monitored: 71, releases: 742, files: 655, total: 701, sizeOnDisk: 48 * GB },
    queue: [
      { id: 1, title: list[0]!.creator, subtitle: list[0]!.title, releaseTitle: `${list[0]!.creator} - ${list[0]!.title} (FLAC)`, status: 'downloading', client: 'qBittorrent', quality: music ? 'FLAC' : 'EPUB', size: 640 * 1024 ** 2, sizeLeft: 210 * 1024 ** 2, progress: 0.67, timeLeft: '00:04:12' },
    ],
    upcoming: list.slice(1).map((a, i) => ({ id: i + 10, title: a.title, creator: a.creator, date: ahead((i + 2) * 5 * DAY) })),
  });
});
app.get(['/api/lidarr/missing', '/api/readarr/missing'], (req, res) => {
  const list = req.path.includes('lidarr') ? ALBUMS : BOOKS;
  res.json({ total: list.length, page: 1, pageSize: 25, items: list.map((a, i) => ({ id: i + 1, title: a.title, subtitle: a.creator, date: iso((i + 1) * 40 * DAY) })) });
});
app.get('/api/whisparr/overview', json(() => ({
  kind: 'whisparr',
  flavour: 'sites',
  stats: { items: 18, monitored: 15, downloaded: 412, missing: 37, sizeOnDisk: 1.9e12 },
  queue: { total: 1, items: [{ title: 'Release.2026.12.07.1080p-DEMO', status: 'downloading', progress: 0.42, timeLeft: '00:12:40' }] },
})));
app.get('/api/tdarr/overview', json(() => ({
  kind: 'tdarr',
  nodes: [{ name: 'Tower', paused: false, workers: 2 }, { name: 'Mini PC', paused: true, workers: 0 }],
  workers: [
    { node: 'Tower', file: 'Copper.Valley.S02E04.1080p.WEB-DL.mkv', type: 'transcodegpu', progress: 0.63, status: 'Processing', eta: '0:04:12' },
    { node: 'Tower', file: 'Quiet.Orbit.2024.2160p.UHD.mkv', type: 'healthcheckcpu', progress: 0.18, status: 'Health check', eta: '0:01:50' },
  ],
  stats: { files: 8421, transcodes: 2310, healthChecks: 8102, savedBytes: 3.4e12, queued: 214, done: 8133, errors: 12 },
})));
app.get('/api/unmanic/overview', json(() => ({
  kind: 'unmanic',
  workers: [{ name: 'Worker-1', idle: false, paused: false, file: 'Northbound.2023.1080p.mkv', progress: 0.37 }, { name: 'Worker-2', idle: true, paused: false }],
  pending: { total: 9, items: ['Low.Tide.S01E05.mkv', 'Low.Tide.S01E06.mkv', 'Signal.Fire.S03E01.mkv'].map((file, i) => ({ id: i + 1, file, status: 'pending' })) },
  history: { total: 1284, succeeded: 1270, failed: 14, items: ['Signal.Fire.S02E10.mkv', 'Copper.Valley.S02E03.mkv', 'Quiet.Orbit.2024.mkv'].map((label, i) => ({ id: i + 1, label, ok: i !== 2, at: iso((i + 1) * HOUR) })) },
})));
app.get('/api/audiobookshelf/overview', json(() => ({
  kind: 'audiobookshelf',
  libraries: [
    { id: 'books', name: 'Audiobooks', type: 'book', items: 642, authors: 311, hours: 7420, size: 4.1e11 },
    { id: 'pods', name: 'Podcasts', type: 'podcast', items: 38, hours: 1210, size: 9.2e10 },
  ],
  listening: [{ id: 's1', title: 'The Long Way Home', author: 'Mara Ellis', user: 'Sam', device: 'Android', progress: 0.58 }],
})));
app.get('/api/opensubsonic/overview', json(() => ({
  kind: 'opensubsonic',
  serverName: SUBSONIC_NAME,
  stats: { artists: 1284, albums: 3917, songs: 42630, playlists: 58, hours: 6120 },
  playing: [
    { id: 'p1', title: 'Cardigan Weather', artist: 'Mara Ellis', album: 'Northbound', user: 'Sam', minutesAgo: 2 },
    { id: 'p2', title: 'Slow Signal', artist: 'Pia Lund', album: 'Copper Valley', user: 'Robin', minutesAgo: 0 },
  ],
  // The Extended info switch in Settings decides whether this section exists.
  ...(demoSaved.opensubsonic?.extendedInfo === false
    ? {}
    : {
        activity: {
          total: 5,
          counts: [
            { id: 'downloading', label: 'Downloading', count: 2 },
            { id: 'queued', label: 'Queued', count: 1 },
            { id: 'review', label: 'Review', count: 1 },
            { id: 'failed', label: 'Failed', count: 1 },
          ],
          items: [
            { id: 'q1', title: 'Cardigan Weather', artist: 'Mara Ellis', album: 'Northbound', status: 'processing', statusLabel: 'Downloading', progressLabel: '64%', causeKind: 'playlist', causeName: 'Road Trip' },
            { id: 'q2', title: 'Slow Signal', artist: 'Pia Lund', album: 'Copper Valley', status: 'processing', statusLabel: 'Downloading', progressLabel: '12%', causeKind: 'playlist', causeName: 'Night Drive' },
            { id: 'q3', title: 'The Long Way Home', artist: 'Mara Ellis', status: 'pending', statusLabel: 'Queued', causeKind: 'manual' },
            { id: 'q4', title: 'Lanterns Over Kell', artist: 'J. Okafor', status: 'blocked', statusLabel: 'Needs review', error: null, progressLabel: null, causeKind: 'playlist', causeName: 'Road Trip' },
            { id: 'q5', title: 'Signal Fire', artist: 'K. Mensah', status: 'failed', statusLabel: 'Failed', error: 'No usable source found', progressLabel: null, causeKind: 'playlist', causeName: 'Night Drive' },
          ],
        },
      }),
})));
const spokarrBook = (id: string, title: string, author: string, status: string, user: string, ago: number, extra: Record<string, unknown> = {}) => ({ id, title, author, status, stalled: false, user, at: iso(ago * HOUR), updatedAt: iso(ago * HOUR * 0.5), ...extra });
app.get('/api/spokarr/overview', json(() => ({
  kind: 'spokarr',
  canManage: true,
  counts: { total: 57, pending: 2, active: 2, available: 49, failed: 2 },
  pending: [spokarrBook('r1', 'The Salt Road', 'Ines Calder', 'pending', 'Sam', 3), spokarrBook('r2', 'A Map of Quiet Places', 'Theo Marsh', 'pending', 'Robin', 9)],
  active: [
    spokarrBook('r3', 'The Long Way Home', 'Mara Ellis', 'downloading', 'Sam', 1, { progress: 0.64, eta: '12m' }),
    spokarrBook('r4', 'Lanterns Over Kell', 'J. Okafor', 'processing', 'Alex', 2, { progress: 1 }),
  ],
  recent: [
    spokarrBook('r5', 'Northbound', 'Pia Lund', 'available', 'Robin', 20),
    spokarrBook('r6', 'The Copper Garden', 'Ada Voss', 'not_found', 'Sam', 30, { problem: 'nothing_found' }),
    spokarrBook('r7', 'Signal Fire', 'K. Mensah', 'available', 'Alex', 52),
  ],
})));
app.post('/api/spokarr/requests/:id/:decision', json(() => ({ ok: true })));

const shokoEp = (n: number, series: string, title: string, number: number, airDate: string, type = 'Episode') => ({ key: `e${n}-${number}-${type}`, seriesId: n, series, title, number, type, airDate });
app.get('/api/shoko/overview', json(() => ({
  canManage: true,
  stats: { series: 214, groups: 171, files: 6342, size: 4.1e12, watchedHours: 1873, missingEpisodes: 96, missingCollecting: 14, unrecognised: 3, missingLinks: 7, multipleFiles: 22, duplicates: 4 },
  queue: { waiting: 2, blocked: 0, total: 2, running: ['Getting AniDB file info'] },
  recent: [
    shokoEp(1, 'Starfall Academy', 'The Seventh Bell', 7, '2026-12-06'),
    shokoEp(1, 'Starfall Academy', 'Lanterns at Dusk', 6, '2026-11-29'),
    shokoEp(2, 'Iron Garden', 'Rootbound', 12, '2026-12-05'),
    shokoEp(3, 'Paper Moon Courier', 'Special Delivery', 1, '2026-12-01', 'Special'),
    shokoEp(4, 'Tidewater Saga', 'What the River Kept', 24, '2026-11-30'),
  ],
  missing: {
    total: 3,
    items: [
      { id: 2, anidbId: 90001, title: 'Iron Garden', count: 4 },
      { id: 4, anidbId: 90002, title: 'Tidewater Saga', count: 2 },
      { id: 5, anidbId: 90003, title: 'Kitsune Street Diaries', count: 1 },
    ],
  },
  unrecognised: {
    total: 3,
    items: [
      { id: 501, name: '[Group] Starfall Academy - 08 [1080p].mkv', path: 'Anime/Starfall Academy/[Group] Starfall Academy - 08 [1080p].mkv', size: 1.4e9, at: iso(2 * HOUR) },
      { id: 502, name: 'Iron Garden OVA.mkv', path: 'Anime/Iron Garden/Iron Garden OVA.mkv', size: 9.2e8, at: iso(30 * HOUR) },
      { id: 503, name: 'tidewater_ncop.mp4', path: 'Downloads/tidewater_ncop.mp4', size: 1.1e8, at: iso(80 * HOUR) },
    ],
  },
})));
app.get('/api/shoko/series/search', json(() => [
  { id: 1, anidbId: 90004, title: 'Starfall Academy', local: 7, total: 12 },
  { id: 2, anidbId: 90001, title: 'Iron Garden', local: 8, total: 12 },
]));
app.get('/api/shoko/series/:id/episodes', json(() => Array.from({ length: 12 }, (_, i) => ({ id: 1000 + i, type: 'Episode', number: i + 1, title: `Episode ${i + 1}`, hasFile: i < 7 }))));
app.post('/api/shoko/files/:id/rescan', json(() => ({ ok: true })));
app.post('/api/shoko/files/:id/link', json(() => ({ ok: true })));
app.post('/api/shoko/import', json(() => ({ ok: true })));
app.get('/api/autobrr/overview', json(() => ({
  kind: 'autobrr',
  stats: { total: 48210, filtered: 912, rejected: 47298, approved: 701, pushRejected: 198, errors: 13 },
  networks: [{ name: 'Tracker A', enabled: true, healthy: true, channels: 2 }, { name: 'Tracker B', enabled: true, healthy: false, channels: 1 }, { name: 'Tracker C', enabled: false, channels: 1 }],
  filters: { total: 9, enabled: 7 },
  releases: ['Copper.Valley.S02E05.1080p.WEB.h264-DEMO', 'Quiet.Orbit.2024.2160p.WEB-DL.DDP5.1-DEMO', 'Signal.Fire.S03E02.720p.HDTV-DEMO'].map((name, i) => ({ id: i + 1, name, filter: i ? 'Movies 4K' : 'TV 1080p', indexer: 'Tracker A', at: iso((i * 7 + 3) * 60_000), status: (['approved', 'rejected', 'filtered'] as const)[i] })),
})));
app.get('/api/bazarr/overview', json(() => ({
  counts: { episodes: 23, movies: 6, providerIssues: 1, healthIssues: 0 },
  episodes: { total: 23, items: ['Low Tide', 'Signal Fire', 'Copper Valley'].map((t, i) => ({ seriesId: i + 1, episodeId: i + 10, title: t, subtitle: `S0${i + 1}E0${i + 3} · Episode ${i + 3}`, missing: i ? ['English', 'Spanish'] : ['English (HI)'] })) },
  movies: { total: 6, items: ['Quiet Orbit', 'Northbound'].map((t, i) => ({ movieId: i + 1, title: t, missing: ['English'] })) },
  history: ['Atlas Station', 'Saltwind', 'Kitchen Brigade'].map((t, i) => ({ kind: i === 1 ? 'movie' : 'episode', title: t, subtitle: i === 1 ? '' : `S01E0${i + 1}`, language: 'English', provider: 'opensubtitlescom', description: 'English subtitles downloaded', at: iso((i + 1) * 3 * HOUR) })),
})));

const clientItems = (seed: string, torrent: boolean) =>
  (torrent ? ['Atlas.Station.S01E07.2160p.WEB-DL', 'Paper.Kingdoms.2023.1080p.BluRay', 'Copper.Valley.S03.1080p.WEB', 'Quiet.Orbit.2024.2160p.UHD.BluRay'] : ['Northbound.2025.1080p.WEB-DL', 'Low.Tide.S02E05.1080p.HDTV']).map((name, i) => {
    const r = rng(`${seed}${i}`);
    const size = (2 + r() * 40) * GB;
    const progress = i === 0 ? 0.42 : i === 1 && torrent ? 1 : i === 2 ? 0.88 : 1;
    const seeding = torrent && progress >= 1;
    return {
      id: `${seed}-${i}`,
      name,
      state: progress < 1 ? 'downloading' : seeding ? 'seeding' : 'completed',
      progress,
      size,
      downloaded: size * progress,
      downSpeed: progress < 1 ? (8 + r() * 30) * 1024 ** 2 : 0,
      upSpeed: seeding ? (0.5 + r() * 3) * 1024 ** 2 : 0,
      eta: progress < 1 ? Math.round(600 + r() * 3000) : undefined,
      ratio: torrent ? Math.round(r() * 300) / 100 : undefined,
      category: name.includes('S0') ? 'tv' : 'movies',
      addedAt: iso((i + 1) * 9 * HOUR),
    };
  });
app.get('/api/clients', json(() => {
  const qb = clientItems('qb', true);
  const sab = clientItems('sab', false);
  const sum = (l: typeof qb, k: 'downSpeed' | 'upSpeed') => l.reduce((n, i) => n + i[k], 0);
  return {
    clients: [
      { id: 'qb', type: 'qbittorrent', typeName: 'qBittorrent', name: 'Seedbox', online: true, version: '5.1.2', protocol: 'torrent', downSpeed: sum(qb, 'downSpeed'), upSpeed: sum(qb, 'upSpeed'), downLimit: 0, upLimit: 5 * 1024 ** 2, paused: false, freeSpace: 3.1 * TB, items: qb, latencyMs: 41 },
      { id: 'sab', type: 'sabnzbd', typeName: 'SABnzbd', name: 'Usenet', online: true, version: '4.5.1', protocol: 'usenet', downSpeed: sum(sab, 'downSpeed'), upSpeed: 0, paused: false, freeSpace: 3.1 * TB, items: sab, latencyMs: 22 },
    ],
    history: Array.from({ length: 120 }, (_, i) => {
      const r = rng(`dl${Math.floor((Date.now() - (119 - i) * 5000) / 5000)}`);
      return { t: Date.now() - (119 - i) * 5000, down: (25 + r() * 35 + Math.sin(i / 9) * 10) * 1024 ** 2, up: (2 + r() * 3) * 1024 ** 2 };
    }),
    sampleIntervalMs: 5000,
  };
}));
app.get('/api/settings/clients', json(() => ({
  clients: [
    { id: 'qb', type: 'qbittorrent', name: 'Seedbox', url: 'https://qbit.example.com', username: 'alex', enabled: true, passwordSet: true, apiKeySet: false, createdAt: iso(40 * DAY) },
    { id: 'sab', type: 'sabnzbd', name: 'Usenet', url: 'https://sab.example.com', username: '', enabled: true, passwordSet: false, apiKeySet: true, apiKeyHint: '••••a91c', createdAt: iso(40 * DAY) },
  ],
  types: [
    { id: 'qbittorrent', name: 'qBittorrent', fields: ['username', 'password', 'apiKey'] },
    { id: 'transmission', name: 'Transmission', fields: ['username', 'password'] },
    { id: 'biglybt', name: 'BiglyBT', fields: ['username', 'password'] },
    { id: 'rtorrent', name: 'rTorrent', fields: ['username', 'password'] },
    { id: 'deluge', name: 'Deluge', fields: ['password'] },
    { id: 'sabnzbd', name: 'SABnzbd', fields: ['apiKey'] },
    { id: 'nzbget', name: 'NZBGet', fields: ['username', 'password'] },
  ],
})));

// Buffering diagnosis over a made-up timeline (see demo-diagnosis.ts).
let demoUpload: number | null = 50;
const diagTicks = demoTicks();
const diagIncidents = findIncidents(diagTicks);
const diagStatus = () => {
  const plays = new Map<string, { id: string; user: string; title: string; device?: string; remote: boolean; first: number; last: number }>();
  for (const t of diagTicks) for (const p of t.streams) {
    const cur = plays.get(p.id);
    if (cur) cur.last = t.t;
    else plays.set(p.id, { id: p.id, user: p.user, title: p.title, device: p.device, remote: p.remote, first: t.t, last: t.t });
  }
  return {
    recording: true,
    since: diagTicks[0]?.t,
    sampleMs: 15_000,
    keepDays: 3,
    uploadMbps: demoUpload,
    hostMetrics: true,
    incidents: diagIncidents,
    plays: [...plays.values()].sort((a, b) => b.last - a.last),
  };
};
app.get('/api/diagnosis', json(diagStatus));
app.put('/api/diagnosis/settings', (req, res) => {
  demoUpload = typeof req.body?.uploadMbps === 'number' ? req.body.uploadMbps : null;
  res.json(diagStatus());
});
app.get('/api/diagnosis/explain', (req, res) => {
  const opts = { uploadBps: demoUpload ? demoUpload * 1e6 : undefined, history: diagTicks };
  const inc = diagIncidents.find((i) => i.id === req.query.incident);
  if (inc) return void res.json({ incident: inc, ...analyse(diagTicks, { from: inc.start, to: inc.end, session: inc.session }, opts) });
  const at = Number(req.query.at);
  if (!at) return void res.status(400).json({ error: 'bad_request', message: 'Pick a time to check' });
  const session = typeof req.query.session === 'string' ? req.query.session : undefined;
  const near = diagIncidents.find((i) => i.session === session && Math.abs(i.start - at) < 10 * 60_000);
  if (near) return void res.json({ incident: near, ...analyse(diagTicks, { from: near.start, to: near.end, session }, opts) });
  res.json({ ...analyse(diagTicks, { from: at - 60_000, to: at + 30_000, session }, opts) });
});

// A newer release, so the update notice shows in the demo.
const demoReleases = [
  {
    version: '1.8.0',
    name: 'v1.8.0',
    url: 'https://github.com/ashveebee/streamforge/releases',
    publishedAt: iso(1 * DAY),
    notes: parseNotes('### Features\n\n* learn what each device can play, and predict it for the library ([20ab29e](x))\n* see when a new StreamForge release is out\n\n### Bug Fixes\n\n* stall list scrolls on small phones'),
  },
  {
    version: '1.7.0',
    name: 'v1.7.0',
    url: 'https://github.com/ashveebee/streamforge/releases',
    publishedAt: iso(6 * DAY),
    notes: parseNotes('### Features\n\n* explain why a stream buffered ([1908fb4](x))'),
  },
];
// The newest demo release only counts as an update while the app itself is older.
const DEMO_LATEST = demoReleases[0]!.version;
const newer = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) > 0;
const updates = () => ({
  enabled: true,
  current: APP_VERSION,
  latest: DEMO_LATEST,
  available: newer(DEMO_LATEST, APP_VERSION) ? DEMO_LATEST : undefined,
  releases: demoReleases,
  checkedAt: Date.now() - 2 * 3600_000,
  repoUrl: 'https://github.com/ashveebee/streamforge/releases',
});
app.get('/api/updates', json(updates));
app.post('/api/updates/check', json(updates));

// Device playability from simulated plays (see demo-playability.ts).
const playProfiles = demoProfiles();
const playLibrary = demoLibrary([...MOVIES, ...SERIES].map((t) => ({ title: t.title, kind: t.kind === 'series' ? 'series' : 'movie', year: t.year })), slug);
app.get('/api/playability', json(() => statusOf(playProfiles, true)));
app.get('/api/playability/device', (req, res) => {
  const p = playProfiles.find((x) => x.key === req.query.key);
  if (!p) return void res.status(400).json({ error: 'bad_request', message: 'StreamForge hasn’t seen this device play anything' });
  res.json(libraryReport(p, playLibrary, Date.now() - 40 * 60_000));
});
app.get('/api/playability/title/:id', (req, res) => res.json(titleReport(playProfiles, playLibrary.filter((f) => f.titleId === req.params.id))));
app.get('/api/playability/releases', json(() => {
  const names = [
    'Quiet.Orbit.2024.2160p.UHD.BluRay.TrueHD.Atmos.7.1.DV.HEVC.REMUX-DEMO',
    'Quiet.Orbit.2024.2160p.WEB-DL.DDP5.1.Atmos.HDR10.H.265-DEMO',
    'Quiet.Orbit.2024.1080p.WEB-DL.DDP5.1.H.264-DEMO',
    'Quiet.Orbit.2024.2160p.WEB-DL.DDP5.1.DV.H.265-DEMO',
    'Quiet.Orbit.2024.1080p.BluRay.DTS-HD.MA.5.1.x264-DEMO',
  ];
  const releases = scoreReleases(
    names.map((title, i) => ({ guid: `demo-${i}`, indexerId: 1, title, indexer: i % 2 ? 'Tracker A' : 'Usenet B', protocol: i % 2 ? 'torrent' : 'usenet', seeders: 40 - i * 7, size: [62e9, 18e9, 7e9, 16e9, 14e9][i], quality: { quality: { name: title.includes('2160p') ? 'WEBDL-2160p' : 'WEBDL-1080p' } }, rejected: i === 2, rejections: i === 2 ? ['Existing file is better'] : [] })),
    playProfiles,
  );
  return { devices: [], releases, total: releases.length };
}));
app.post('/api/playability/grab', json(() => ({ ok: true, instance: 'Radarr' })));
app.post('/api/playability/tdarr', json(() => ({ queued: 1, unmatched: [] })));

app.get('/api/audit', json(() => ({
  entries: [
    ['seerr', 'request #412 approved', 'Alex', 25 * MIN],
    ['jellyfin', 'stream 8c1f: message (“Server restart in 10 minutes”)', 'Alex', 2 * HOUR],
    ['queue', 'radarr-4k #233: blocklist-search', 'Sam', 5 * HOUR],
    ['auth', 'signed in with two-factor', 'Sam', 5 * HOUR + 4 * MIN],
    ['rules', '“Disk almost full” fired: Media is 95% full → notified, paused downloads', undefined, 9 * HOUR],
    ['settings', 'download client "Seedbox" (qBittorrent) added', 'Alex', 2 * DAY],
    ['auth', 'sign-in failed: wrong username or password', 'maya', 3 * DAY],
    ['library', 'deleted movie “Ember & Ash” in Radarr (files removed)', 'Alex', 4 * DAY],
  ].map(([category, message, userName, ago], i) => ({ id: 100 - i, at: iso(ago as number), category, message, userName, ip: userName ? '192.168.1.24' : undefined, ok: !String(message).includes('failed') })),
  more: false,
  categories: ['auth', 'jellyfin', 'library', 'queue', 'rules', 'seerr', 'settings'],
  users: ['Alex', 'maya', 'Sam'],
})));

app.get('/api/auth/sessions', json(() => ({
  sessions: [
    { id: 's1', current: true, method: 'password', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 Safari/605.1.15', createdAt: iso(3 * HOUR), lastSeenAt: iso(MIN), expiresAt: ahead(9 * HOUR) },
    { id: 's2', current: false, method: 'oidc', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1', createdAt: iso(2 * DAY), lastSeenAt: iso(5 * HOUR), expiresAt: ahead(4 * HOUR) },
  ],
})));
app.get('/api/auth/mfa', json(() => ({ enabled: true, enabledAt: iso(30 * DAY), recoveryLeft: 9, sso: false })));
app.get('/api/me/overview', json(() => ({
  resume: ['Quiet Orbit', 'Signal Fire', 'The Long Winter'].map((t, i) => ({ id: slug(t), title: t, subtitle: find(t).kind === 'series' ? `S02E0${i + 2} · Episode ${i + 2}` : String(find(t).year), progress: [0.62, 0.18, 0.4][i], remainingMs: [38, 41, 27][i]! * MIN, image: jfArt(t, 'Backdrop') })),
  nextUp: ['Atlas Station', 'Kitchen Brigade', 'Starfall Academy', 'Copper Valley'].map((t, i) => ({ id: `${slug(t)}-n`, title: t, subtitle: `S01E0${i + 3} · Episode ${i + 3}`, image: jfArt(t, 'Backdrop') })),
  history: ['Quiet Orbit', 'Signal Fire', 'Saltwind', 'Atlas Station', 'Paper Kingdoms'].map((t, i) => ({ title: t, subtitle: find(t).kind === 'series' ? `S02E0${i + 1}` : undefined, client: ['Living Room TV · Jellyfin Android TV', 'iPhone · Swiftfin'][i % 2], transcoded: i === 3, at: iso((i + 1) * 20 * HOUR), watchedMs: (35 + i * 9) * MIN })),
  month: { plays: 46, watchedMs: 38 * HOUR },
  requestsAvailable: true,
})));
app.get('/api/me/requests', json(() => ({ linked: true, requests: (OWN_REQUESTS ? ownOverview() : seerr()).recent.slice(0, 5) })));
app.get('/api/digest', json(() => ({
  from: iso(7 * DAY),
  to: iso(0),
  added: {
    movies: ['Iron Bloom', 'The Last Lighthouse', 'Velvet Static', 'Small Hours'].map((t) => ({ id: slug(t), title: t, year: find(t).year, image: `/api/jellyfin/image/items/${slug(t)}/Primary?w=200&tag=demo` })),
    shows: ['Atlas Station', 'Kitchen Brigade', 'Starfall Academy'].map((t, i) => ({ id: slug(t), title: t, episodes: 3 - i, image: `/api/jellyfin/image/items/${slug(t)}/Primary?w=200&tag=demo` })),
    other: [{ id: 'a1', title: 'Mira Vale – Northern Static', kind: 'Album' }],
    runtimeMs: 14 * HOUR,
  },
  watched: { plays: 131, watchedMs: 97 * HOUR, viewers: 5, top: [{ title: 'Atlas Station', plays: 19 }, { title: 'Signal Fire', plays: 14 }, { title: 'Quiet Orbit', plays: 8 }, { title: 'Kitchen Brigade', plays: 7 }, { title: 'Paper Kingdoms', plays: 5 }] },
  storage: { used: 41.2 * TB, total: 56 * TB, soonest: { label: 'Media', daysLeft: 63 } },
})));
app.get('/api/digest/settings', json(() => ({ enabled: true, day: 0, hour: 18, lastSent: iso(6 * DAY), canSend: true })));
const RULE_META = {
  conditions: {
    disk_usage: { label: 'A volume is more than N% full', param: { name: 'percent', min: 50, max: 99, default: 90, unit: '%' } },
    disk_days_left: { label: 'A volume will be full in under N days', param: { name: 'days', min: 1, max: 365, default: 14, unit: 'days' } },
    service_offline: { label: 'A service has been offline for N minutes', param: { name: 'minutes', min: 1, max: 1440, default: 15, unit: 'minutes' } },
    stalled_downloads: { label: 'At least N downloads are stalled', param: { name: 'count', min: 1, max: 100, default: 3, unit: 'downloads' } },
    pending_requests: { label: 'At least N requests are waiting for approval', param: { name: 'count', min: 1, max: 500, default: 5, unit: 'requests' } },
    active_streams: { label: 'At least N streams are playing', param: { name: 'count', min: 1, max: 100, default: 5, unit: 'streams' } },
    ended_unwatched: { label: 'Ended series nobody has watched in N days', param: { name: 'days', min: 30, max: 1460, default: 180, unit: 'days' } },
    transcoding_streams: { label: 'At least N streams are transcoding', param: { name: 'count', min: 1, max: 50, default: 2, unit: 'streams' } },
    service_issues: { label: 'A service has reported an error for N minutes', param: { name: 'minutes', min: 5, max: 1440, default: 30, unit: 'minutes' } },
    indexers_failing: { label: 'At least N indexers are failing', param: { name: 'count', min: 1, max: 100, default: 1, unit: 'indexers' } },
    cpu_high: { label: 'The host CPU has averaged over N% for 10 minutes', param: { name: 'percent', min: 50, max: 100, default: 90, unit: '%' } },
    request_waiting: { label: 'A request has been waiting more than N days', param: { name: 'days', min: 1, max: 90, default: 3, unit: 'days' } },
    in_window: { label: 'During the time window', param: null },
  },
  actions: {
    notify: { label: 'Send a notification', for: null },
    pause_downloads: { label: 'Pause all download clients', for: ['disk_usage', 'disk_days_left', 'active_streams', 'transcoding_streams', 'cpu_high', 'in_window'] },
    resume_downloads: { label: 'Resume all download clients', for: null },
    limit_downloads: { label: 'Limit download speed', for: null },
    restore_limits: { label: 'Restore download speed limits', for: null },
    run_cleanup: { label: 'Run the stalled-download cleanup', for: ['stalled_downloads'] },
    scan_library: { label: 'Scan the media server’s libraries', for: null },
    search_missing: { label: 'Search for everything missing in Sonarr and Radarr', for: null },
    unmonitor: { label: 'Stop monitoring those series in Sonarr', for: ['ended_unwatched'] },
  },
  clearActions: ['notify', 'resume_downloads', 'restore_limits'],
  timeZone: 'Europe/London',
};
app.get('/api/rules', json(() => ({
  ...RULE_META,
  rules: [
    { id: 'r1', name: 'Disk almost full', enabled: true, condition: 'disk_usage', value: 95, actions: ['notify', 'pause_downloads'], cooldownHours: 12, createdAt: iso(20 * DAY), state: { lastCheck: iso(2 * MIN), matched: false, summary: 'Every volume is under 95%', lastFired: iso(9 * DAY) } },
    { id: 'r2', name: 'Stalled downloads', enabled: true, condition: 'stalled_downloads', value: 3, actions: ['notify', 'run_cleanup'], cooldownHours: 6, createdAt: iso(20 * DAY), state: { lastCheck: iso(2 * MIN), matched: false, summary: '1 download is stalled' } },
    { id: 'r4', name: 'Throttle downloads at prime time', enabled: true, condition: 'in_window', value: 0, actions: ['limit_downloads'], limitMbps: 20, clearActions: ['restore_limits'], window: { from: '18:00', to: '23:00', days: 'every' }, cooldownHours: 0, createdAt: iso(5 * DAY), state: { lastCheck: iso(2 * MIN), matched: false, summary: 'Outside its time window (18:00–23:00)', lastFired: iso(DAY - 3 * HOUR), lastCleared: iso(DAY - 8 * HOUR) } },
    { id: 'r3', name: 'Ended and unwatched', enabled: false, condition: 'ended_unwatched', value: 180, actions: ['notify'], cooldownHours: 168, createdAt: iso(8 * DAY), state: { lastCheck: iso(3 * DAY), matched: true, summary: '2 ended series unwatched for 180+ days: Copper Valley, The Long Winter' } },
  ],
})));
app.get('/api/jellyfin/tasks', json(() =>
  [
    ['Scan media library', 'Library', 'Running', 0.37, ['Every 12 hours']],
    ['Refresh people', 'Library', 'Idle', undefined, ['Weekly on Sunday at 03:00']],
    ['Extract chapter images', 'Library', 'Idle', undefined, ['Daily at 02:00']],
    ['Clean up collections and playlists', 'Maintenance', 'Idle', undefined, ['On startup']],
    ['Download missing subtitles', 'Subtitles', 'Idle', undefined, ['Every 6 hours']],
  ].map(([name, category, state, progress, schedule], i) => ({ id: `${'0'.repeat(31)}${i}`, name, category, state, progress, schedule, last: { endedAt: iso((i + 1) * 3 * HOUR), status: i === 4 ? 'Failed' : 'Completed', error: i === 4 ? 'No subtitle providers configured' : undefined } })),
));
app.get('/api/jellyfin/guard', json(() => ({
  settings: { enabled: true, maxTranscodes: 3, fourK: 'message', maxMbps: 80, message: 'This 4K title is being converted for your device, which strains the server. If you can, please watch it on a TV or app that plays 4K directly.' },
  last: { at: iso(20_000), streams: 4, transcodes: 1, mbps: 46.2 },
  recent: [{ at: iso(2 * DAY), kind: '4k', message: '4K is being transcoded: Jonah · Quiet Orbit on Bedroom Fire TV (VideoCodecNotSupported)' }],
})));
app.get('/api/library/reclaim', json(() => ({
  days: 365,
  total: 4,
  reclaimable: 412 * GB,
  kept: 1,
  checkedAt: iso(4 * MIN),
  items: [
    { key: 'a', kind: 'series', instance: 'sonarr', arrId: 1, title: 'Copper Valley', year: 2022, size: 214 * GB, added: iso(700 * DAY), lastWatched: iso(420 * DAY), poster: poster('Copper Valley'), ended: true },
    { key: 'b', kind: 'movie', instance: 'radarr-4k', instanceName: '4K', arrId: 2, title: 'Ember & Ash', year: 2023, size: 88 * GB, added: iso(500 * DAY), poster: poster('Ember & Ash') },
    { key: 'c', kind: 'series', instance: 'sonarr', arrId: 3, title: 'The Long Winter', year: 2023, size: 77 * GB, added: iso(600 * DAY), lastWatched: iso(390 * DAY), poster: poster('The Long Winter'), ended: true },
    { key: 'd', kind: 'movie', instance: 'radarr', arrId: 4, title: 'Lanterns Over Kessa', year: 2024, size: 33 * GB, added: iso(480 * DAY), poster: poster('Lanterns Over Kessa') },
  ],
})));
const demoCounted = new Map([['u-alex', true], ['u-sam', true], ['u-maya', true], ['u-guest', false]]);
app.get('/api/library/watched-by-everyone', json(() => {
  const items = [
    { key: 'w1', kind: 'movie', instance: 'radarr-4k', instanceName: '4K', arrId: 11, title: 'Neon Harbor', year: 2024, size: 71 * GB, added: iso(410 * DAY), poster: poster('Neon Harbor') },
    { key: 'w2', kind: 'series', instance: 'sonarr', arrId: 12, title: 'Saltwind', year: 2021, size: 58 * GB, added: iso(900 * DAY), poster: poster('Saltwind'), ended: true },
    { key: 'w3', kind: 'movie', instance: 'radarr', arrId: 13, title: 'The Glass Meridian', year: 2025, size: 24 * GB, added: iso(200 * DAY), poster: poster('The Glass Meridian') },
    { key: 'w4', kind: 'movie', instance: 'radarr', arrId: 14, title: 'Iron Bloom', year: 2023, size: 19 * GB, added: iso(300 * DAY), poster: poster('Iron Bloom') },
    { key: 'w5', kind: 'movie', instance: 'radarr', arrId: 15, title: 'Atlas Station', year: 2022, size: 12 * GB, added: iso(520 * DAY), poster: poster('Atlas Station') },
  ];
  return {
    supported: true,
    users: [
      { id: 'u-alex', name: 'Alex', admin: true, watched: 412, counted: demoCounted.get('u-alex') },
      { id: 'u-sam', name: 'Sam', admin: false, watched: 233, counted: demoCounted.get('u-sam') },
      { id: 'u-maya', name: 'Maya', admin: false, watched: 187, counted: demoCounted.get('u-maya') },
      { id: 'u-guest', name: 'Guest', admin: false, watched: 0, counted: demoCounted.get('u-guest') },
    ],
    total: items.length,
    reclaimable: items.reduce((n, i) => n + i.size, 0),
    kept: 0,
    items,
    checkedAt: iso(2 * MIN),
  };
}));
app.put('/api/library/watched-by-everyone/users', (req, res) => {
  const b = req.body as { id: string; counted: boolean };
  demoCounted.set(b.id, b.counted);
  res.json({ ok: true });
});
/* Watch history for every user (demo). */
const HIST_SERVERS = {
  homelab: { id: 'jellyfin', name: 'Homelab', type: 'jellyfin' as const },
  cabin: { id: PLEX.id, name: PLEX.name, type: 'plex' as const },
  office: { id: EMBY.id, name: EMBY.name, type: 'emby' as const },
};
const HIST_USERS = [
  { name: 'Alex', id: 'u-alex', client: 'Jellyfin Web', device: 'Firefox', servers: [HIST_SERVERS.homelab, HIST_SERVERS.homelab, HIST_SERVERS.cabin] },
  { name: 'Sam', id: 'u-sam', client: 'Android TV', device: 'Shield TV', servers: [HIST_SERVERS.homelab] },
  { name: 'Maya', id: 'u-maya', client: 'Swiftfin', device: 'iPad', servers: [HIST_SERVERS.homelab, HIST_SERVERS.office] },
  { name: 'Jordan', id: 'u-jordan', client: 'Plex for LG', device: 'Living room TV', servers: [HIST_SERVERS.cabin] },
];
const HIST_TITLES: [string, string | undefined, number][] = [
  ['Copper Valley', 'S02E04 · The Ridge', 52], ['Neon Harbor', undefined, 118], ['The Long Winter', 'S01E07 · Thaw', 47], ['Saltwind', 'S03E01 · Undertow', 55],
  ['Iron Bloom', undefined, 104], ['Copper Valley', 'S02E03 · Old Roads', 49], ['Atlas Station', undefined, 131], ['Quiet Orbit', undefined, 96],
  ['The Long Winter', 'S01E06 · White Out', 51], ['Velvet Static', undefined, 109], ['Saltwind', 'S02E10 · Low Tide', 58], ['Small Hours', undefined, 92],
];
const histRows = (() => {
  const rows = [];
  let t = Date.now() - 50 * MIN;
  for (let i = 0; i < 46; i++) {
    const u = HIST_USERS[(i * 7 + (i >> 2)) % HIST_USERS.length]!;
    const [title, subtitle, mins] = HIST_TITLES[(i * 5) % HIST_TITLES.length]!;
    const srv = SINGLE ? HIST_SERVERS.homelab : u.servers[i % u.servers.length]!;
    const client = srv.type === 'plex' ? (u.name === 'Jordan' ? 'Plex for LG' : 'Plex Web') : SINGLE && u.name === 'Jordan' ? 'Jellyfin for LG' : srv.type === 'emby' ? 'Emby Theater' : u.client;
    rows.push({ id: `h${i}`, user: u.name, at: new Date(t).toISOString(), title, subtitle, type: subtitle ? 'episode' : 'movie', client, device: u.device, serverId: srv.id, serverType: srv.type, serverName: srv.name, poster: { itemId: slug(title), ...(srv.id === 'jellyfin' ? {} : { server: srv.id }) }, link: titleLink(title), method: i % 6 === 2 ? 'Transcode' : 'DirectPlay', watchedMs: Math.round(mins * (0.7 + ((i * 13) % 30) / 100)) * 60_000, source: 'recorded' });
    t -= (3 + ((i * 11) % 17)) * HOUR;
  }
  return rows;
})();
app.get('/api/history', (req, res) => {
  const days = Number(req.query.days ?? 30);
  const user = String(req.query.user ?? '').toLowerCase();
  const q = String(req.query.q ?? '').toLowerCase();
  const server = String(req.query.server ?? '');
  const since = days ? Date.now() - days * DAY : 0;
  const ranged = histRows.filter((r) => Date.parse(r.at) >= since);
  const servers = Object.values(HIST_SERVERS).map((x) => ({ ...x, plays: ranged.filter((r) => r.serverId === x.id).length })).filter((x) => x.plays).sort((a, b) => b.plays - a.plays);
  const inRange = ranged.filter((r) => !server || r.serverId === server);
  const rows = inRange.filter((r) => (!user || r.user.toLowerCase() === user) && (!q || `${r.title} ${r.subtitle ?? ''}`.toLowerCase().includes(q)));
  const top = new Map<string, { title: string; plays: number; type: string; link?: string }>();
  for (const r of rows) top.set(r.title, { title: r.title, type: r.type, link: r.link, plays: (top.get(r.title)?.plays ?? 0) + 1 });
  res.json({
    days,
    servers,
    users: HIST_USERS.map((u) => {
      const mine = inRange.filter((r) => r.user === u.name);
      return { name: u.name, id: u.id, plays: mine.length, watchedMs: mine.reduce((n, r) => n + r.watchedMs, 0), lastAt: mine[0]?.at };
    }),
    summary: {
      plays: rows.length,
      watchedMs: rows.reduce((n, r) => n + r.watchedMs, 0),
      titles: top.size,
      movies: rows.filter((r) => r.type === 'movie').length,
      episodes: rows.filter((r) => r.type === 'episode').length,
      transcodePct: rows.length ? Math.round((rows.filter((r) => r.method === 'Transcode').length / rows.length) * 100) : undefined,
      top: [...top.values()].sort((a, b) => b.plays - a.plays).slice(0, 4),
      device: user ? `${rows[0]?.client} · ${rows[0]?.device}` : undefined,
    },
    rows,
    total: rows.length,
    recordingSince: Date.now() - 140 * DAY,
    serverHistory: 'jellyfin',
  });
});
app.get('/api/settings/sso', json(() => ({
  enabled: true,
  issuer: 'https://auth.example.com/application/o/streamforge/',
  clientId: 'streamforge',
  clientSecretSet: true,
  clientSecretHint: '••••41af',
  label: 'Authentik',
  claim: 'preferred_username',
  hidePassword: false,
  redirectUri: 'https://streamforge.example.com/api/auth/oidc/callback',
  hasApiKey: true,
  mfaUsers: [{ userId: 'u-sam', userName: 'Sam', enabledAt: iso(30 * DAY) }],
})));

/* Title details (demo). */
const CAST = ['Mara Quill', 'Tobias Rennick', 'Ines Calloway', 'Dev Okonkwo', 'Hana Ito', 'Felix Marrow', 'Rosa Lindqvist', 'Omar Haddad', 'June Park', 'Callum Reyes'];
app.get('/api/media/jellyfin/:id', (req, res) => {
  const key = String(req.params.id).replace(/-s\d+e\d+$/, '').replace(/-n$/, '');
  const t = byTitle.get(key);
  if (!t) return res.status(404).json({ error: 'not_found', message: 'Not in the demo library' });
  res.json({ redirect: { type: t.kind === 'movie' ? 'movie' : 'tv', tmdbId: tmdbOf(t.title) } });
});
const EP_NAMES = ['Arrival', 'The Long Dark', 'Signal Fires', 'Old Debts', 'Crossing', 'Low Tide', 'Glass Houses', 'The Keeper', 'Undertow', 'Homecoming', 'Static', 'First Light'];
const demoEpisodes = (title: string, season: number, count: number, watchedUpTo: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: `${slug(title)}-s${season}e${i + 1}`,
    season,
    number: i + 1,
    name: EP_NAMES[(i + season) % EP_NAMES.length]!,
    overview: 'The crew picks up a faint signal from the far side of the station, and not everyone agrees on whether to answer it.',
    airDate: iso((40 - season * 10 - i) * 7 * DAY),
    runtimeMin: 44 + (i % 5),
    still: backdropUrl(title),
    resolution: '1080p',
    size: 1.6 * GB + i * 0.05 * GB,
    path: `/media/tv/${title}/Season ${season}/${title} - S${String(season).padStart(2, '0')}E${String(i + 1).padStart(2, '0')}.mkv`,
    missing: false,
    watch: { played: i < watchedUpTo, playCount: i < watchedUpTo ? 1 : 0, favorite: false, progress: i === watchedUpTo ? 42 : undefined, remainingMin: i === watchedUpTo ? 26 : undefined },
    url: 'https://jellyfin.example.com/web/#/details?id=demo',
  }));
app.get('/api/media/jellyfin/:id/seasons/:season/episodes', (req, res) => {
  const m = /^(.*)-season-(\d+)$/.exec(String(req.params.season));
  const t = m && byTitle.get(m[1]!);
  if (!t) return res.status(404).json({ error: 'not_found', message: 'Unknown season' });
  const n = Number(m[2]);
  res.json({ episodes: demoEpisodes(t.title, n, 8 + ((n * 3) % 5), n === 1 ? 99 : 3) });
});
app.get('/api/media/tv/:id/seasons/:season', (req, res) => {
  const t = ALL[Number(req.params.id) - 1000];
  if (!t || t.kind !== 'series') return res.status(404).json({ error: 'not_found', message: 'Unknown series' });
  const n = Number(req.params.season);
  const r = rng(`details-${t.title}`);
  const count = 2 + Math.floor(r() * 3);
  const sizes = Array.from({ length: count }, () => 8 + Math.floor(r() * 5));
  const total = sizes[n - 1];
  if (!total) return res.json({ season: n, episodes: [], counts: { total: 0, available: 0, missing: 0, unaired: 0 }, sources: { tmdb: true, sonarr: true, jellyfin: true } });
  const last = n === count;
  const have = last ? Math.floor(total * 0.6) : total;
  const unaired = last ? 2 : 0;
  const jf = demoEpisodes(t.title, n, total, n === 1 ? 99 : 3);
  const episodes = jf.map((e, i) => {
    const status = i < have ? 'available' : i >= total - unaired ? 'unaired' : 'missing';
    const airDate = status === 'unaired' ? new Date(Date.now() + (i - total + unaired + 1) * 7 * DAY).toISOString() : e.airDate;
    return {
      number: e.number,
      season: n,
      name: e.name,
      overview: e.overview,
      airDate,
      runtimeMin: e.runtimeMin,
      rating: 7 + ((i * 3) % 20) / 10,
      still: e.still,
      status,
      monitored: true,
      quality: status === 'available' ? 'WEBDL-1080p' : undefined,
      size: status === 'available' ? e.size : undefined,
      path: status === 'available' ? e.path : undefined,
      file:
        status === 'available'
          ? {
              id: e.id,
              container: 'mkv',
              size: e.size,
              bitrate: 6_400_000,
              video: { codec: 'H264', resolution: '1080p', width: 1920, height: 1080, fps: 23.98 },
              audio: [{ language: 'eng', codec: 'EAC3', channels: '5.1', isDefault: true }],
              subtitles: [
                { language: 'eng', codec: 'SUBRIP', forced: false, external: false, sdh: false, isDefault: false },
                { language: 'spa', codec: 'SUBRIP', forced: false, external: false, sdh: false, isDefault: false },
              ],
            }
          : undefined,
      jellyfin: status === 'available' ? { id: e.id, url: e.url, watch: e.watch } : undefined,
      sonarr: { instance: 'sonarr', episodeId: n * 100 + i },
    };
  });
  res.json({
    season: n,
    episodes,
    counts: { total, available: have, missing: total - have - unaired, unaired },
    sources: { tmdb: true, sonarr: true, jellyfin: true },
    sonarr: { instance: 'sonarr', seriesId: 7 },
  });
});
app.get('/api/media/:type/:id', (req, res) => {
  const t = ALL[Number(req.params.id) - 1000];
  if (!t) return res.status(404).json({ error: 'not_found', message: 'Unknown title' });
  const r = rng(`details-${t.title}`);
  const tv = t.kind === 'series';
  const inLib = !['The Last Lighthouse', 'Velvet Static'].includes(t.title);
  const seasons = tv
    ? (() => {
        const count = 2 + Math.floor(r() * 3);
        return Array.from({ length: count }, (_, i) => {
          const episodes = 8 + Math.floor(r() * 5);
          const files = i === count - 1 ? Math.floor(episodes * 0.6) : episodes;
          return {
            number: i + 1,
            name: `Season ${i + 1}`,
            episodes,
            files,
            airDate: iso((count - i) * 300 * DAY),
            status: files >= episodes ? 'available' : 'partial',
            jellyfin: inLib ? { id: `${slug(t.title)}-season-${i + 1}`, episodes: files, unplayed: i === 0 ? 0 : files - 3 } : undefined,
          };
        });
      })()
    : undefined;
  const pending = seerr().recent.filter((q) => q.title === t.title);
  const body = {
    type: tv ? 'tv' : 'movie',
    tmdbId: Number(req.params.id),
    title: t.title,
    year: t.year,
    tagline: tv ? 'Every map hides a door.' : 'Some journeys only go one way.',
    overview: t.overview,
    genres: t.genres,
    runtimeMin: tv ? 48 : 96 + Math.floor(r() * 40),
    rating: t.rating,
    certification: tv ? 'TV-14' : 'PG-13',
    status: tv ? 'Returning Series' : 'Released',
    network: t.network ?? 'Lumen Pictures',
    releaseDate: `${t.year}-03-14`,
    poster: poster(t.title),
    backdrop: backdropUrl(t.title),
    trailer: 'https://www.youtube.com/watch?v=demo',
    cast: CAST.slice(0, 8).map((name, i) => ({ id: 5000 + i, name, character: ['Captain Vale', 'Ada', 'The Keeper', 'Jonas', 'Mira', 'Elias', 'Doctor Wren', 'Sol'][i] })),
    seasons,
    availability: !inLib ? (pending.length ? 'requested' : 'none') : tv && seasons!.some((x) => x.status !== 'available') ? 'partial' : 'available',
    jellyfin: inLib ? { itemId: slug(t.title), url: 'https://jellyfin.example.com/web/#/details?id=demo' } : undefined,
    // The same title on the main server and, for movies, on the Plex server too.
    availableOn: inLib
      ? [
          { server: 'jellyfin', type: 'jellyfin', name: 'Homelab', main: true, itemId: slug(t.title), url: 'https://jellyfin.example.com/web/#/details?id=demo' },
          ...(t.kind === 'movie' ? [{ server: PLEX.id, type: 'plex', name: 'Cabin', main: false, itemId: '4512', url: 'https://plex.example.com/web/index.html' }] : []),
        ]
      : [],
    library: inLib
      ? {
          itemId: slug(t.title),
          kind: tv ? 'Series' : 'Movie',
          url: 'https://jellyfin.example.com/web/#/details?id=demo',
          added: iso(Math.floor(r() * 200) * DAY),
          premiered: `${t.year}-03-14T00:00:00Z`,
          seriesStatus: tv ? 'Continuing' : undefined,
          communityRating: t.rating,
          criticRating: 70 + Math.floor(r() * 28),
          path: tv ? `/media/tv/${t.title}` : `/media/movies/${t.title} (${t.year})/${t.title} (${t.year}).mkv`,
          directors: ['Lena Marsh'],
          writers: ['Pavel Grieg', 'Amara Osei'],
          producers: tv ? [] : ['Noor Hassan'],
          studios: [t.network ?? 'Lumen Pictures'],
          tags: ['space', 'found family', 'slow burn'],
          links: [
            { label: 'IMDb', url: 'https://www.imdb.com/' },
            { label: 'TMDB', url: 'https://www.themoviedb.org/' },
          ],
          watch: tv
            ? { played: false, playCount: 0, favorite: true, unplayed: seasons!.slice(1).reduce((n, x) => n + x.files - 3, 0) }
            : { played: false, playCount: 1, lastPlayed: iso(3 * DAY), favorite: false, progress: 38, remainingMin: 64 },
          files: tv
            ? []
            : [
                {
                  id: 'f1',
                  name: '2160p',
                  container: 'mkv',
                  size: 38 * GB,
                  bitrate: 52_000_000,
                  path: `/media/movies/${t.title} (${t.year})/${t.title} (${t.year}) - 2160p.mkv`,
                  video: { codec: 'HEVC', resolution: '4K', width: 3840, height: 1608, range: 'DOVI', bitDepth: 10, fps: 23.98 },
                  audio: [
                    { language: 'eng', codec: 'TRUEHD', channels: '7.1', isDefault: true },
                    { language: 'eng', codec: 'AC3', channels: '5.1', isDefault: false },
                    { language: 'fra', codec: 'AC3', channels: '5.1', isDefault: false },
                  ],
                  subtitles: [
                    { language: 'eng', codec: 'PGSSUB', forced: false, external: false, sdh: false, isDefault: false },
                    { language: 'eng', codec: 'SUBRIP', forced: false, external: true, sdh: true, isDefault: false },
                    { language: 'spa', codec: 'PGSSUB', forced: false, external: false, sdh: false, isDefault: false },
                    { language: 'fra', codec: 'PGSSUB', forced: true, external: false, sdh: false, isDefault: false },
                  ],
                },
                {
                  id: 'f2',
                  name: '1080p',
                  container: 'mp4',
                  size: 9 * GB,
                  bitrate: 12_000_000,
                  video: { codec: 'H264', resolution: '1080p', width: 1920, height: 804, fps: 23.98 },
                  audio: [{ language: 'eng', codec: 'AAC', channels: '5.1', isDefault: true }],
                  subtitles: [],
                },
              ],
          episodeCount: tv ? seasons!.reduce((n, x) => n + x.files, 0) : undefined,
          seasonCount: tv ? seasons!.length : undefined,
          nextUp: tv ? demoEpisodes(t.title, 2, 10, 3)[3] : undefined,
        }
      : undefined,
    arr: inLib
      ? [
          {
            kind: tv ? 'sonarr' : 'radarr',
            instance: tv ? 'sonarr' : 'radarr',
            instanceName: tv ? 'Sonarr' : 'Radarr',
            primary: true,
            id: 7,
            monitored: true,
            downloaded: true,
            files: tv ? seasons!.reduce((n, x) => n + x.files, 0) : undefined,
            total: tv ? seasons!.reduce((n, x) => n + x.episodes, 0) : undefined,
            sizeOnDisk: (tv ? 60 : 12) * GB * (0.6 + r()),
            quality: tv ? undefined : 'Bluray-1080p',
            path: tv ? `/media/tv/${t.title}` : `/media/movies/${t.title} (${t.year})`,
          },
        ]
      : [],
    requests: pending.map((q) => ({ id: q.id, status: q.status, requestedBy: q.requestedBy, createdAt: q.createdAt, is4k: q.is4k, seasons: q.seasons })),
    can: { request: !inLib || (tv && seasons!.some((x) => x.status !== 'available')), add: !inLib, search: inLib, approve: true },
    sources: { seerr: true, jellyfin: inLib },
    requestSource: OWN_REQUESTS ? 'streamforge' : 'seerr',
    onWatchlist: demoWatchlist.some((w) => w.tmdbId === Number(req.params.id)),
    blocked: ownSettings.blocklist.some((b) => b.tmdbId === Number(req.params.id)),
    collection: !tv && t.title.length % 3 === 0 ? { id: 7001, name: 'The Lighthouse Collection' } : undefined,
    tvdbId: tv ? 70_000 + tmdbOf(t.title) : undefined,
    // More like this: other demo titles, some in the library and one requested.
    similar: OSCAR_TITLES.filter((x) => x !== t.title)
      .slice(0, 10)
      .map((x, i) => {
        const f = find(x);
        return { type: f.kind === 'movie' ? 'movie' : 'tv', tmdbId: tmdbOf(f.title), title: f.title, year: f.year, poster: poster(x), status: i % 4 === 1 ? 'requested' : i % 3 === 0 ? 'none' : 'available' };
      }),
  };
  // Three servers: the movie is on Homelab (two copies) and Cabin, not on Office.
  if (SINGLE) body.availableOn = body.availableOn.slice(0, 1);
  if (inLib && !tv) {
    const [jfOn, plexOn] = body.availableOn as Record<string, unknown>[];
    Object.assign(jfOn!, { files: body.library?.files, added: body.library?.added, plays: 5 });
    if (plexOn) Object.assign(plexOn, {
      added: iso(55 * DAY),
      plays: 2,
      files: [{ id: 'p1', container: 'mkv', size: 9.8 * GB, bitrate: 14_000_000, video: { codec: 'HEVC', resolution: '1080p', width: 1920, height: 804, range: 'HDR10', bitDepth: 10, fps: 23.98 }, audio: [{ language: 'eng', codec: 'EAC3', channels: '5.1', isDefault: true }], subtitles: [{ language: 'eng', codec: 'SRT', forced: false, external: true, sdh: false, isDefault: false }] }],
    });
  }
  res.json({
    ...body,
    servers: [
      { id: 'jellyfin', name: 'Homelab', type: 'jellyfin', main: true },
      ...(SINGLE ? [] : [{ id: PLEX.id, name: PLEX.name, type: 'plex', main: false }, { id: EMBY.id, name: EMBY.name, type: 'emby', main: false }]),
    ],
    watchers: inLib
      ? [
          { user: 'Alex', at: iso(3 * DAY), plays: 2, serverId: 'jellyfin', serverName: 'Homelab', serverType: 'jellyfin', client: 'Jellyfin Android TV', device: 'Living Room TV', watchedMs: 43 * MIN, source: 'recorded' },
          SINGLE
            ? { user: 'Jordan', at: iso(14 * DAY), plays: 1, serverId: 'jellyfin', serverName: 'Homelab', serverType: 'jellyfin', client: 'Jellyfin for LG', device: 'Living room TV', watchedMs: 110 * MIN, source: 'recorded' }
            : { user: 'Jordan', at: iso(14 * DAY), plays: 1, serverId: PLEX.id, serverName: PLEX.name, serverType: 'plex', client: 'Plex for LG', device: 'Living room TV', watchedMs: 110 * MIN, source: 'recorded' },
          { user: 'Sam', at: iso(61 * DAY), plays: 1, serverId: 'jellyfin', serverName: 'Homelab', serverType: 'jellyfin', source: 'server' },
        ]
      : undefined,
  });
});
app.post('/api/media/search', (_req, res) => res.json({ ok: true, instance: 'Radarr' }));
app.post('/api/search/request', (_req, res) => res.json({ ok: true, asSelf: true, status: OWN_REQUESTS ? 2 : 1 }));
app.post('/api/search/add', (_req, res) => res.json({ ok: true, title: 'Demo', instance: 'Radarr' }));
app.get('/api/search', (req, res) => {
  const q = String(req.query.q ?? '').toLowerCase();
  const hits = ALL.filter((t) => t.title.toLowerCase().includes(q));
  res.json({
    library: hits.slice(0, 4).map((t) => ({ key: `jf:${slug(t.title)}`, source: 'jellyfin', title: t.title, subtitle: t.kind === 'movie' ? 'Movie' : 'Series', year: t.year, image: poster(t.title), status: 'available', path: `/media/jellyfin/${slug(t.title)}` })),
    managed: hits.slice(0, 3).map((t) => ({ key: `arr:${slug(t.title)}`, source: t.kind === 'movie' ? 'radarr' : 'sonarr', title: t.title, subtitle: t.kind === 'movie' ? 'Downloaded' : '10/10 episodes', year: t.year, image: poster(t.title), path: `/media/${t.kind === 'movie' ? 'movie' : 'tv'}/${tmdbOf(t.title)}`, status: t.kind === 'movie' ? 'downloaded' : undefined })),
    discover: q.length > 1 ? [
      { key: 'd1', source: 'seerr', title: `${q[0]!.toUpperCase()}${q.slice(1)} Rising`, subtitle: 'Movie', year: 2026, mediaType: 'movie', tmdbId: 9001, status: 'none', overview: 'A fictional film that isn’t in your library yet.' },
      { key: 'd2', source: 'seerr', title: `The ${q[0]!.toUpperCase()}${q.slice(1)} Files`, subtitle: 'Series', year: 2025, mediaType: 'tv', tmdbId: 9002, status: 'requested' },
    ] : [],
    canRequest: true,
    canAdd: true,
  });
});

app.post('/api/:kind/queue/:id/action', (_req, res) => res.json({ ok: true }));
app.get('/api/:kind/missing', (req, res) => {
  const sonarr = req.params.kind === 'sonarr';
  const titles = sonarr ? ['Low Tide', 'Atlas Station', 'Signal Fire', 'Kitchen Brigade'] : ['Small Hours', 'The Last Lighthouse', 'Velvet Static'];
  const items = titles.map((t, i) => ({
    id: i + 1,
    title: t,
    subtitle: sonarr ? `S0${i + 1}E0${i + 2} · Episode ${i + 2}` : String(2023 + i),
    date: iso((i + 1) * 3 * DAY),
    poster: poster(t),
  }));
  res.json({ total: sonarr ? 41 : 17, page: 1, pageSize: 25, items });
});
app.post('/api/:kind/search', (_req, res) => res.json({ ok: true }));
app.post('/api/seerr/requests/:id/:decision', (_req, res) => res.json({ ok: true }));
app.post('/api/jellyfin/sessions/:id/control', (_req, res) => res.json({ ok: true }));
const STAT_SERVERS = [
  { id: 'jellyfin', name: 'Homelab', type: 'jellyfin' as const, share: 0.6, clients: ['Jellyfin Android TV', 'Jellyfin Web', 'Swiftfin', 'Findroid'], users: ['Alex', 'Maya', 'Leo', 'Sam'] },
  { id: PLEX.id, name: PLEX.name, type: 'plex' as const, share: 0.28, clients: ['Plex for LG', 'Plex Web', 'Plex for iOS'], users: ['Priya', 'Alex', 'Jordan'] },
  { id: EMBY.id, name: EMBY.name, type: 'emby' as const, share: 0.12, clients: ['Emby Theater', 'Emby for Android'], users: ['Maya', 'Sam'] },
];
app.get('/api/jellyfin/stats', (req, res) => {
  const days = Number(req.query.days) || 30;
  const statServers = SINGLE ? [{ ...STAT_SERVERS[0]!, share: 1, clients: ['Jellyfin Android TV', 'Jellyfin Web', 'Swiftfin', 'Findroid'] }] : STAT_SERVERS;
  const pickedServer = SINGLE ? undefined : STAT_SERVERS.find((x) => x.id === req.query.server);
  const share = pickedServer?.share ?? 1;
  const r = rng(`stats${days}${pickedServer?.id ?? ''}`);
  const daily = Array.from({ length: days }, (_, i) => {
    const d = new Date(Date.now() - (days - 1 - i) * DAY);
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    const direct = Math.round((r() * 6 + (weekend ? 5 : 2)) * share);
    const transcode = Math.round(r() * 3 * share);
    return { date: d.toISOString().slice(0, 10), plays: direct + transcode, direct, transcode, hours: Math.round((direct + transcode) * 0.8 * 10) / 10 };
  });
  const heatmap = Array.from({ length: 7 }, (_, w) =>
    Array.from({ length: 24 }, (_, h) => Math.round((h >= 18 && h <= 23 ? 6 : h >= 12 ? 2 : h < 2 ? 2 : 0) * (w >= 4 ? 1.6 : 1) * r() * share)),
  );
  const plays = daily.reduce((a, d) => a + d.plays, 0);
  const tc = daily.reduce((a, d) => a + d.transcode, 0);
  const users = (pickedServer?.users ?? ['Alex', 'Maya', 'Leo', 'Priya', 'Sam']).map((name, i) => ({ name, plays: Math.round(plays / (i + 2)), hours: Math.round((plays / (i + 2)) * 8) / 10 }));
  const titles = ['Signal Fire', 'Low Tide', 'Atlas Station', 'Iron Bloom', 'Kitchen Brigade', 'Starfall Academy'].map((name, i) => ({ name, link: titleLink(name), plays: Math.round(plays / (i + 3)), hours: Math.round((plays / (i + 3)) * 7) / 10 }));
  const clients = (pickedServer?.clients ?? (SINGLE ? statServers[0]!.clients : ['Jellyfin Android TV', 'Jellyfin Web', 'Plex for LG', 'Swiftfin', 'Emby Theater'])).map((name, i) => ({ name, plays: Math.round(plays / (i + 2)), hours: Math.round((plays / (i + 2)) * 9) / 10 }));
  // Server plays add up to the all-servers total for the same range.
  // The all-servers total, worked out the same way without a server picked.
  const ra = rng(`stats${days}`);
  const allPlays = Array.from({ length: days }, (_, i) => {
    const d = new Date(Date.now() - (days - 1 - i) * DAY);
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    return Math.round(ra() * 6 + (weekend ? 5 : 2)) + Math.round(ra() * 3);
  }).reduce((a, b) => a + b, 0);
  const servers = statServers.map((x, i) => {
    // Shares rounded so the servers add up to the total exactly.
    const before = statServers.slice(0, i).reduce((n, y) => n + Math.round(allPlays * y.share), 0);
    return { id: x.id, name: x.name, type: x.type, plays: i === statServers.length - 1 ? allPlays - before : Math.round(allPlays * x.share) };
  });
  // The picked server's total matches its count in the filter.
  const shown = pickedServer ? servers.find((x) => x.id === pickedServer.id)!.plays : plays;
  res.json({ days, servers, server: pickedServer?.id, source: 'recorder', recording: true, recordingSince: iso(400 * DAY), totals: { plays: shown, hours: Math.round(shown * 0.8), users: users.length, transcodeShare: plays ? tc / plays : undefined }, daily, heatmap, topUsers: users, topTitles: titles, topClients: clients });
});
const cleanup: CleanupStatus = {
  settings: { enabled: true, stalledHours: 6, failed: true, action: 'blocklist-search' },
  actions: ['blocklist-search', 'blocklist', 'remove'],
  stallHours: [1, 2, 3, 6, 12, 24, 48],
  available: true,
  lastRun: iso(3 * MIN),
  nextRun: ahead(2 * MIN),
  watching: 6,
  pending: 0,
  log: [
    { id: 'c1', at: iso(5 * HOUR), instance: 'radarr', instanceName: 'Radarr', kind: 'radarr', title: 'Small Hours · 2025', release: 'Small.Hours.2025.1080p.WEB-DEMO', reason: 'No progress for 6 hours', action: 'blocklist-search', outcome: 'done' },
    { id: 'c2', at: iso(30 * HOUR), instance: 'sonarr', instanceName: 'Sonarr', kind: 'sonarr', title: 'Low Tide · S3E2 · Slack Water', release: 'Low.Tide.S03E02.720p-DEMO', reason: 'Download failed: missing articles', action: 'blocklist-search', outcome: 'done' },
  ],
};
app.get('/api/downloads/cleanup', json(() => cleanup));
app.get('/api/library/health', json(() => ({
  checkedAt: iso(2 * MIN),
  hasSonarr: true,
  hasRadarr: true,
  hasJellyfin: true,
  incomplete: { total: 3, items: [
    { title: 'Low Tide', year: 2021, detail: '4 of 30 episodes missing', instance: 'sonarr', poster: poster('Low Tide') },
    { title: 'The Cartographers', year: 2025, detail: '2 of 3 episodes missing', instance: 'sonarr', poster: poster('The Cartographers') },
    { title: 'Kitchen Brigade', year: 2023, detail: '1 of 14 episodes missing · ended', instance: 'sonarr', poster: poster('Kitchen Brigade') },
  ] },
  upgrades: [
    { instance: 'sonarr', kind: 'sonarr', name: 'Sonarr', count: 37 },
    { instance: 'radarr', kind: 'radarr', name: 'Radarr', count: 12 },
    { instance: 'radarr-4k', instanceName: '4K', kind: 'radarr', name: '4K', count: 0 },
  ],
  notInJellyfin: { total: 1, items: [{ title: 'Small Hours', year: 2025, detail: 'Downloaded in Radarr', instance: 'radarr', poster: poster('Small Hours') }] },
  unmanaged: { total: 2, items: [{ title: 'Family Holiday 2019', detail: 'No metadata ids — identify it in Jellyfin' }, { title: 'Old Favourite', year: 1998, detail: 'Series not in Sonarr' }] },
})));
app.post('/api/:kind/search-upgrades', (_req, res) => res.json({ ok: true }));
app.get('/api/storage/forecast', json(() => {
  const vol = (key: string, label: string, totalTb: number, usedTb: number, growGb: number) => {
    const total = totalTb * TB;
    const used = usedTb * TB;
    const g = growGb * GB;
    const free = total - used;
    const daysLeft = g > 0 ? Math.round(free / g) : undefined;
    return {
      key, label, used, total, usage: used / total, since: iso(30 * DAY), growthPerDay: g, daysLeft,
      fullOn: daysLeft ? ahead(daysLeft * DAY) : undefined,
      history: Array.from({ length: 30 }, (_, i) => ({ t: Date.now() - (29 - i) * DAY, used: used - (29 - i) * g + (i % 4) * GB * 5 })),
    };
  };
  return { alertPercent: 90, volumes: [vol('inf:pool', 'Media pool', 48, 33.6, 61), vol('host:/mnt/downloads', '/mnt/downloads', 4, 1.1, 0), vol('host:/', '/', 1, 0.31, 2)] };
}));
app.get('/api/storage/volumes', json(() => {
  const vol = (id: string, name: string, mount: string, totalTb: number, usedTb: number, source: 'library' | 'arr' | 'host', libraries?: string[]) => ({
    id, name, mount, total: totalTb * TB, used: usedTb * TB, free: (totalTb - usedTb) * TB, usage: usedTb / totalTb, source, libraries,
  });
  return {
    volumes: [
      vol('lib:1', 'Movies · TV Shows', '/mnt/media/movies', 48, 33.6, 'library', ['Movies', 'TV Shows']),
      vol('lib:2', 'Music', '/mnt/music', 8, 2.4, 'library', ['Music']),
      vol('arr:sonarr:/downloads', '/downloads', 'Sonarr · /downloads', 4, 1.1, 'arr'),
    ],
    unmounted: [],
  };
}));
app.put('/api/storage/alert', (_req, res) => res.json({ ok: true }));
const notifications: NotificationsStatus = {
  channels: [
    { id: 'n1', type: 'discord', name: 'Discord #homelab', enabled: true, events: ['service_down', 'service_up', 'disk_low', 'import_failed', 'request_pending'], config: {}, secrets: { webhookUrl: 'webhook …8812' } },
    { id: 'n2', type: 'ntfy', name: 'Phone (ntfy)', enabled: true, events: ['service_down', 'disk_low'], config: { server: 'https://ntfy.sh', topic: 'homelab-demo' }, secrets: {} },
  ],
  events: ['service_down', 'service_up', 'disk_low', 'import_done', 'import_failed', 'download_removed', 'request_pending', 'leaving_soon'],
  defaultEvents: ['service_down', 'service_up', 'disk_low', 'import_failed', 'download_removed', 'request_pending'],
  deliveries: [
    { at: iso(5 * HOUR), channel: 'Discord #homelab', event: 'download_removed', title: 'Removed stalled download: Small Hours · 2025', ok: true },
    { at: iso(26 * HOUR), channel: 'Phone (ntfy)', event: 'service_down', title: 'Prowlarr is offline', ok: true },
  ],
  push: { publicKey: 'BDemoKeyNotUsable', devices: 1 },
  publicUrl: 'https://streamforge.example.com',
};
app.get('/api/settings/notifications', json(() => notifications));
app.all('/api/settings/notifications/*rest', (_req, res) => res.json({ ok: true, subscribed: false }));
app.put('/api/downloads/cleanup', (req, res) => {
  Object.assign(cleanup.settings, req.body);
  res.json(cleanup);
});
app.post('/api/downloads/cleanup/run', (_req, res) => res.json({ results: [], status: cleanup }));
app.get('/api/settings/services', json(() => ({ services: settings() })));
app.post('/api/settings/services/:id/test', (req, res) => {
  const id = req.params.id as ServiceId;
  res.json({ ok: true, version: VERSIONS[id], latencyMs: BASE_MS[id] ?? 50, issues: [] });
});
app.put('/api/settings/services/:id', (req, res) => {
  const id = req.params.id as ServiceId;
  demoSaved[id] = { ...(demoSaved[id] ?? {}), ...(req.body ?? {}) };
  const s = settings().find((x) => x.id === id);
  res.json({ service: s, signedOut: false });
});
app.put('/api/settings/services/:id/enabled', (req, res) => {
  const id = req.params.id as ServiceId;
  if (req.body?.enabled) disabledServices.delete(id);
  else if (id !== 'jellyfin') disabledServices.add(id);
  res.json({ service: settings().find((x) => x.id === id), signedOut: false });
});
app.delete('/api/settings/services/:id', (req, res) => {
  const s = settings().find((x) => x.id === req.params.id);
  res.json({ service: s, signedOut: false });
});

function sendSvg(res: express.Response, svg: string) {
  res.set({ 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' }).send(svg);
}
function artFor(key: string, type: string) {
  const t = byTitle.get(key);
  const label = t?.title ?? key.replace(/-/g, ' ');
  if (type === 'Primary') return art(key, 'poster', label, t ? String(t.year) : undefined);
  return art(key, type === 'Thumb' ? 'wide' : 'backdrop');
}
app.get('/api/jellyfin/image/items/:id/:type', (req, res) => {
  const key = String(req.params.id).replace(/-s\d+e\d+$/, '');
  sendSvg(res, artFor(key, String(req.params.type)));
});
app.get('/api/demo/art/:shape/:file', (req, res) => {
  const key = String(req.params.file).replace(/\.svg$/, '');
  sendSvg(res, artFor(key, req.params.shape === 'poster' ? 'Primary' : 'Backdrop'));
});
app.get('/api/jellyfin/image/users/:id', (_req, res) => res.status(404).end());
mountConfigure(app);
mountFeatures(app, { movies: MOVIES, series: SERIES, users: USERS, rng, slug, poster, tmdbOf, titleLink });
app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found' }));

app.listen(PORT, () => {
  console.log(`\n  ▲ StreamForge demo API on http://localhost:${PORT} (fictional data)\n`);
});
