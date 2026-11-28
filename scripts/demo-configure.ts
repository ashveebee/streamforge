/**
 * Demo data for Configure apps: in-memory Sonarr, Radarr (two instances),
 * Prowlarr, Bazarr, a qBittorrent client and Jellyfin, driven by the real
 * engine and adapters so previews, apply and undo behave exactly as they do
 * against real apps. All names are made up.
 */
import type express from 'express';
import { arrTarget, copyProfileChanges, prowlarrTarget } from '../server/services/configure/arr.js';
import { bazarrTarget } from '../server/services/configure/bazarr.js';
import { clientTarget } from '../server/services/configure/clients.js';
import { ConfigError, plan, type Item, type Target } from '../server/services/configure/core.js';
import { jellyfinTarget } from '../server/services/configure/media.js';
import { configService, memoryStore } from '../server/services/configure/service.js';
import type { ClientCategory, SeedingSettings, SpeedSettings } from '../server/services/clients/types.js';

type Rows = Record<string, Item[]>;
type Singles = Record<string, Item>;

/** A tiny REST server in memory: GET list, POST, PUT /id, DELETE /id. */
function memoryApi(rows: Rows, singles: Singles = {}, extra: Record<string, (q?: Record<string, unknown>, body?: unknown) => unknown> = {}) {
  let next = 1000;
  const split = (p: string) => {
    const m = p.match(/^(.*)\/(\d+)$/);
    return m ? ([m[1]!, Number(m[2])] as const) : ([p, undefined] as const);
  };
  const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  return {
    async get<T>(p: string, q?: Record<string, unknown>): Promise<T> {
      if (extra[`GET ${p}`]) return copy(extra[`GET ${p}`]!(q)) as T;
      if (singles[p]) return copy(singles[p]) as T;
      const [c, id] = split(p);
      if (id !== undefined && rows[c]) return copy(rows[c]!.find((x) => x.id === id)) as T;
      return copy(rows[p] ?? []) as T;
    },
    async post<T>(p: string, body: unknown): Promise<T> {
      if (extra[`POST ${p}`]) return copy(extra[`POST ${p}`]!(undefined, body)) as T;
      const item = { ...(body as Item), id: next++ };
      (rows[p] ??= []).push(item);
      return copy(item) as T;
    },
    async put<T>(p: string, body: unknown): Promise<T> {
      const [c, id] = split(p);
      if (singles[c]) {
        singles[c] = copy(body as Item);
        return copy(body) as T;
      }
      if (!rows[c]?.some((x) => x.id === id)) throw new ConfigError('Not found', 404);
      rows[c] = rows[c]!.map((x) => (x.id === id ? copy(body as Item) : x));
      return copy(body) as T;
    },
    async del<T>(p: string): Promise<T> {
      const [c, id] = split(p);
      rows[c] = (rows[c] ?? []).filter((x) => x.id !== id);
      return undefined as T;
    },
  };
}

/* ------------------------------- Sonarr/Radarr ------------------------------ */

const spec = (name: string, value: string, o: { negate?: boolean; required?: boolean; impl?: string } = {}) => ({
  name,
  implementation: o.impl ?? 'ReleaseTitleSpecification',
  negate: !!o.negate,
  required: !!o.required,
  fields: [{ name: 'value', value }],
});

