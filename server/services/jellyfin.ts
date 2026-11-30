import { resolve } from '../settings.js';
import { buildUrl, requestJson, requestRaw, UpstreamError } from '../lib/http.js';
import { cache } from '../lib/cache.js';
import { VERSION as APP_VERSION } from '../version.js';
import type { HealthProbe } from './types.js';

/** The configured Jellyfin URL; throws when Jellyfin hasn't been set up yet. */
export function base() {
  const url = resolve('jellyfin').settings.url;
  if (!url) throw new UpstreamError('Jellyfin is not configured', undefined, 'jellyfin');
  return url;
}
export const serverApiKey = () => resolve('jellyfin').settings.apiKey;
const CLIENT = 'StreamForge';
const VERSION = APP_VERSION;
const TICKS_PER_MS = 10_000;

export function authHeader(token?: string, deviceId = 'streamforge-server') {
  const parts = [
    `Client="${CLIENT}"`,
    `Device="StreamForge Dashboard"`,
    `DeviceId="${deviceId}"`,
    `Version="${VERSION}"`,
  ];
  if (token) parts.push(`Token="${token}"`);
  return { Authorization: `MediaBrowser ${parts.join(', ')}` };
}

/** Context for a Jellyfin call: the signed-in user's token (and device). */
export interface JfCtx {
  token: string;
  deviceId: string;
  userId: string;
}

/**
 * Server-wide data (sessions, activity log, users) uses the optional
 * Jellyfin API key when present, otherwise the signed-in user's token.
 */
export function serverToken(ctx: JfCtx) {
  return serverApiKey() ?? ctx.token;
}

export function jf<T>(path: string, token: string, deviceId: string, query?: Record<string, string | number | boolean | undefined>) {
  return requestJson<T>(buildUrl(base(), path, query), {
    headers: authHeader(token, deviceId),
    service: 'jellyfin',
  });
}

/* ------------------------------------------------------------------ */
/* Authentication                                                      */
/* ------------------------------------------------------------------ */

interface JfUser {
  Id: string;
  Name: string;
  PrimaryImageTag?: string;
  ServerId?: string;
  LastActivityDate?: string;
  LastLoginDate?: string;
  Policy?: { IsAdministrator?: boolean; IsDisabled?: boolean };
}

interface JfAuthResult {
  User: JfUser;
  AccessToken: string;
  ServerId: string;
}

export async function authenticate(username: string, password: string, deviceId: string) {
  try {
    return await requestJson<JfAuthResult>(buildUrl(base(), '/Users/AuthenticateByName'), {
      method: 'POST',
      headers: authHeader(undefined, deviceId),
      body: { Username: username, Pw: password },
      service: 'jellyfin',
    });
  } catch (err) {
    if (err instanceof UpstreamError && err.status === 401) {
      throw new UpstreamError('Invalid username or password', 401, 'jellyfin');
    }
    throw err;
  }
}

export async function currentUser(token: string, deviceId: string) {
  return jf<JfUser>('/Users/Me', token, deviceId);
}

export async function logout(token: string, deviceId: string) {
  await requestJson(buildUrl(base(), '/Sessions/Logout'), {
    method: 'POST',
    headers: authHeader(token, deviceId),
    service: 'jellyfin',
  }).catch(() => undefined);
}

interface JfPublicInfo {
  ServerName: string;
  Version: string;
  Id: string;
  ProductName?: string;
  StartupWizardCompleted?: boolean;
}

export function publicInfo() {
  return cache.get('jf:public', 60_000, () =>
    requestJson<JfPublicInfo>(buildUrl(base(), '/System/Info/Public'), { service: 'jellyfin' }),
  );
}

/* ------------------------------------------------------------------ */
/* Health                                                              */
/* ------------------------------------------------------------------ */

interface JfSystemInfo extends JfPublicInfo {
  OperatingSystemDisplayName?: string;
  OperatingSystem?: string;
  HasPendingRestart?: boolean;
  HasUpdateAvailable?: boolean;
  IsShuttingDown?: boolean;
  WebSocketPortNumber?: number;
  SystemArchitecture?: string;
  CanSelfRestart?: boolean;
}

