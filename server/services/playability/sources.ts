import { cache } from '../../lib/cache.js';
import { resolve } from '../../settings.js';
import * as jellyfin from '../jellyfin.js';
import { mainExtra } from '../mainServer.js';
import type { MediaServer } from '../mediaServers.js';
import * as plex from '../plex.js';
import { normCodec, normContainer, normRange, resBucket, type FileFeatures } from './profile.js';
import type { LibraryFile } from './report.js';

/*
 * Device playability: reading the media server's files.
 *
 * Jellyfin and Emby list every file with its tracks in a few calls. Plex
 * lists files with their main formats (file type, codecs, resolution,
 * channels) but keeps HDR, bit depth and subtitles on each item's own page,
 * so those are read only for files that could be HDR (HEVC, AV1, VP9),
 * a few at a time, and kept for a day.
 */

export class PlayabilityError extends Error {}

/** Where the files come from: the media server people sign in with. */
type Source = { type: 'jellyfin'; key: string } | { type: 'emby'; srv: MediaServer } | { type: 'plex'; srv: MediaServer };

export function librarySource(): Source {
  const m = mainExtra();
  if (m?.type === 'plex' || m?.type === 'emby') return { type: m.type, srv: m };
  if (m) throw new PlayabilityError(`StreamForge can’t read file details from ${m.type === 'silo' ? 'Silo' : 'this server'} yet.`);
  const key = jellyfin.serverApiKey();
  if (!key || !resolve('jellyfin').settings.url) throw new PlayabilityError('Add a Jellyfin API key in Settings so StreamForge can read your whole library.');
  return { type: 'jellyfin', key };
}

/** True when the media server's files can be read (always for Plex and Emby; Jellyfin needs its API key). */
export function canReadLibrary() {
  try {
    librarySource();
    return true;
  } catch {
    return false;
  }
}

/** Cache keys change with the server, so switching servers never mixes files. */
export const sourceId = (s: Source) => (s.type === 'jellyfin' ? 'jellyfin' : s.srv.id);

/* --------------------------- Jellyfin and Emby --------------------------- */

interface JfStream {
  Type: string;
  Codec?: string;
  Width?: number;
  Height?: number;
  BitDepth?: number;
  Channels?: number;
  VideoRange?: string;
  VideoRangeType?: string;
  IsDefault?: boolean;
}
interface JfSource {
  Id: string;
  Name?: string;
  Container?: string;
  Bitrate?: number;
  MediaStreams?: JfStream[];
}
interface JfLibItem {
  Id: string;
  Name: string;
  Type: string;
  SeriesId?: string;
  SeriesName?: string;
  ProductionYear?: number;
  ProviderIds?: Record<string, string>;
  MediaSources?: JfSource[];
}

export function fileFeatures(src: JfSource): FileFeatures {
  const streams = src.MediaStreams ?? [];
  const v = streams.find((x) => x.Type === 'Video');
  const a = streams.find((x) => x.Type === 'Audio' && x.IsDefault) ?? streams.find((x) => x.Type === 'Audio');
  return {
    container: normContainer(src.Container),
    vcodec: normCodec(v?.Codec),
    range: v ? normRange(v.VideoRangeType ?? v.VideoRange) : undefined,
    bitdepth: v?.BitDepth,
    res: resBucket(v?.Width, v?.Height),
    acodec: normCodec(a?.Codec),
    channels: a?.Channels,
    bitrate: src.Bitrate,
    subs: [...new Set(streams.filter((x) => x.Type === 'Subtitle').map((x) => normCodec(x.Codec)).filter((x): x is string => !!x))],
  };
}

const ITEM_FIELDS = { Fields: 'MediaSources,ProviderIds', EnableImages: false, EnableUserData: false };

function jfItems(s: Source & { type: 'jellyfin' | 'emby' }, query: Record<string, string | number | boolean | undefined>) {
  const q = { ...ITEM_FIELDS, ...query };
  return s.type === 'jellyfin'
    ? jellyfin.jf<{ Items: JfLibItem[]; TotalRecordCount: number }>('/Items', s.key, 'streamforge-server', q)
    : jellyfin.remote<{ Items: JfLibItem[]; TotalRecordCount: number }>(s.srv, '/Items', q);
}

function toLibraryFile(i: JfLibItem, seriesTmdb: Map<string, string>, linkByTmdb: boolean): LibraryFile | undefined {
  const versions = (i.MediaSources ?? []).filter((s) => s.MediaStreams?.some((x) => x.Type === 'Video')).map((s) => ({ name: s.Name, features: fileFeatures(s) }));
  if (!versions.length) return undefined;
  const episode = i.Type === 'Episode';
  const titleId = episode ? (i.SeriesId ?? i.Id) : i.Id;
  return {
    id: i.Id,
    titleId,
    title: episode ? (i.SeriesName ?? i.Name) : i.Name,
    kind: episode ? 'series' : 'movie',
    year: episode ? undefined : i.ProductionYear,
    versions,
    // Jellyfin items have their own title page; Emby ones open by TMDB id.
    tmdbId: linkByTmdb ? (episode ? seriesTmdb.get(titleId) : i.ProviderIds?.Tmdb) : undefined,
  };
}