const FORMATS: Item[] = [
  { id: 1, name: 'DV HDR10', includeCustomFormatWhenRenaming: false, specifications: [spec('Dolby Vision', '\\b(dv|dovi|dolby[ .]?vision)\\b', { required: true }), spec('HDR10', '\\bhdr(10)?\\b', { required: true })] },
  { id: 2, name: 'HDR10+', includeCustomFormatWhenRenaming: false, specifications: [spec('HDR10+', '\\bhdr10(\\+|p(lus)?)\\b')] },
  { id: 3, name: 'DV (no fallback)', includeCustomFormatWhenRenaming: false, specifications: [spec('Dolby Vision', '\\b(dv|dovi)\\b', { required: true }), spec('Not HDR10', '\\bhdr(10)?\\b', { negate: true, required: true })] },
  { id: 4, name: 'x265 (HD)', includeCustomFormatWhenRenaming: false, specifications: [spec('x265', '[xh][ ._-]?265|\\bHEVC\\b', { required: true }), { name: 'Not 2160p', implementation: 'ResolutionSpecification', negate: true, required: true, fields: [{ name: 'value', value: 2160 }] }] },
  { id: 5, name: 'Atmos', includeCustomFormatWhenRenaming: false, specifications: [spec('Atmos', '\\batmos\\b')] },
  { id: 6, name: 'TrueHD', includeCustomFormatWhenRenaming: false, specifications: [spec('TrueHD', '\\btrue[ .-]?hd\\b')] },
  { id: 7, name: 'Repack/Proper', includeCustomFormatWhenRenaming: true, specifications: [spec('Repack', '\\b(repack|proper)\\b')] },
  { id: 8, name: 'Low quality groups', includeCustomFormatWhenRenaming: false, specifications: [spec('Lumen', '^(LUMEN)$', { impl: 'ReleaseGroupSpecification' }), spec('Fogline', '^(FOGLINE)$', { impl: 'ReleaseGroupSpecification' })] },
  { id: 9, name: 'Streaming: Northwind+', includeCustomFormatWhenRenaming: true, specifications: [spec('NWP', '\\b(nwp|northwind)\\b')] },
  { id: 10, name: 'AV1', includeCustomFormatWhenRenaming: false, specifications: [spec('AV1', '\\bAV1\\b')] },
];

const SONARR_Q = ['Unknown', 'SDTV', 'DVD', 'WEBRip-480p', 'WEBDL-480p', 'Bluray-480p', 'HDTV-720p', 'WEBRip-720p', 'WEBDL-720p', 'Bluray-720p', 'HDTV-1080p', 'WEBRip-1080p', 'WEBDL-1080p', 'Bluray-1080p', 'Bluray-1080p Remux', 'HDTV-2160p', 'WEBRip-2160p', 'WEBDL-2160p', 'Bluray-2160p', 'Bluray-2160p Remux'];
const qualities = SONARR_Q.map((name, i) => ({ id: i + 1, name }));
const qByName = new Map(qualities.map((q) => [q.name, q]));

function profileItems(allowed: string[]) {
  const groups: [string, string[]][] = [
    ['WEB 720p', ['WEBRip-720p', 'WEBDL-720p']],
    ['WEB 1080p', ['WEBRip-1080p', 'WEBDL-1080p']],
    ['WEB 2160p', ['WEBRip-2160p', 'WEBDL-2160p']],
  ];
  const inGroup = new Set(groups.flatMap(([, q]) => q));
  const out: Item[] = [];
  let gid = 1000;
  for (const q of qualities) {
    if (inGroup.has(q.name)) {
      const g = groups.find(([, list]) => list[0] === q.name);
      if (g) out.push({ id: gid++, name: g[0], allowed: allowed.includes(g[0]), items: g[1].map((n) => ({ quality: qByName.get(n), items: [], allowed: true })) });
      continue;
    }
    out.push({ quality: q, items: [], allowed: allowed.includes(q.name) });
  }
  return out;
}

const scores = (map: Record<number, number>) => FORMATS.map((f) => ({ format: f.id, name: f.name, score: map[f.id as number] ?? 0 }));