/** Checks Jellyfin. Pass `target` to test candidate settings instead of the saved ones. */
export async function probe(target?: { url: string; apiKey?: string }): Promise<HealthProbe> {
  const url = target?.url ?? base();
  const apiKey = target ? target.apiKey : serverApiKey();
  const info = await requestJson<JfPublicInfo>(buildUrl(url, '/System/Info/Public'), {
    service: 'jellyfin',
  });
  if (!info?.Version || !info.ServerName) {
    throw new UpstreamError('This does not look like a Jellyfin server', undefined, 'jellyfin');
  }
  const result: HealthProbe = { version: info.Version, issues: [], meta: { server: info.ServerName } };
  if (apiKey) {
    const sys = await requestJson<JfSystemInfo>(buildUrl(url, '/System/Info'), {
      headers: authHeader(apiKey, 'streamforge-server'),
      service: 'jellyfin',
    });
    if (sys.HasPendingRestart)
      result.issues.push({ level: 'warning', message: 'Server restart pending', source: 'System' });
    if (sys.HasUpdateAvailable)
      result.issues.push({ level: 'info', message: 'An update is available', source: 'System' });
    if (sys.IsShuttingDown)
      result.issues.push({ level: 'error', message: 'Server is shutting down', source: 'System' });
    result.meta = { ...result.meta, os: sys.OperatingSystemDisplayName };
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* Sessions / Now playing                                              */
/* ------------------------------------------------------------------ */

interface JfMediaStream {
  Type: 'Video' | 'Audio' | 'Subtitle' | string;
  Codec?: string;
  Width?: number;
  Height?: number;
  DisplayTitle?: string;
  Language?: string;
  BitRate?: number;
  Channels?: number;
  IsDefault?: boolean;
  VideoRangeType?: string;
  RealFrameRate?: number;
  AverageFrameRate?: number;
  Index?: number;
  BitDepth?: number;
  /** Emby's name for VideoRangeType. */
  VideoRange?: string;
}

interface JfItem {
  Id: string;
  Container?: string;
  Bitrate?: number;
  Name: string;
  Type: string;
  MediaType?: string;
  SeriesName?: string;
  SeriesId?: string;
  SeasonName?: string;
  IndexNumber?: number;
  ParentIndexNumber?: number;
  ProductionYear?: number;
  PremiereDate?: string;
  RunTimeTicks?: number;
  Overview?: string;
  Genres?: string[];
  OfficialRating?: string;
  CommunityRating?: number;
  ImageTags?: Record<string, string>;
  BackdropImageTags?: string[];
  ParentBackdropItemId?: string;
  ParentBackdropImageTags?: string[];
  SeriesPrimaryImageTag?: string;
  AlbumId?: string;
  AlbumPrimaryImageTag?: string;
  Album?: string;
  AlbumArtist?: string;
  Artists?: string[];
  MediaStreams?: JfMediaStream[];
  DateCreated?: string;
  ChildCount?: number;
  UserData?: { Played?: boolean; UnplayedItemCount?: number };
}

interface JfSession {
  Id: string;
  UserId?: string;
  UserName?: string;
  UserPrimaryImageTag?: string;
  Client?: string;
  DeviceName?: string;
  DeviceId?: string;
  ApplicationVersion?: string;
  RemoteEndPoint?: string;
  LastActivityDate?: string;
  LastPlaybackCheckIn?: string;
  IsActive?: boolean;
  NowPlayingItem?: JfItem;
  PlayState?: {
    PositionTicks?: number;
    IsPaused?: boolean;
    IsMuted?: boolean;
    VolumeLevel?: number;
    PlayMethod?: 'DirectPlay' | 'DirectStream' | 'Transcode';
    AudioStreamIndex?: number;
    SubtitleStreamIndex?: number;
    MediaSourceId?: string;
    RepeatMode?: string;
  };
  TranscodingInfo?: {
    VideoCodec?: string;
    AudioCodec?: string;
    Container?: string;
    Bitrate?: number;
    Width?: number;
    Height?: number;
    Framerate?: number;
    IsVideoDirect?: boolean;
    IsAudioDirect?: boolean;
    CompletionPercentage?: number;
    HardwareAccelerationType?: string;
    TranscodeReasons?: string[];
  };
}

export interface ArtworkRef {
  itemId: string;
  type: 'Primary' | 'Backdrop' | 'Thumb' | 'Logo';
  tag?: string;
  /** Set for artwork on an extra Jellyfin server (its id). */
  server?: string;
}

function resolutionLabel(w?: number, h?: number) {
  if (!w || !h) return undefined;
  if (w >= 3800 || h >= 2100) return '4K';
  if (w >= 2500 || h >= 1400) return '1440p';
  if (w >= 1900 || h >= 1000) return '1080p';
  if (w >= 1260 || h >= 700) return '720p';
  if (h >= 560) return '576p';
  return `${h}p`;
}

function artworkFor(item: JfItem) {
  let poster: ArtworkRef | undefined;
  let backdrop: ArtworkRef | undefined;
  let logo: ArtworkRef | undefined;

  if (item.Type === 'Episode' && item.SeriesId) {
    poster = { itemId: item.SeriesId, type: 'Primary', tag: item.SeriesPrimaryImageTag };
  } else if (item.Type === 'Audio' && item.AlbumId) {
    poster = { itemId: item.AlbumId, type: 'Primary', tag: item.AlbumPrimaryImageTag };
  } else if (item.ImageTags?.Primary) {
    poster = { itemId: item.Id, type: 'Primary', tag: item.ImageTags.Primary };
  }

  if (item.BackdropImageTags?.length) {
    backdrop = { itemId: item.Id, type: 'Backdrop', tag: item.BackdropImageTags[0] };
  } else if (item.ParentBackdropItemId && item.ParentBackdropImageTags?.length) {
    backdrop = { itemId: item.ParentBackdropItemId, type: 'Backdrop', tag: item.ParentBackdropImageTags[0] };
  }

  if (item.ImageTags?.Logo) logo = { itemId: item.Id, type: 'Logo', tag: item.ImageTags.Logo };
  else if (item.Type === 'Episode' && item.SeriesId) logo = { itemId: item.SeriesId, type: 'Logo' };

  const thumb: ArtworkRef | undefined =
    item.Type === 'Episode' && item.ImageTags?.Primary
      ? { itemId: item.Id, type: 'Primary', tag: item.ImageTags.Primary }
      : undefined;

  return { poster, backdrop, logo, thumb };
}

const rangeOf = (v?: JfMediaStream) => v?.VideoRangeType ?? v?.VideoRange;

function normaliseSession(s: JfSession) {
  const item = s.NowPlayingItem!;
  const runtimeMs = Math.round((item.RunTimeTicks ?? 0) / TICKS_PER_MS);
  const positionMs = Math.round((s.PlayState?.PositionTicks ?? 0) / TICKS_PER_MS);
  const video = item.MediaStreams?.find((m) => m.Type === 'Video');
  const audio = item.MediaStreams?.find((m) => m.Type === 'Audio' && m.IsDefault) ??
    item.MediaStreams?.find((m) => m.Type === 'Audio');
  // The tracks actually in use, when the player says.
  const audioIndex = s.PlayState?.AudioStreamIndex;
  const subIndex = s.PlayState?.SubtitleStreamIndex;
  const playingAudio = (audioIndex !== undefined && item.MediaStreams?.find((m) => m.Type === 'Audio' && m.Index === audioIndex)) || audio;
  const playingSub = subIndex !== undefined && subIndex >= 0 ? item.MediaStreams?.find((m) => m.Type === 'Subtitle' && m.Index === subIndex) : undefined;
  const t = s.TranscodingInfo;

  return {
    sessionId: s.Id,
    user: {
      id: s.UserId,
      name: s.UserName ?? 'Unknown user',
      imageTag: s.UserPrimaryImageTag,
    },
    client: s.Client,
    device: s.DeviceName,
    deviceId: s.DeviceId,
    appVersion: s.ApplicationVersion,
    remoteAddress: s.RemoteEndPoint,
    lastActivity: s.LastPlaybackCheckIn ?? s.LastActivityDate,
    item: {
      id: item.Id,
      type: item.Type,
      mediaType: item.MediaType,
      title: item.Name,
      seriesName: item.SeriesName,
      seasonNumber: item.ParentIndexNumber,
      episodeNumber: item.IndexNumber,
      album: item.Album,
      artist: item.AlbumArtist ?? item.Artists?.[0],
      year: item.ProductionYear,
      overview: item.Overview,
      genres: item.Genres?.slice(0, 3) ?? [],
      officialRating: item.OfficialRating,
      communityRating: item.CommunityRating,
      runtimeMs,
      resolution: resolutionLabel(video?.Width, video?.Height),
      hdr: rangeOf(video) && rangeOf(video) !== 'SDR' ? rangeOf(video) : undefined,
      videoCodec: video?.Codec,
      /** Source video bitrate in bits/s, when Jellyfin reports it. */
      bitrate: video?.BitRate,
      /** Frames per second of the source video. */
      frameRate: video?.RealFrameRate ?? video?.AverageFrameRate,
      audio: audio?.DisplayTitle ?? audio?.Codec,
      ...artworkFor(item),
    },
    /** The file and tracks being played, for learning what each device can play. */
    media: {
      /** Which version of the item is playing, when the server says. */
      sourceId: s.PlayState?.MediaSourceId,
      container: item.Container,
      bitrate: item.Bitrate,
      video: video && { codec: video.Codec, range: rangeOf(video), bitDepth: video.BitDepth, width: video.Width, height: video.Height },
      audio: playingAudio && { codec: playingAudio.Codec, channels: playingAudio.Channels },
      subtitle: playingSub && { codec: playingSub.Codec },
    },
    state: {
      positionMs,
      progress: runtimeMs > 0 ? Math.min(1, positionMs / runtimeMs) : 0,
      isPaused: !!s.PlayState?.IsPaused,
      isMuted: !!s.PlayState?.IsMuted,
      playMethod: s.PlayState?.PlayMethod ?? 'DirectPlay',
    },
    transcode: t
      ? {
          videoCodec: t.VideoCodec,
          audioCodec: t.AudioCodec,
          container: t.Container,
          bitrate: t.Bitrate,
          resolution: resolutionLabel(t.Width, t.Height),
          /** Height of the converted picture. */
          height: t.Height,
          framerate: t.Framerate,
          isVideoDirect: !!t.IsVideoDirect,
          isAudioDirect: !!t.IsAudioDirect,
          completion: t.CompletionPercentage,
          hwAccel: t.HardwareAccelerationType,
          reasons: t.TranscodeReasons ?? [],
          /** Subtitles drawn into the picture (Plex says so; Jellyfin gives a reason instead). */
          subtitleBurn: undefined as boolean | undefined,
        }
      : undefined,
  };
}
export type NowPlaying = ReturnType<typeof normaliseSession> & {
  /** Set for streams on an extra media server, or a main Plex or Emby server. */
  server?: string;
  serverName?: string;
  serverType?: 'jellyfin' | 'emby' | 'plex' | 'silo';
};

async function rawSessions(ctx: JfCtx) {
  return cache.get(`jf:sessions:${serverToken(ctx) === ctx.token ? ctx.userId : 'srv'}`, 2_000, () =>
    jf<JfSession[]>('/Sessions', serverToken(ctx), ctx.deviceId, { ActiveWithinSeconds: 960 }),
  );
}

export async function nowPlaying(ctx: JfCtx) {
  const list = await rawSessions(ctx);
  return list
    .filter((s) => s.NowPlayingItem)
    .map(normaliseSession)
    .sort((a, b) => Number(a.state.isPaused) - Number(b.state.isPaused));
}

/* ------------------------------------------------------------------ */
/* Library & server overview                                           */
/* ------------------------------------------------------------------ */

interface JfCounts {
  MovieCount: number;
  SeriesCount: number;
  EpisodeCount: number;
  ArtistCount: number;
  SongCount: number;
  AlbumCount: number;
  MusicVideoCount: number;
  BoxSetCount: number;
  BookCount: number;
  ItemCount: number;
}

interface JfVirtualFolder {
  Name: string;
  CollectionType?: string;
  ItemId: string;
  Locations: string[];
  PrimaryImageItemId?: string;
  RefreshStatus?: string;
  RefreshProgress?: number;
}

const COLLECTION_ITEM_TYPES: Record<string, string> = {
  movies: 'Movie',
  tvshows: 'Series',
  music: 'MusicAlbum',
  books: 'Book',
  musicvideos: 'MusicVideo',
  homevideos: 'Video,Photo',
  boxsets: 'BoxSet',
  photos: 'Photo',
};

async function libraries(ctx: JfCtx) {
  return cache.get(`jf:libraries:${ctx.userId}`, 5 * 60_000, async () => {
    const folders = await jf<JfVirtualFolder[]>('/Library/VirtualFolders', serverToken(ctx), ctx.deviceId);
    return Promise.all(
      folders.map(async (f) => {
        const types = f.CollectionType ? COLLECTION_ITEM_TYPES[f.CollectionType] : undefined;
        const count = await jf<{ TotalRecordCount: number }>('/Items', ctx.token, ctx.deviceId, {
          ParentId: f.ItemId,
          Recursive: true,
          Limit: 0,
          IncludeItemTypes: types,
          UserId: ctx.userId,
        }).catch(() => undefined);
        return {
          id: f.ItemId,
          name: f.Name,
          type: f.CollectionType ?? 'mixed',
          locations: f.Locations,
          itemCount: count?.TotalRecordCount,
          refreshing: f.RefreshStatus === 'Active',
          refreshProgress: f.RefreshProgress,
          image: { itemId: f.ItemId, type: 'Primary' as const },
        };
      }),
    );
  });
}

export async function overview(ctx: JfCtx) {
  const [info, counts, libs, users, sessionList] = await Promise.all([
    cache.get('jf:sysinfo', 30_000, () =>
      jf<JfSystemInfo>('/System/Info', serverToken(ctx), ctx.deviceId),
    ),
    cache.get(`jf:counts:${ctx.userId}`, 60_000, () =>
      jf<JfCounts>('/Items/Counts', ctx.token, ctx.deviceId, { UserId: ctx.userId }),
    ),
    libraries(ctx),
    cache.get('jf:users', 60_000, () => jf<JfUser[]>('/Users', serverToken(ctx), ctx.deviceId)),
    rawSessions(ctx),
  ]);

  const dayAgo = Date.now() - 86_400_000;
  const streams = sessionList.filter((s) => s.NowPlayingItem);
  return {
    server: {
      name: info.ServerName,
      version: info.Version,
      os: info.OperatingSystemDisplayName ?? info.OperatingSystem,
      architecture: info.SystemArchitecture,
      hasUpdateAvailable: !!info.HasUpdateAvailable,
      hasPendingRestart: !!info.HasPendingRestart,
    },
    counts: {
      movies: counts.MovieCount,
      series: counts.SeriesCount,
      episodes: counts.EpisodeCount,
      albums: counts.AlbumCount,
      songs: counts.SongCount,
      artists: counts.ArtistCount,
      books: counts.BookCount,
      musicVideos: counts.MusicVideoCount,
      collections: counts.BoxSetCount,
    },
    libraries: libs,
    users: {
      total: users.filter((u) => !u.Policy?.IsDisabled).length,
      active24h: users.filter((u) => u.LastActivityDate && Date.parse(u.LastActivityDate) > dayAgo).length,
      list: users
        .filter((u) => !u.Policy?.IsDisabled)
        .map((u) => ({
          id: u.Id,
          name: u.Name,
          imageTag: u.PrimaryImageTag,
          isAdmin: !!u.Policy?.IsAdministrator,
          lastActivity: u.LastActivityDate,
        }))
        .sort((a, b) => (b.lastActivity ?? '').localeCompare(a.lastActivity ?? '')),
    },
    sessions: {
      active: sessionList.length,
      streams: streams.length,
      transcoding: streams.filter((s) => s.PlayState?.PlayMethod === 'Transcode').length,
      directPlay: streams.filter((s) => s.PlayState?.PlayMethod !== 'Transcode').length,
    },
  };
}

export async function latest(ctx: JfCtx, limit = 20) {
  return cache.get(`jf:latest:${ctx.userId}:${limit}`, 60_000, async () => {
    const items = await jf<JfItem[]>(`/Users/${ctx.userId}/Items/Latest`, ctx.token, ctx.deviceId, {
      Limit: limit,
      Fields: 'PrimaryImageAspectRatio,ProductionYear,DateCreated,Overview,Genres,CommunityRating',
      EnableImageTypes: 'Primary,Backdrop,Thumb',
      ImageTypeLimit: 1,
      GroupItems: true,
    });
    return items.map((i) => ({
      id: i.Id,
      type: i.Type,
      title: i.Type === 'Episode' ? (i.SeriesName ?? i.Name) : i.Name,
      subtitle:
        i.Type === 'Episode'
          ? `S${i.ParentIndexNumber ?? 0}·E${i.IndexNumber ?? 0} — ${i.Name}`
          : i.Type === 'Series' && i.ChildCount
            ? `${i.ChildCount} new`
            : i.Type === 'MusicAlbum'
              ? i.AlbumArtist
              : undefined,
      year: i.ProductionYear,
      added: i.DateCreated,
      rating: i.CommunityRating,
      ...artworkFor(i),
    }));
  });
}

interface JfActivity {
  Id: number;
  Name: string;
  ShortOverview?: string;
  Overview?: string;
  Type: string;
  Date: string;
  UserId?: string;
  Severity: 'Information' | 'Warning' | 'Error' | string;
}

export async function activity(ctx: JfCtx, limit = 25) {
  return cache.get(`jf:activity:${limit}`, 15_000, async () => {
    const res = await jf<{ Items: JfActivity[] }>('/System/ActivityLog/Entries', serverToken(ctx), ctx.deviceId, {
      limit,
      startIndex: 0,
    });
    return res.Items.map((a) => ({
      id: a.Id,
      name: a.Name,
      overview: a.ShortOverview ?? a.Overview,
      type: a.Type,
      date: a.Date,
      severity: a.Severity,
      userId: a.UserId,
    }));
  });
}

/** Daily playback counts derived from the server activity log. */
export async function playbackHistory(ctx: JfCtx, days = 14) {
  return cache.get(`jf:playhistory:${days}`, 5 * 60_000, async () => {
    const minDate = new Date(Date.now() - days * 86_400_000);
    minDate.setHours(0, 0, 0, 0);
    const res = await jf<{ Items: JfActivity[] }>('/System/ActivityLog/Entries', serverToken(ctx), ctx.deviceId, {
      minDate: minDate.toISOString(),
      limit: 2000,
    });
    const buckets = new Map<string, { date: string; plays: number; users: Set<string> }>();
    for (let i = 0; i < days; i++) {
      const d = new Date(minDate.getTime() + (i + 1) * 86_400_000);
      const key = d.toISOString().slice(0, 10);
      buckets.set(key, { date: key, plays: 0, users: new Set() });
    }
    for (const a of res.Items) {
      if (a.Type !== 'VideoPlayback' && a.Type !== 'AudioPlayback') continue;
      const key = a.Date.slice(0, 10);
      const b = buckets.get(key);
      if (!b) continue;
      b.plays++;
      if (a.UserId) b.users.add(a.UserId);
    }
    return [...buckets.values()].map((b) => ({ date: b.date, plays: b.plays, users: b.users.size }));
  });
}

/* ------------------------------------------------------------------ */
/* Image proxy                                                         */
/* ------------------------------------------------------------------ */

const ID_RE = /^[a-f0-9]{32}$|^[a-f0-9-]{36}$/i;
const IMAGE_TYPES = new Set(['Primary', 'Backdrop', 'Thumb', 'Logo', 'Banner', 'Art']);

export function isValidId(id: string) {
  return ID_RE.test(id);
}
export function isValidImageType(t: string) {
  return IMAGE_TYPES.has(t);
}

export async function image(
  ctx: JfCtx,
  kind: 'Items' | 'Users',
  id: string,
  type: string,
  opts: { tag?: string; maxWidth?: number; quality?: number },
) {
  return requestRaw(
    buildUrl(base(), `/${kind}/${id}/Images/${type}`, {
      tag: opts.tag,
      maxWidth: opts.maxWidth,
      quality: opts.quality ?? 90,
    }),
    { headers: { ...authHeader(ctx.token, ctx.deviceId), Accept: 'image/*' }, service: 'jellyfin' },
  );
}

/* ------------------------------------------------------------------ */
/* Session controls                                                    */
/* ------------------------------------------------------------------ */

export const SESSION_ID_RE = /^[\w-]{1,64}$/;
export type SessionCommand = 'pause' | 'unpause' | 'stop' | 'message';

/** Controls a playback session. Needs an administrator token. */
export async function controlSession(ctx: JfCtx, sessionId: string, command: SessionCommand, text?: string) {
  const token = serverToken(ctx);
  await sendSessionCommand(base(), authHeader(token, ctx.deviceId), sessionId, command, text);
  cache.delete('jf:sessions:');
}

function sendSessionCommand(url: string, headers: Record<string, string>, sessionId: string, command: SessionCommand, text?: string) {
  const path =
    command === 'message'
      ? `/Sessions/${sessionId}/Message`
      : `/Sessions/${sessionId}/Playing/${command === 'pause' ? 'Pause' : command === 'unpause' ? 'Unpause' : 'Stop'}`;
  return requestJson(buildUrl(url, path), {
    method: 'POST',
    headers,
    body: command === 'message' ? { Header: 'Message from the server admin', Text: text ?? '', TimeoutMs: 15_000 } : undefined,
    service: 'jellyfin',
  });
}

/* ------------------------------------------------------------------ */
/* Background access (no signed-in user)                               */
/* ------------------------------------------------------------------ */

/** Active streams via the server API key; undefined when no key is set. */
export async function serverNowPlaying() {
  const key = serverApiKey();
  if (!key || !resolve('jellyfin').settings.url) return undefined;
  const list = await jf<JfSession[]>('/Sessions', key, 'streamforge-server', { ActiveWithinSeconds: 960 });
  return list.filter((s) => s.NowPlayingItem).map(normaliseSession);
}

export const hasServerKey = () => !!serverApiKey();

/** Every Jellyfin user, via the server API key (for single sign-on). */
export async function serverUsers() {
  const key = serverApiKey();
  if (!key) throw new UpstreamError('Needs a Jellyfin API key', undefined, 'jellyfin');
  return jf<JfUser[]>('/Users', key, 'streamforge-server');
}

/** One Jellyfin user by id, via the server API key. */
export async function serverUser(id: string) {
  const key = serverApiKey();
  if (!key) throw new UpstreamError('Needs a Jellyfin API key', 401, 'jellyfin');
  return jf<JfUser>(`/Users/${id}`, key, 'streamforge-server');
}

/** Controls a session with the server API key (for background features). */
export async function controlSessionAsServer(sessionId: string, command: SessionCommand, text?: string) {
  const key = serverApiKey();
  if (!key) throw new UpstreamError('Needs a Jellyfin API key', undefined, 'jellyfin');
  await controlSession({ token: key, deviceId: 'streamforge-server', userId: '' }, sessionId, command, text);
}

/** Raw playback entries from the activity log, for stats without a recorder. */
export async function playbackEntries(ctx: JfCtx, since: Date) {
  return cache.get(`jf:playentries:${since.toISOString().slice(0, 13)}`, 5 * 60_000, async () => {
    const res = await jf<{ Items: JfActivity[] }>('/System/ActivityLog/Entries', serverToken(ctx), ctx.deviceId, {
      minDate: since.toISOString(),
      limit: 5000,
    });
    return res.Items.filter((a) => a.Type === 'VideoPlayback' || a.Type === 'AudioPlayback').map((a) => ({
      name: a.Name,
      date: a.Date,
      userId: a.UserId,
    }));
  });
}

/** An admin user, for item queries made with the server's API key (see `remoteAdminId`). */
async function serverAdminId(token: string): Promise<string | undefined> {
  if (!token) return undefined;
  return cache.get('jf:adminId', 60 * 60_000, async () => {
    const users = await jf<JfUser[]>('/Users', token, 'streamforge-server').catch(() => [] as JfUser[]);
    const live = users.filter((u) => !u.Policy?.IsDisabled);
    return (live.find((u) => u.Policy?.IsAdministrator) ?? live[0])?.Id;
  });
}

/** Every series and movie with its external ids, for cross-checking with Sonarr/Radarr. */
export async function libraryItems(ctx: JfCtx) {
  return cache.get(`jf:libitems:${ctx.userId}`, 10 * 60_000, async () => {
    // With only the API key and no user, Jellyfin can leave whole libraries out, so ask as an admin who sees everything.
    const userId = ctx.userId || (await serverAdminId(ctx.token));
    const res = await jf<{ Items: { Id: string; Name: string; Type: string; ProductionYear?: number; ProviderIds?: Record<string, string> }[] }>(
      '/Items',
      ctx.token,
      ctx.deviceId,
      { IncludeItemTypes: 'Series,Movie', Recursive: true, Fields: 'ProviderIds', UserId: userId || undefined, EnableImages: false },
    );
    return res.Items.map((i) => ({
      id: i.Id,
      name: i.Name,
      type: i.Type as 'Series' | 'Movie',
      year: i.ProductionYear,
      tvdb: i.ProviderIds?.Tvdb,
      tmdb: i.ProviderIds?.Tmdb,
      imdb: i.ProviderIds?.Imdb,
    }));
  });
}

/* ------------------------------------------------------------------ */
/* Extra servers (monitored with their own API key)                    */
/* ------------------------------------------------------------------ */

/**
 * What's needed to talk to an extra Jellyfin or Emby server. Emby shares
 * Jellyfin's API (Jellyfin began as a fork of it), so the same calls work
 * with Emby's URL prefix and token header.
 */
export interface JfServerTarget {
  id: string;
  name: string;
  url: string;
  apiKey: string;
  type?: 'jellyfin' | 'emby' | 'plex' | 'silo';
}

const REMOTE_DEVICE = 'streamforge-server';

/** Emby answers its API under `/emby`; Jellyfin at the root. */
export function remoteBase(srv: Pick<JfServerTarget, 'url' | 'type'>) {
  const url = srv.url.replace(/\/+$/, '');
  return srv.type === 'emby' && !/\/emby$/i.test(url) ? `${url}/emby` : url;
}

export function remoteHeaders(srv: Pick<JfServerTarget, 'apiKey' | 'type'>): Record<string, string> {
  if (srv.type !== 'emby') return authHeader(srv.apiKey, REMOTE_DEVICE);
  // Emby reads the client description and token from its own headers.
  return { 'X-Emby-Authorization': authHeader(undefined, REMOTE_DEVICE).Authorization, 'X-Emby-Token': srv.apiKey };
}

/** Item queries that can quietly skip libraries when made with an API key and no user. */
const USER_SCOPED = new Set(['/Items', '/Items/Counts']);

export async function remote<T>(srv: JfServerTarget, path: string, query?: Record<string, string | number | boolean | undefined>): Promise<T> {
  if (USER_SCOPED.has(path) && !query?.userId && !query?.UserId) {
    const userId = await remoteAdminId(srv);
    if (userId) query = { ...query, userId };
  }
  return requestJson<T>(buildUrl(remoteBase(srv), path, query), { headers: remoteHeaders(srv), service: 'jellyfin' });
}

/**
 * Checks an Emby server, the way `probe` checks Jellyfin. Emby's public info
 * has no ProductName; Jellyfin's says "Jellyfin Server", which tells them apart.
 */
export async function embyProbe(target: { url: string; apiKey?: string }): Promise<HealthProbe> {
  const t = { url: target.url, apiKey: target.apiKey ?? '', type: 'emby' as const };
  const info = await requestJson<JfPublicInfo>(buildUrl(remoteBase(t), '/System/Info/Public'), { service: 'jellyfin' });
  if (!info?.Version || !info.ServerName) throw new UpstreamError('This does not look like an Emby server', undefined, 'jellyfin');
  if (info.ProductName?.toLowerCase().includes('jellyfin')) {
    throw new UpstreamError('This is a Jellyfin server. Add it as Jellyfin instead.', undefined, 'jellyfin');
  }
  const result: HealthProbe = { version: info.Version, issues: [], meta: { server: info.ServerName } };
  if (target.apiKey) {
    const sys = await requestJson<JfSystemInfo>(buildUrl(remoteBase(t), '/System/Info'), { headers: remoteHeaders(t), service: 'jellyfin' });
    if (sys.HasPendingRestart) result.issues.push({ level: 'warning', message: 'Server restart pending', source: 'System' });
    if (sys.HasUpdateAvailable) result.issues.push({ level: 'info', message: 'An update is available', source: 'System' });
    if (sys.IsShuttingDown) result.issues.push({ level: 'error', message: 'Server is shutting down', source: 'System' });
    result.meta = { ...result.meta, os: sys.OperatingSystemDisplayName ?? sys.OperatingSystem };
  }
  return result;
}

/** Ids on extra servers: Jellyfin's GUIDs, or Emby's numeric ids. */
export function isValidRemoteId(id: string) {
  return ID_RE.test(id) || /^\d{1,12}$/.test(id);
}

/** Points every artwork reference at the server it lives on. */
function onServer<T extends Record<string, unknown>>(obj: T, server: string): T {
  const out: Record<string, unknown> = { ...obj };
  for (const [k, v] of Object.entries(out)) {
    if (v && typeof v === 'object' && 'itemId' in v && 'type' in v) out[k] = { ...(v as ArtworkRef), server };
  }
  return out as T;
}

/** Active streams on an extra server, tagged with where they're playing. */
export async function remoteNowPlaying(srv: JfServerTarget) {
  const list = await cache.get(`jfx:${srv.id}:sessions`, 2_000, () =>
    remote<JfSession[]>(srv, '/Sessions', { ActiveWithinSeconds: 960 }),
  );
  return list
    .filter((s) => s.NowPlayingItem)
    .map(normaliseSession)
    .map((s) => ({
      ...s,
      item: onServer(s.item, srv.id),
      server: srv.id,
      serverName: srv.name,
      serverType: srv.type ?? 'jellyfin',
    }));
}

/** The same shape as `overview`, for an extra server. */
export async function remoteOverview(srv: JfServerTarget) {
  const p = `jfx:${srv.id}:`;
  const [info, counts, folders, users, sessionList] = await Promise.all([
    cache.get(`${p}sysinfo`, 30_000, () => remote<JfSystemInfo>(srv, '/System/Info')),
    cache.get(`${p}counts`, 60_000, () => remote<JfCounts>(srv, '/Items/Counts')),
    cache.get(`${p}libraries`, 5 * 60_000, async () => {
      const list = await remote<JfVirtualFolder[]>(srv, '/Library/VirtualFolders');
      return Promise.all(
        list.map(async (f) => {
          const types = f.CollectionType ? COLLECTION_ITEM_TYPES[f.CollectionType] : undefined;
          const count = await remote<{ TotalRecordCount: number }>(srv, '/Items', {
            ParentId: f.ItemId,
            Recursive: true,
            Limit: 0,
            IncludeItemTypes: types,
          }).catch(() => undefined);
          return {
            id: f.ItemId,
            name: f.Name,
            type: f.CollectionType ?? 'mixed',
            locations: f.Locations,
            itemCount: count?.TotalRecordCount,
            refreshing: f.RefreshStatus === 'Active',
            refreshProgress: f.RefreshProgress,
            image: { itemId: f.ItemId, type: 'Primary' as const, server: srv.id },
          };
        }),
      );
    }),
    cache.get(`${p}users`, 60_000, () => remote<JfUser[]>(srv, '/Users')),
    cache.get(`${p}sessions`, 2_000, () => remote<JfSession[]>(srv, '/Sessions', { ActiveWithinSeconds: 960 })),
  ]);

  const dayAgo = Date.now() - 86_400_000;
  const streams = sessionList.filter((s) => s.NowPlayingItem);
  const active = users.filter((u) => !u.Policy?.IsDisabled);
  return {
    server: {
      id: srv.id,
      name: info.ServerName,
      version: info.Version,
      os: info.OperatingSystemDisplayName ?? info.OperatingSystem,
      architecture: info.SystemArchitecture,
      hasUpdateAvailable: !!info.HasUpdateAvailable,
      hasPendingRestart: !!info.HasPendingRestart,
    },
    counts: {
      movies: counts.MovieCount,
      series: counts.SeriesCount,
      episodes: counts.EpisodeCount,
      albums: counts.AlbumCount,
      songs: counts.SongCount,
      artists: counts.ArtistCount,
      books: counts.BookCount,
      musicVideos: counts.MusicVideoCount,
      collections: counts.BoxSetCount,
    },
    libraries: folders,
    users: {
      total: active.length,
      active24h: users.filter((u) => u.LastActivityDate && Date.parse(u.LastActivityDate) > dayAgo).length,
      list: active
        .map((u) => ({ id: u.Id, name: u.Name, imageTag: u.PrimaryImageTag, isAdmin: !!u.Policy?.IsAdministrator, lastActivity: u.LastActivityDate }))
        .sort((a, b) => (b.lastActivity ?? '').localeCompare(a.lastActivity ?? '')),
    },
    sessions: {
      active: sessionList.length,
      streams: streams.length,
      transcoding: streams.filter((s) => s.PlayState?.PlayMethod === 'Transcode').length,
      directPlay: streams.filter((s) => s.PlayState?.PlayMethod !== 'Transcode').length,
    },
  };
}

/** Newest movies and episodes on an extra server (there's no user to ask for "latest"). */
export async function remoteLatest(srv: JfServerTarget, limit = 20) {
  return cache.get(`jfx:${srv.id}:latest:${limit}`, 60_000, async () => {
    const res = await remote<{ Items: JfItem[] }>(srv, '/Items', {
      Recursive: true,
      IncludeItemTypes: 'Movie,Episode,MusicAlbum',
      SortBy: 'DateCreated',
      SortOrder: 'Descending',
      Limit: limit,
      Fields: 'PrimaryImageAspectRatio,ProductionYear,DateCreated,Overview,Genres,CommunityRating',
      EnableImageTypes: 'Primary,Backdrop,Thumb',
      ImageTypeLimit: 1,
    });
    return res.Items.map((i) =>
      onServer(
        {
          id: i.Id,
          type: i.Type,
          title: i.Type === 'Episode' ? (i.SeriesName ?? i.Name) : i.Name,
          subtitle:
            i.Type === 'Episode' ? `S${i.ParentIndexNumber ?? 0}·E${i.IndexNumber ?? 0} — ${i.Name}` : i.Type === 'MusicAlbum' ? i.AlbumArtist : undefined,
          year: i.ProductionYear,
          added: i.DateCreated,
          rating: i.CommunityRating,
          ...artworkFor(i),
        },
        srv.id,
      ),
    );
  });
}

export async function remoteActivity(srv: JfServerTarget, limit = 25) {
  return cache.get(`jfx:${srv.id}:activity:${limit}`, 15_000, async () => {
    const res = await remote<{ Items: JfActivity[] }>(srv, '/System/ActivityLog/Entries', { limit, startIndex: 0 });
    return res.Items.map((a) => ({
      id: a.Id,
      name: a.Name,
      overview: a.ShortOverview ?? a.Overview,
      type: a.Type,
      date: a.Date,
      severity: a.Severity,
      userId: a.UserId,
    }));
  });
}

export function remoteImage(
  srv: JfServerTarget,
  kind: 'Items' | 'Users',
  id: string,
  type: string,
  opts: { tag?: string; maxWidth?: number; quality?: number },
) {
  return requestRaw(buildUrl(remoteBase(srv), `/${kind}/${id}/Images/${type}`, { tag: opts.tag, maxWidth: opts.maxWidth, quality: opts.quality ?? 90 }), {
    headers: { ...remoteHeaders(srv), Accept: 'image/*' },
    service: 'jellyfin',
  });
}

export async function controlRemoteSession(srv: JfServerTarget, sessionId: string, command: SessionCommand, text?: string) {
  await sendSessionCommand(remoteBase(srv), remoteHeaders(srv), sessionId, command, text);
  cache.delete(`jfx:${srv.id}:sessions`);
}

/* ------------------------------------------------------------------ */
/* A main Emby server (people sign in with Emby)                       */
/* ------------------------------------------------------------------ */

/** Every series and movie with its external ids, like `libraryItems`, via the server's API key. */
/**
 * An admin user on another server. Item queries made with only an API key and
 * no user can skip whole libraries (Jellyfin 12 returns a partial,
 * collection-heavy list), so `remote` runs them as an admin who sees everything.
 */
async function remoteAdminId(srv: JfServerTarget): Promise<string | undefined> {
  return cache.get(`jfx:${srv.id}:adminId`, 60 * 60_000, async () => {
    const users = await remote<JfUser[]>(srv, '/Users').catch(() => [] as JfUser[]);
    const live = users.filter((u) => !u.Policy?.IsDisabled);
    return (live.find((u) => u.Policy?.IsAdministrator) ?? live[0])?.Id;
  });
}

export async function remoteLibraryItems(srv: JfServerTarget) {
  return cache.get(`jfx:${srv.id}:libitems`, 10 * 60_000, async () => {
    const res = await remote<{ Items: { Id: string; Name: string; Type: string; ProductionYear?: number; ProviderIds?: Record<string, string> }[] }>(srv, '/Items', {
      IncludeItemTypes: 'Series,Movie',
      Recursive: true,
      Fields: 'ProviderIds',
      EnableImages: false,
    });
    return res.Items.map((i) => ({
      id: i.Id,
      name: i.Name,
      type: i.Type as 'Series' | 'Movie',
      year: i.ProductionYear,
      tvdb: i.ProviderIds?.Tvdb,
      tmdb: i.ProviderIds?.Tmdb,
      imdb: i.ProviderIds?.Imdb,
    }));
  });
}

/** Playback entries from the server's activity log since a time. */
export async function remotePlaybackEntries(srv: JfServerTarget, since: Date) {
  return cache.get(`jfx:${srv.id}:playentries:${since.toISOString().slice(0, 13)}`, 5 * 60_000, async () => {
    const res = await remote<{ Items: JfActivity[] }>(srv, '/System/ActivityLog/Entries', { minDate: since.toISOString(), limit: 5000 });
    return res.Items.filter((a) => a.Type === 'VideoPlayback' || a.Type === 'AudioPlayback').map((a) => ({ name: a.Name, date: a.Date, userId: a.UserId }));
  });
}

/** Plays per day, like `playbackHistory`. */
export async function remotePlaybackHistory(srv: JfServerTarget, days = 14) {
  const minDate = new Date(Date.now() - days * 86_400_000);
  minDate.setHours(0, 0, 0, 0);
  const entries = await remotePlaybackEntries(srv, minDate);
  const buckets = new Map<string, { date: string; plays: number; users: Set<string> }>();
  for (let i = 0; i < days; i++) {
    const key = new Date(minDate.getTime() + (i + 1) * 86_400_000).toISOString().slice(0, 10);
    buckets.set(key, { date: key, plays: 0, users: new Set() });
  }
  for (const e of entries) {
    const b = buckets.get(e.date.slice(0, 10));
    if (!b) continue;
    b.plays++;
    if (e.userId) b.users.add(e.userId);
  }
  return [...buckets.values()].map((b) => ({ date: b.date, plays: b.plays, users: b.users.size }));
}

/** Scans one library (or all of them) on a Jellyfin or Emby server, via its API key. */
export async function remoteScan(srv: JfServerTarget, library?: string, full = false) {
  if (library && !isValidRemoteId(library)) throw new UpstreamError('Unknown library', 400, 'jellyfin');
  const path = library ? `/Items/${library}/Refresh` : '/Library/Refresh';
  const query = library
    ? { Recursive: true, MetadataRefreshMode: full ? 'FullRefresh' : 'Default', ImageRefreshMode: full ? 'FullRefresh' : 'Default', ReplaceAllMetadata: full, ReplaceAllImages: false }
    : undefined;
  await requestJson(buildUrl(remoteBase(srv), path, query), { method: 'POST', headers: remoteHeaders(srv), service: 'jellyfin' });
  cache.delete(`jfx:${srv.id}:libraries`);
}

interface EmbyAuthResult {
  User: JfUser;
  AccessToken: string;
  ServerId?: string;
}

/** Signs a user in to an Emby server with their name and password. */
export async function embyAuthenticate(url: string, username: string, password: string, deviceId: string) {
  const t = { url, type: 'emby' as const };
  try {
    return await requestJson<EmbyAuthResult>(buildUrl(remoteBase(t), '/Users/AuthenticateByName'), {
      method: 'POST',
      headers: { 'X-Emby-Authorization': authHeader(undefined, deviceId).Authorization },
      body: { Username: username, Pw: password },
      service: 'jellyfin',
    });
  } catch (err) {
    if (err instanceof UpstreamError && err.status === 401) throw new UpstreamError('Invalid username or password', 401, 'jellyfin');
    throw err;
  }
}

/** One Emby user, read with that user's own token (to re-check a sign-in). */
export function embyUser(url: string, token: string, userId: string) {
  return remote<JfUser>({ id: 'emby-main', name: '', url, apiKey: token, type: 'emby' }, `/Users/${userId}`);
}

export async function embyLogout(url: string, token: string) {
  const t = { url, apiKey: token, type: 'emby' as const };
  await requestJson(buildUrl(remoteBase(t), '/Sessions/Logout'), { method: 'POST', headers: remoteHeaders(t), service: 'jellyfin' }).catch(() => undefined);
}

/**
 * Creates an API key named "StreamForge" with an administrator's token, so
 * background features (alerts, stats, Now Playing) work without anyone signed in.
 */
export async function embyCreateApiKey(url: string, adminToken: string) {
  const t = { id: 'emby-setup', name: '', url, apiKey: adminToken, type: 'emby' as const };
  await requestJson(buildUrl(remoteBase(t), '/Auth/Keys', { App: 'StreamForge' }), { method: 'POST', headers: remoteHeaders(t), service: 'jellyfin' });
  const keys = await remote<{ Items?: { AccessToken: string; AppName?: string; DateCreated?: string }[] }>(t, '/Auth/Keys');
  const ours = (keys.Items ?? []).filter((k) => k.AppName === 'StreamForge').sort((a, b) => (b.DateCreated ?? '').localeCompare(a.DateCreated ?? ''));
  if (!ours[0]?.AccessToken) throw new UpstreamError('Emby didn’t return the new API key', undefined, 'jellyfin');
  return ours[0].AccessToken;
}

/* ------------------------------------------------------------------ */
/* Collections (BoxSets) on a Jellyfin or Emby server                  */
/* ------------------------------------------------------------------ */

/** Movie and TV libraries, for picking where a collection goes. */
export async function remoteMovieAndShowLibraries(srv: JfServerTarget) {
  const list = await remote<JfVirtualFolder[]>(srv, '/Library/VirtualFolders');
  return list
    .filter((f) => f.CollectionType === 'movies' || f.CollectionType === 'tvshows')
    .map((f) => ({ id: f.ItemId, name: f.Name, kind: (f.CollectionType === 'movies' ? 'movie' : 'show') as 'movie' | 'show' }));
}

/** Every collection (BoxSet) on the server; Jellyfin and Emby keep them outside any one library. */
export async function remoteCollections(srv: JfServerTarget) {
  const res = await remote<{ Items: (JfItem & { ChildCount?: number })[] }>(srv, '/Items', { IncludeItemTypes: 'BoxSet', Recursive: true, Fields: 'ChildCount', Limit: 500 });
  return res.Items.map((c) => ({
    id: c.Id,
    name: c.Name,
    count: c.ChildCount ?? 0,
    poster: c.ImageTags?.Primary ? { itemId: c.Id, type: 'Primary' as const, tag: c.ImageTags.Primary, server: srv.id } : undefined,
  }));
}

/** The titles in a collection, with their TMDB/TVDB/IMDb ids. */
export async function remoteCollectionItems(srv: JfServerTarget, collectionId: string) {
  const res = await remote<{ Items: (JfItem & { ProviderIds?: Record<string, string> })[] }>(srv, '/Items', { ParentId: collectionId, Fields: 'ProviderIds,ProductionYear', Limit: 1000 });
  return res.Items.map((i) => ({
    id: i.Id,
    title: i.Name,
    year: i.ProductionYear,
    tmdb: i.ProviderIds?.Tmdb,
    tvdb: i.ProviderIds?.Tvdb,
    poster: i.ImageTags?.Primary ? { itemId: i.Id, type: 'Primary' as const, tag: i.ImageTags.Primary, server: srv.id } : undefined,
  }));
}

/** Library folders on an Emby (or extra Jellyfin) server, for measuring their disks. */
export async function remoteLibraryFolders(srv: JfServerTarget) {
  const list = await remote<JfVirtualFolder[]>(srv, '/Library/VirtualFolders');
  return list.flatMap((f) => (f.Locations ?? []).map((p) => ({ library: f.Name, path: p })));
}

/** Library folders on the Jellyfin server, via the server API key. */
export async function serverLibraryFolders() {
  const key = serverApiKey();
  if (!key) return [];
  const list = await jf<JfVirtualFolder[]>('/Library/VirtualFolders', key, 'streamforge-server');
  return list.flatMap((f) => (f.Locations ?? []).map((p) => ({ library: f.Name, path: p })));
}