async function jfLibrary(s: Source & { type: 'jellyfin' | 'emby' }) {
  const out: LibraryFile[] = [];
  const linkByTmdb = s.type === 'emby';
  const seriesTmdb = new Map<string, string>();
  if (linkByTmdb) {
    for (const i of await jellyfin.remoteLibraryItems(s.srv).catch(() => [])) if (i.type === 'Series' && i.tmdb) seriesTmdb.set(i.id, i.tmdb);
  }
  const PAGE = 400;
  for (let start = 0; ; start += PAGE) {
    const res = await jfItems(s, { IncludeItemTypes: 'Movie,Episode', Recursive: true, IsMissing: false, StartIndex: start, Limit: PAGE });
    for (const i of res.Items ?? []) {
      const f = toLibraryFile(i, seriesTmdb, linkByTmdb);
      if (f) out.push(f);
    }
    if (!res.Items?.length || start + PAGE >= res.TotalRecordCount) break;
  }
  return out;
}

async function jfTitle(s: Source & { type: 'jellyfin' | 'emby' }, itemId: string) {
  const [item] = (await jfItems(s, { Ids: itemId })).Items ?? [];
  if (!item) throw new PlayabilityError(`${s.type === 'emby' ? 'Emby' : 'Jellyfin'} doesn’t have this item`);
  const items = item.Type === 'Series' ? ((await jfItems(s, { ParentId: item.Id, IncludeItemTypes: 'Episode', Recursive: true, IsMissing: false })).Items ?? []) : [item];
  return items.map((i) => toLibraryFile(i, new Map(), false)).filter((f): f is LibraryFile => !!f);
}

/* ---------------------------------- Plex ---------------------------------- */

interface PlexStream {
  streamType: number;
  codec?: string;
  width?: number;
  height?: number;
  bitDepth?: number;
  channels?: number;
  selected?: boolean;
  default?: boolean;
  colorTrc?: string;
  DOVIPresent?: boolean;
  DOVIBLCompatID?: number;
}
interface PlexMedia {
  id?: number | string;
  container?: string;
  bitrate?: number;
  width?: number;
  height?: number;
  videoCodec?: string;
  audioCodec?: string;
  audioChannels?: number;
  Part?: { Stream?: PlexStream[] }[];
}
interface PlexItem {
  ratingKey: string;
  type: string;
  title: string;
  year?: number;
  updatedAt?: number;
  grandparentRatingKey?: string;
  grandparentTitle?: string;
  Guid?: { id: string }[];
  Media?: PlexMedia[];
}
interface Container<T> {
  MediaContainer: T;
}

const tmdbOf = (i: PlexItem) => i.Guid?.find((g) => g.id.startsWith('tmdb://'))?.id.slice(7);

/** A Plex file's formats: from the list (main formats) or from its own page (every track). */
function plexFeatures(m: PlexMedia): FileFeatures & { width?: number; height?: number } {
  const streams = m.Part?.[0]?.Stream;
  const v = streams?.find((x) => x.streamType === 1);
  const a = streams?.find((x) => x.streamType === 2 && x.selected) ?? streams?.find((x) => x.streamType === 2 && x.default) ?? streams?.find((x) => x.streamType === 2);
  const width = v?.width ?? m.width;
  const height = v?.height ?? m.height;
  return {
    container: normContainer(m.container),
    vcodec: normCodec(v?.codec ?? m.videoCodec),
    range: v ? normRange(plex.rangeOf(v)) : undefined,
    bitdepth: v?.bitDepth,
    res: resBucket(width, height),
    acodec: normCodec(a?.codec ?? m.audioCodec),
    channels: a?.channels ?? m.audioChannels,
    bitrate: m.bitrate ? m.bitrate * 1000 : undefined,
    subs: streams ? [...new Set(streams.filter((x) => x.streamType === 3).map((x) => normCodec(x.codec)).filter((x): x is string => !!x))] : undefined,
    width,
    height,
  };
}

/** Formats that can carry HDR: only these files need their own page read. */
const MAYBE_HDR = new Set(['hevc', 'av1', 'vp9']);

/** One item's page, with every track. Kept for a day, and re-read when the item changes. */
function plexItem(srv: MediaServer, ratingKey: string, updatedAt?: number) {
  return cache.get(`plex:${srv.id}:streams:${ratingKey}:${updatedAt ?? ''}`, 24 * 3600_000, async () => {
    const res = await plex.plexGet<Container<{ Metadata?: PlexItem[] }>>(srv, `/library/metadata/${ratingKey}`);
    return res.MediaContainer.Metadata?.[0];
  });
}

/** Runs `fn` over `items`, a few at a time. */
async function pool<T>(items: T[], size: number, fn: (x: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]!).catch(() => undefined);
  }));
}

/** Most item pages read per library scan; anything beyond is checked by its main formats only. */
const MAX_DETAIL = 5000;