function arrData(kind: 'sonarr' | 'radarr', variant: 'main' | '4k' = 'main') {
  const hd = { id: 1, name: 'HD-1080p', upgradeAllowed: true, cutoff: 14, items: profileItems(['HDTV-720p', 'WEB 720p', 'Bluray-720p', 'HDTV-1080p', 'WEB 1080p', 'Bluray-1080p']), minFormatScore: 0, cutoffFormatScore: 1500, minUpgradeFormatScore: 1, formatItems: scores({ 4: 400, 5: 50, 7: 5, 8: -10000, 9: 75, 10: -200 }) };
  const uhd = { id: 2, name: 'Ultra-HD', upgradeAllowed: true, cutoff: 19, items: profileItems(['WEB 2160p', 'Bluray-2160p', 'Bluray-2160p Remux']), minFormatScore: 0, cutoffFormatScore: 3000, minUpgradeFormatScore: 1, formatItems: scores({ 1: 1500, 2: 600, 3: -10000, 5: 250, 6: 200, 7: 5, 8: -10000 }) };
  const any = { id: 3, name: 'Any', upgradeAllowed: false, cutoff: 1, items: profileItems(SONARR_Q.concat(['WEB 720p', 'WEB 1080p', 'WEB 2160p'])), minFormatScore: 0, cutoffFormatScore: 0, minUpgradeFormatScore: 1, formatItems: scores({ 8: -10000 }) };
  const radarrLang = kind === 'radarr' ? { language: { id: 1, name: 'English' } } : {};
  const profiles = (variant === '4k' ? [uhd] : [hd, uhd, any]).map((p) => ({ ...p, ...radarrLang }));
  const formats = variant === '4k' ? FORMATS.filter((f) => [1, 2, 3, 5, 6].includes(f.id as number)) : FORMATS;
  const sizes = qualities.map((q) => {
    const res = /2160/.test(q.name) ? 4 : /1080/.test(q.name) ? 2 : /720/.test(q.name) ? 1 : 0.5;
    return { id: q.id, quality: q, title: q.name, weight: q.id, minSize: res, maxSize: /Remux/.test(q.name) ? null : res * 100, preferredSize: res * 60 };
  });
  const rows: Rows = {
    '/api/v3/customformat': JSON.parse(JSON.stringify(formats)),
    '/api/v3/qualityprofile': JSON.parse(JSON.stringify(profiles)),
    '/api/v3/qualitydefinition': sizes,
    '/api/v3/delayprofile': [
      { id: 1, enableUsenet: true, enableTorrent: true, preferredProtocol: 'usenet', usenetDelay: 0, torrentDelay: 30, bypassIfHighestQuality: true, bypassIfAboveCustomFormatScore: false, minimumCustomFormatScore: 0, order: 2147483647, tags: [] },
      { id: 2, enableUsenet: false, enableTorrent: true, preferredProtocol: 'torrent', usenetDelay: 0, torrentDelay: 120, bypassIfHighestQuality: true, bypassIfAboveCustomFormatScore: true, minimumCustomFormatScore: 1500, order: 1, tags: [2] },
    ],
    '/api/v3/releaseprofile': kind === 'sonarr' ? [{ id: 1, name: 'No sample releases', enabled: true, required: [], ignored: ['sample', '/\\bTRAILER\\b/i'], indexerId: 0, tags: [] }] : [],
    '/api/v3/series': [{ qualityProfileId: 1 }, { qualityProfileId: 1 }, { qualityProfileId: 2 }],
    '/api/v3/movie': [{ qualityProfileId: 1 }, { qualityProfileId: 2 }],
  };
  const singles: Singles = {
    '/api/v3/config/naming':
      kind === 'sonarr'
        ? { id: 1, renameEpisodes: true, replaceIllegalCharacters: true, colonReplacementFormat: 4, multiEpisodeStyle: 5, standardEpisodeFormat: '{Series TitleYear} - S{season:00}E{episode:00} - {Episode CleanTitle} [{Custom Formats }{Quality Full}]{[MediaInfo VideoDynamicRangeType]}{-Release Group}', dailyEpisodeFormat: '{Series TitleYear} - {Air-Date} - {Episode CleanTitle} [{Quality Full}]', animeEpisodeFormat: '{Series TitleYear} - S{season:00}E{episode:00} - {absolute:000} - {Episode CleanTitle} [{Quality Full}]', seriesFolderFormat: '{Series TitleYear} [tvdbid-{TvdbId}]', seasonFolderFormat: 'Season {season:00}', specialsFolderFormat: 'Specials' }
        : { id: 1, renameMovies: true, replaceIllegalCharacters: true, colonReplacementFormat: 'smart', standardMovieFormat: '{Movie CleanTitle} {(Release Year)} {edition-{Edition Tags}} [{Custom Formats }{Quality Full}]{-Release Group}', movieFolderFormat: '{Movie CleanTitle} ({Release Year}) [tmdbid-{TmdbId}]' },
    '/api/v3/config/mediamanagement': {
      id: 1,
      recycleBin: '/data/.recycle',
      recycleBinCleanupDays: 7,
      downloadPropersAndRepacks: 'doNotPrefer',
      minimumFreeSpaceWhenImporting: 100,
      extraFileExtensions: 'srt,ass',
      deleteEmptyFolders: true,
      ...(kind === 'sonarr' ? { createEmptySeriesFolders: false, autoUnmonitorPreviouslyDownloadedEpisodes: false } : { createEmptyMovieFolders: false, autoUnmonitorPreviouslyDownloadedMovies: false }),
      copyUsingHardlinks: true,
      importExtraFiles: true,
      enableMediaInfo: true,
      skipFreeSpaceCheckWhenImporting: false,
      setPermissionsLinux: false,
      chmodFolder: '755',
      chownGroup: '',
    },
  };
  const api = memoryApi(rows, singles, {
    'GET /api/v3/tag': () => [
      { id: 1, label: 'anime' },
      { id: 2, label: 'private-trackers' },
      { id: 3, label: 'kids' },
    ],
    'GET /api/v3/language': () => [
      { id: 1, name: 'English' },
      { id: 2, name: 'French' },
      { id: 3, name: 'Spanish' },
      { id: 4, name: 'German' },
      { id: -2, name: 'Original' },
    ],
    'GET /api/v3/customformat/schema': () => [
      { implementation: 'ReleaseTitleSpecification', implementationName: 'Release Title', fields: [{ name: 'value', label: 'Regular Expression', type: 'textbox', value: '' }] },
      { implementation: 'ReleaseGroupSpecification', implementationName: 'Release Group', fields: [{ name: 'value', label: 'Regular Expression', type: 'textbox', value: '' }] },
      { implementation: 'ResolutionSpecification', implementationName: 'Resolution', fields: [{ name: 'value', label: 'Resolution', type: 'select', value: 1080, selectOptions: [480, 576, 720, 1080, 2160].map((v) => ({ value: v, name: `R${v}p` })) }] },
      { implementation: 'SourceSpecification', implementationName: 'Source', fields: [{ name: 'value', label: 'Source', type: 'select', value: 6, selectOptions: ['Unknown', 'Television', 'TelevisionRaw', 'Web', 'WebRip', 'DVD', 'Bluray', 'BlurayRaw'].map((name, value) => ({ value, name })) }] },
      { implementation: 'SizeSpecification', implementationName: 'Size', fields: [{ name: 'min', label: 'Minimum Size (GB)', type: 'number', value: 0 }, { name: 'max', label: 'Maximum Size (GB)', type: 'number', value: 0 }] },
      { implementation: 'LanguageSpecification', implementationName: 'Language', fields: [{ name: 'value', label: 'Language', type: 'select', value: 1, selectOptions: [{ value: 1, name: 'English' }, { value: 2, name: 'French' }] }, { name: 'exceptLanguage', label: 'Except Language', type: 'checkbox', value: false }] },
    ],
    'GET /api/v3/qualityprofile/schema': () => ({ name: '', upgradeAllowed: true, cutoff: 14, items: profileItems(['WEB 1080p', 'Bluray-1080p']), minFormatScore: 0, cutoffFormatScore: 0, minUpgradeFormatScore: 1, formatItems: scores({}), ...radarrLang }),
    'GET /api/v3/parse': (q) => parse(String(q?.title ?? ''), kind, rows),
  });
  return api;
}

/** Enough of Sonarr/Radarr's release parsing for the demo's tester. */
function parse(title: string, kind: 'sonarr' | 'radarr', rows: Rows) {
  const formats = (rows['/api/v3/customformat'] ?? []) as { id: number; name: string; specifications: { implementation: string; negate: boolean; required: boolean; fields: { name: string; value: unknown }[] }[] }[];
  const group = title.match(/-([A-Za-z0-9]+)$/)?.[1];
  const res = /2160p|4k/i.test(title) ? 2160 : /1080p/i.test(title) ? 1080 : /720p/i.test(title) ? 720 : 480;
  const source = /remux/i.test(title) ? 'Bluray-{r}p Remux' : /blu-?ray|bdrip/i.test(title) ? 'Bluray-{r}p' : /web-?dl/i.test(title) ? 'WEBDL-{r}p' : /webrip/i.test(title) ? 'WEBRip-{r}p' : 'HDTV-{r}p';
  const qname = source.replace('{r}', String(res));
  const quality = qByName.get(qname) ?? qualities[0]!;
  const matches = (s: (typeof formats)[number]['specifications'][number]) => {
    const v = s.fields.find((f) => f.name === 'value')?.value;
    let hit = false;
    if (s.implementation === 'ReleaseTitleSpecification') hit = new RegExp(String(v), 'i').test(title);
    else if (s.implementation === 'ReleaseGroupSpecification') hit = !!group && new RegExp(String(v), 'i').test(group);
    else if (s.implementation === 'ResolutionSpecification') hit = Number(v) === res;
    return s.negate ? !hit : hit;
  };
  const matched = formats.filter((f) => {
    const req = f.specifications.filter((s) => s.required);
    const opt = f.specifications.filter((s) => !s.required);
    return req.every(matches) && (!opt.length || opt.some(matches));
  });
  const name = title.split(/[. ](S\d{2}|\d{4})/i)[0]?.replace(/\./g, ' ');
  const info = { releaseGroup: group, quality: { quality, revision: { version: /proper|repack/i.test(title) ? 2 : 1, isRepack: /repack/i.test(title) } }, languages: [{ name: 'English' }] };
  return {
    title,
    ...(kind === 'sonarr'
      ? { parsedEpisodeInfo: { ...info, seriesTitle: name, seasonNumber: Number(title.match(/S(\d{2})/i)?.[1] ?? 1), episodeNumbers: [Number(title.match(/E(\d{2})/i)?.[1] ?? 1)] }, series: /harbor/i.test(title) ? { title: 'The Harbor Lights', qualityProfileId: 1 } : undefined, episodes: [{}] }
      : { parsedMovieInfo: { ...info, primaryMovieTitle: name, year: Number(title.match(/(19|20)\d{2}/)?.[0] ?? 0) || undefined }, movie: /paper/i.test(title) ? { title: 'Paper Moons', year: 2023, qualityProfileId: 2 } : undefined }),
    languages: [{ name: 'English' }],
    customFormats: matched.map((f) => ({ id: f.id, name: f.name })),
  };
}