/** Turns listed Plex items into library files, reading full details for files that could be HDR. */
async function plexFiles(srv: MediaServer, items: PlexItem[], showTmdb: Map<string, string>) {
  const needDetail = items.filter((i) => i.Media?.some((m) => MAYBE_HDR.has(normCodec(m.videoCodec) ?? ''))).slice(0, MAX_DETAIL);
  const detail = new Map<string, PlexItem>();
  await pool(needDetail, 4, async (i) => {
    const d = await plexItem(srv, i.ratingKey, i.updatedAt);
    if (d) detail.set(i.ratingKey, d);
  });
  const out: LibraryFile[] = [];
  for (const listed of items) {
    const i = detail.get(listed.ratingKey) ?? listed;
    const media = (i.Media ?? []).filter((m) => m.videoCodec || m.Part?.[0]?.Stream?.some((x) => x.streamType === 1));
    if (!media.length) continue;
    const episode = listed.type === 'episode';
    const titleId = episode ? (listed.grandparentRatingKey ?? listed.ratingKey) : listed.ratingKey;
    out.push({
      id: listed.ratingKey,
      titleId,
      title: episode ? (listed.grandparentTitle ?? listed.title) : listed.title,
      kind: episode ? 'series' : 'movie',
      year: episode ? undefined : listed.year,
      versions: media.map((m) => {
        const { width: _w, height: _h, ...features } = plexFeatures(m);
        const label = [features.res, features.vcodec?.toUpperCase()].filter(Boolean).join(' ');
        return { name: media.length > 1 ? label || undefined : undefined, features };
      }),
      tmdbId: episode ? showTmdb.get(titleId) : tmdbOf(listed),
    });
  }
  return out;
}

async function plexList(srv: MediaServer, path: string, query: Record<string, string | number>) {
  const out: PlexItem[] = [];
  const PAGE = 1000;
  for (let start = 0; ; start += PAGE) {
    const res = await plex.plexGet<Container<{ Metadata?: PlexItem[]; totalSize?: number }>>(srv, path, { ...query, 'X-Plex-Container-Start': start, 'X-Plex-Container-Size': PAGE });
    const page = res.MediaContainer.Metadata ?? [];
    out.push(...page);
    if (page.length < PAGE || (res.MediaContainer.totalSize !== undefined && start + PAGE >= res.MediaContainer.totalSize)) break;
  }
  return out;
}

async function plexLibrary(srv: MediaServer) {
  const res = await plex.plexGet<Container<{ Directory?: { key: string; type: string }[] }>>(srv, '/library/sections');
  const sections = (res.MediaContainer.Directory ?? []).filter((d) => d.type === 'movie' || d.type === 'show');
  const items: PlexItem[] = [];
  const showTmdb = new Map<string, string>();
  for (const d of sections) {
    if (d.type === 'movie') {
      items.push(...(await plexList(srv, `/library/sections/${d.key}/all`, { type: 1, includeGuids: 1 })));
    } else {
      for (const s of await plexList(srv, `/library/sections/${d.key}/all`, { type: 2, includeGuids: 1 })) {
        const tmdb = tmdbOf(s);
        if (tmdb) showTmdb.set(s.ratingKey, tmdb);
      }
      items.push(...(await plexList(srv, `/library/sections/${d.key}/all`, { type: 4 })));
    }
  }
  return plexFiles(srv, items, showTmdb);
}

async function plexTitle(srv: MediaServer, ratingKey: string) {
  if (!plex.isValidId(ratingKey)) throw new PlayabilityError('Plex doesn’t have this item');
  const item = await plexItem(srv, ratingKey);
  if (!item) throw new PlayabilityError('Plex doesn’t have this item');
  if (item.type !== 'show') return plexFiles(srv, [item], new Map());
  const res = await plex.plexGet<Container<{ Metadata?: PlexItem[] }>>(srv, `/library/metadata/${ratingKey}/allLeaves`);
  return plexFiles(srv, res.MediaContainer.Metadata ?? [], new Map());
}

/**
 * What a Plex stream is really playing. While converting, Plex describes the
 * converted stream, so the file's own formats come from its page. Kept for
 * half an hour per item.
 */
export async function plexSource(srv: MediaServer, ratingKey: string, mediaId?: string) {
  if (!plex.isValidId(ratingKey)) return undefined;
  const item = await cache.get(`plex:${srv.id}:playsource:${ratingKey}`, 30 * 60_000, () => plexItem(srv, ratingKey));
  const media = item?.Media?.find((m) => mediaId !== undefined && String(m.id) === mediaId) ?? item?.Media?.[0];
  return media ? plexFeatures(media) : undefined;
}

/* --------------------------------- answers --------------------------------- */

/** Every movie and episode file on the media server. */
export function readLibrary(s: Source) {
  return s.type === 'plex' ? plexLibrary(s.srv) : jfLibrary(s);
}

/** The files of one movie, or every episode of one series. */
export function readTitle(s: Source, itemId: string) {
  return s.type === 'plex' ? plexTitle(s.srv, itemId) : jfTitle(s, itemId);
}