/* --------------------------------- others --------------------------------- */

function prowlarrData() {
  return memoryApi(
    {
      '/api/v1/appprofile': [
        { id: 1, name: 'Standard', enableRss: true, enableAutomaticSearch: true, enableInteractiveSearch: true, minimumSeeders: 1 },
        { id: 2, name: 'Interactive only', enableRss: false, enableAutomaticSearch: false, enableInteractiveSearch: true, minimumSeeders: 5 },
      ],
      '/api/v1/indexer': ['NovaNZB', 'Kestrel', 'OpenBay Archive', 'Lighthouse', 'TorrentTerrace', 'Usenet Commons'].map((name, i) => ({ id: i + 1, name, enable: i !== 4, protocol: /NZB|Usenet|Lighthouse/.test(name) ? 'usenet' : 'torrent', priority: 25 + i * 5, appProfileId: i === 2 ? 2 : 1, tags: [], implementationName: name.replace(/\s/g, '') })),
      '/api/v1/applications': [
        { id: 1, name: 'Sonarr', implementationName: 'Sonarr', implementation: 'Sonarr', syncLevel: 'fullSync', tags: [] },
        { id: 2, name: 'Radarr', implementationName: 'Radarr', implementation: 'Radarr', syncLevel: 'fullSync', tags: [] },
        { id: 3, name: 'Radarr 4K', implementationName: 'Radarr', implementation: 'Radarr', syncLevel: 'addOnly', tags: [] },
      ],
    },
    {},
    {
      'GET /api/v1/tag': () => [{ id: 1, label: 'flaresolverr' }],
      'POST /api/v1/command': () => ({ id: 1, name: 'ApplicationIndexerSync', status: 'queued' }),
      'POST /api/v1/indexer/testall': () => [1, 2, 3, 4, 6].map((id) => ({ id, isValid: id !== 3, validationFailures: id === 3 ? [{ errorMessage: 'Unable to connect to indexer' }] : [] })),
    },
  );
}

function bazarrData() {
  let profiles: Item[] = [
    { profileId: 1, name: 'English', cutoff: null, items: [{ id: 1, language: 'en', hi: 'False', forced: 'False', audio_exclude: 'False' }], mustContain: [], mustNotContain: [], originalFormat: false },
    { profileId: 2, name: 'English + French', cutoff: 65535, items: [{ id: 1, language: 'en', hi: 'False', forced: 'False', audio_exclude: 'False' }, { id: 2, language: 'fr', hi: 'False', forced: 'True', audio_exclude: 'True' }], mustContain: [], mustNotContain: ['machine'], originalFormat: false },
  ];
  const langs = [
    ['en', 'English'],
    ['fr', 'French'],
    ['es', 'Spanish'],
    ['de', 'German'],
    ['pt', 'Portuguese'],
    ['ja', 'Japanese'],
    ['nl', 'Dutch'],
  ].map(([code2, name], i) => ({ code2, name, enabled: i < 3 }));
  return {
    get: async <T>(p: string) => JSON.parse(JSON.stringify(p.endsWith('/profiles') ? profiles : langs)) as T,
    postForm: async (_p: string, form: Record<string, string | string[]>) => {
      profiles = JSON.parse(String(form['languages-profiles']));
      const on = new Set(form['languages-enabled'] as string[]);
      for (const l of langs) l.enabled = on.has(l.code2);
    },
  };
}

function qbitData() {
  let categories: ClientCategory[] = [
    { name: 'tv-sonarr', savePath: '/data/torrents/tv' },
    { name: 'radarr', savePath: '/data/torrents/movies' },
    { name: 'radarr-4k', savePath: '/data/torrents/movies-4k' },
    { name: 'manual', savePath: '' },
  ];
  let speed: SpeedSettings = { downLimit: 0, upLimit: 5 * 1024 * 1024, altDownLimit: 10 * 1024 * 1024, altUpLimit: 1024 * 1024, schedule: { enabled: true, from: '18:00', to: '23:30', days: 'every' } };
  let seeding: SeedingSettings = { ratioEnabled: true, ratio: 2, timeEnabled: true, minutes: 20160, action: 'stop', timeMeaning: 'seeding' };
  return {
    categories: {
      list: async () => categories.map((c) => ({ ...c })),
      create: async (c: ClientCategory) => void categories.push({ ...c }),
      update: async (c: ClientCategory) => void (categories = categories.map((x) => (x.name === c.name ? { ...c } : x))),
      remove: async (n: string) => void (categories = categories.filter((x) => x.name !== n)),
    },
    speed: { get: async () => JSON.parse(JSON.stringify(speed)) as SpeedSettings, set: async (s: SpeedSettings) => void (speed = s) },
    seeding: { get: async () => ({ ...seeding }), set: async (s: SeedingSettings) => void (seeding = { ...s, timeMeaning: 'seeding' }) },
  };
}

function jellyfinData() {
  const day = 600_000_000 * 60;
  const tasks = [
    ['Scan media library', 'Library', [{ Type: 'IntervalTrigger', IntervalTicks: 12 * day }]],
    ['Extract chapter images', 'Library', [{ Type: 'DailyTrigger', TimeOfDayTicks: 2 * day }]],
    ['Generate trickplay images', 'Library', [{ Type: 'DailyTrigger', TimeOfDayTicks: 3 * day, MaxRuntimeTicks: 4 * day }]],
    ['Refresh people', 'Library', [{ Type: 'WeeklyTrigger', DayOfWeek: 'Sunday', TimeOfDayTicks: 4 * day }]],
    ['Clean up collections and playlists', 'Maintenance', [{ Type: 'StartupTrigger' }]],
    ['Clean transcode directory', 'Maintenance', [{ Type: 'StartupTrigger' }, { Type: 'IntervalTrigger', IntervalTicks: 24 * day }]],
    ['Download missing subtitles', 'Library', []],
  ].map(([Name, Category, Triggers], i) => ({ Id: `t${String(i + 1).padStart(31, '0')}`, Name, Category, Description: '', Triggers }));
  const libs = [
    ['Movies', 'movies', ['/data/media/movies']],
    ['TV Shows', 'tvshows', ['/data/media/tv']],
    ['4K Movies', 'movies', ['/data/media/movies-4k']],
    ['Music', 'music', ['/data/media/music']],
  ].map(([Name, CollectionType, Locations], i) => ({
    Name,
    ItemId: `lib${i + 1}`,
    CollectionType,
    Locations,
    LibraryOptions: { EnableRealtimeMonitor: i !== 2, AutomaticRefreshIntervalDays: i === 1 ? 30 : 0, PreferredMetadataLanguage: 'en', MetadataCountryCode: 'US', EnableChapterImageExtraction: i < 3, ExtractChapterImagesDuringLibraryScan: false, EnableTrickplayImageExtraction: i < 2, EnableEmbeddedTitles: false, SaveLocalMetadata: false, EnableInternetProviders: true },
  }));
  const users = [
    ['Alex', true, false, true],
    ['Maya', false, false, true],
    ['Leo', false, false, false],
    ['Sam', false, true, true],
  ].map(([Name, admin, disabled, remote], i) => ({
    Id: `u${i + 1}`,
    Name,
    Policy: { IsAdministrator: admin, IsDisabled: disabled, IsHidden: false, EnableRemoteAccess: remote, EnableAllFolders: i !== 2, EnabledFolders: i === 2 ? ['lib1', 'lib2'] : [], EnableContentDownloading: i < 2, EnableContentDeletion: i === 0, EnableVideoPlaybackTranscoding: true, EnableAudioPlaybackTranscoding: true, EnablePlaybackRemuxing: true, EnableLiveTvAccess: true, RemoteClientBitrateLimit: i === 2 ? 8_000_000 : 0, MaxActiveSessions: i === 2 ? 2 : 0 },
  }));
  const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  return {
    async get<T>(p: string): Promise<T> {
      if (p === '/ScheduledTasks') return copy(tasks) as T;
      if (p === '/Users') return copy(users) as T;
      if (p.startsWith('/Users/')) return copy(users.find((u) => u.Id === p.slice(7))) as T;
      if (p === '/Library/VirtualFolders') return copy(libs) as T;
      return undefined as T;
    },
    async post<T>(p: string, body: unknown): Promise<T> {
      const m = p.match(/^\/ScheduledTasks\/(\w+)\/Triggers$/);
      if (m) tasks.find((x) => x.Id === m[1])!.Triggers = body as never;
      const u = p.match(/^\/Users\/(\w+)\/Policy$/);
      if (u) users.find((x) => x.Id === u[1])!.Policy = body as never;
      if (p === '/Library/VirtualFolders/LibraryOptions') {
        const b = body as { Id: string; LibraryOptions: never };
        libs.find((x) => x.ItemId === b.Id)!.LibraryOptions = b.LibraryOptions;
      }
      return undefined as T;
    },
    async put<T>(): Promise<T> {
      return undefined as T;
    },
  };
}

/* --------------------------------- routes --------------------------------- */

export function mountConfigure(app: express.Express) {
  const sonarr = arrData('sonarr');
  const radarr = arrData('radarr');
  const radarr4k = arrData('radarr', '4k');
  const prowlarr = prowlarrData();
  const bazarr = bazarrData();
  const qbit = qbitData();
  const jf = jellyfinData();
  const arrApis: Record<string, typeof sonarr> = { sonarr, radarr, 'radarr-4k': radarr4k };
  const build = (): Target[] => [
    arrTarget(sonarr, 'sonarr', 'sonarr', 'Sonarr'),
    arrTarget(radarr, 'radarr', 'radarr', 'Radarr'),
    arrTarget(radarr4k, 'radarr', 'radarr-4k', '4K'),
    prowlarrTarget(prowlarr, 'prowlarr', 'Prowlarr'),
    bazarrTarget(bazarr),
    clientTarget(qbit, 'client.qb', 'qbittorrent', 'Seedbox')!,
    jellyfinTarget(jf, 'media', 'jellyfin', 'Homelab'),
  ];
  const find = (id: string) => {
    const t = build().find((x) => x.id === id);
    if (!t) throw new ConfigError('Unknown app', 404, 'not_found');
    return t;
  };
  const svc = configService<undefined>(memoryStore(), (id) => find(id));
  const GROUP: Record<string, string> = { sonarr: 'arr', radarr: 'arr', prowlarr: 'indexers', bazarr: 'subtitles', jellyfin: 'media' };
  const wrap = (fn: (req: express.Request) => Promise<unknown>) => async (req: express.Request, res: express.Response) => {
    try {
      res.json(await fn(req));
    } catch (err) {
      const e = err as ConfigError;
      res.status(e.status ?? 500).json({ error: e.code ?? 'error', message: e.message });
    }
  };
  app.get('/api/configure/targets', wrap(async () => ({
    targets: build().map((t) => ({ id: t.id, app: t.app, name: t.name, group: GROUP[t.app] ?? 'downloads', sections: t.sections.map((s) => ({ id: s.id, label: s.label, singleton: !!s.singleton, canCreate: !!s.create, canRemove: !!s.remove })), tools: Object.keys(t.tools ?? {}) })),
  })));
  app.get('/api/configure/t/:target/:section', wrap(async (req) => {
    const s = find(String(req.params.target)).sections.find((x) => x.id === req.params.section);
    if (!s) throw new ConfigError('Unknown section', 404);
    return { items: await s.list() };
  }));
  app.post('/api/configure/t/:target/plan', wrap((req) => svc.preview(String(req.params.target), req.body.changes, 'demo', undefined)));
  app.post('/api/configure/t/:target/tools/:tool', wrap(async (req) => {
    const tool = find(String(req.params.target)).tools?.[String(req.params.tool)];
    if (!tool) throw new ConfigError('Unknown tool', 404);
    return { result: (await tool.run(req.body ?? {})) ?? null };
  }));
  app.post('/api/configure/plans/:id/apply', wrap((req) => svc.apply(String(req.params.id), 'demo', 'Alex', undefined)));
  app.get('/api/configure/history', wrap(async (req) => svc.history({ target: req.query.target ? String(req.query.target) : undefined })));
  app.post('/api/configure/history/:id/undo', wrap((req) => svc.undo(Number(req.params.id), 'demo', undefined)));
  app.post('/api/configure/copy-profile', wrap(async (req) => {
    const b = req.body as { from: string; to: string; profileId: number; updateFormats?: boolean; rename?: string };
    const changes = await copyProfileChanges(arrApis[b.from]!, arrApis[b.to]!, b.profileId, b);
    return svc.keep(await plan(find(b.to), changes), 'demo');
  }));
}
