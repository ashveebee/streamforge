import { db } from '../../lib/db.js';
import { cache } from '../../lib/cache.js';
import type * as jellyfin from '../jellyfin.js';
import { mainPlex } from '../mainServer.js';
import { buildProfiles, deviceKey, guessReasons, householdDevices, normCodec, normContainer, normRange, resBucket, type DeviceProfile, type FileFeatures, type Method, type Observation } from './profile.js';
import { libraryReport, statusOf, titleReport } from './report.js';
import { canReadLibrary, librarySource, PlayabilityError, plexSource, readLibrary, readTitle, sourceId } from './sources.js';

export { PlayabilityError };

/*
 * Device playability: recording plays and checking the library.
 *
 * The buffering recorder already asks the media server for every stream
 * every 15 seconds; it hands each sample here. One row per play keeps the
 * file's formats, the tracks in use and how the server delivered it, merged
 * over the play (a play that ever converted counts as converted, with every
 * reason the server gave). Plays are kept for a year.
 *
 * Jellyfin and Emby say why they convert. Plex doesn't, and while it
 * converts it describes the converted stream rather than the file, so for
 * Plex the file's formats are read from the library and the reason worked
 * out from what changed (see guessReasons).
 */

const KEEP_MS = 365 * 86_400_000;

type Stream = jellyfin.NowPlaying;

const RANK: Record<Method, number> = { DirectPlay: 0, DirectStream: 1, Transcode: 2 };
const active = new Map<string, { id: string; obs: Observation; title: string; itemId: string; json: string }>();
const upsert = db.prepare(
  `INSERT INTO device_plays (id, device_key, item_id, title, at, data) VALUES (?, ?, ?, ?, ?, ?)
   ON CONFLICT(id) DO UPDATE SET data = excluded.data`,
);

function featuresOf(s: Stream): FileFeatures {
  const m = s.media;
  return {
    container: normContainer(m.container),
    vcodec: normCodec(m.video?.codec),
    range: m.video ? normRange(m.video.range) : undefined,
    bitdepth: m.video?.bitDepth,
    res: resBucket(m.video?.width, m.video?.height),
    acodec: normCodec(m.audio?.codec),
    channels: m.audio?.channels,
    sub: normCodec(m.subtitle?.codec),
    bitrate: m.bitrate,
  };
}

/** Reasons worked out for Plex streams, which give none. */
let guessed = new WeakMap<Stream, string[]>();

/**
 * Plex streams, corrected: the file's own formats in place of the converted
 * stream's, and a reason for each conversion. Other servers pass through.
 */
async function withSources(streams: Stream[]) {
  const srv = mainPlex();
  guessed = new WeakMap();
  if (!srv) return streams;
  return Promise.all(
    streams.map(async (s) => {
      if (s.item.mediaType === 'Audio') return s;
      const src = await plexSource(srv, s.item.id, s.media.sourceId).catch(() => undefined);
      if (!src) return s;
      const out: Stream = {
        ...s,
        media: {
          ...s.media,
          container: src.container,
          bitrate: src.bitrate,
          video: { codec: src.vcodec, range: src.range, bitDepth: src.bitdepth, width: src.width, height: src.height },
          // The track in use is the session's; the file's default stands in when it doesn't say.
          audio: s.transcode && !s.transcode.isAudioDirect ? { codec: src.acodec, channels: src.channels } : (s.media.audio ?? { codec: src.acodec, channels: src.channels }),
        },
      };
      if (s.transcode) {
        guessed.set(
          out,
          guessReasons(src, {
            method: s.state.playMethod as Method,
            videoDirect: s.transcode.isVideoDirect,
            audioDirect: s.transcode.isAudioDirect,
            outCodec: s.transcode.videoCodec,
            outHeight: s.transcode.height,
            subtitleBurn: s.transcode.subtitleBurn,
          }),
        );
      }
      return out;
    }),
  );
}

/** Records one sample of the active streams, reading what Plex leaves out first. */
export async function observe(streams: Stream[]) {
  observeStreams(await withSources(streams));
}

/** Folds one sample of the active streams into the plays on record. */
export function observeStreams(streams: Stream[]) {
  const now = Date.now();
  const seen = new Set<string>();
  for (const s of streams) {
    if (s.item.mediaType === 'Audio' || !s.device) continue;
    const key = `${s.sessionId}:${s.item.id}`;
    seen.add(key);
    const method = s.state.playMethod as Method;
    // Jellyfin sometimes reports a transcode a moment before its details:
    // wait for them rather than record a play that proves nothing.
    if (method !== 'DirectPlay' && !s.transcode) continue;
    const videoDirect = method === 'DirectPlay' || !!s.transcode?.isVideoDirect;
    const audioDirect = method === 'DirectPlay' || !!s.transcode?.isAudioDirect;
    const media = featuresOf(s);
    const reasons = s.transcode?.reasons.length ? s.transcode.reasons : (guessed.get(s) ?? []);
    let cur = active.get(key);
    if (!cur) {
      const obs: Observation = { device: s.device, client: s.client, at: now, media, method, videoDirect, audioDirect, reasons };
      cur = { id: `${key}:${now}`, obs, title: s.item.seriesName ? `${s.item.seriesName} · ${s.item.title}` : s.item.title, itemId: s.item.id, json: '' };
      active.set(key, cur);
    } else {
      const o = cur.obs;
      if (RANK[method] > RANK[o.method]) o.method = method;
      o.videoDirect &&= videoDirect;
      o.audioDirect &&= audioDirect;
      o.reasons = [...new Set([...o.reasons, ...reasons])];
      // Keep a subtitle once one was turned on: it is part of what this play proves.
      o.media = { ...media, sub: media.sub ?? o.media.sub };
    }
    const json = JSON.stringify(cur.obs);
    if (json !== cur.json) {
      cur.json = json;
      upsert.run(cur.id, deviceKey(cur.obs.device, cur.obs.client), cur.itemId, cur.title, cur.obs.at, json);
      profilesCache = undefined;
    }
  }
  for (const k of active.keys()) if (!seen.has(k)) active.delete(k);
}

export function prunePlays() {
  db.prepare('DELETE FROM device_plays WHERE at < ?').run(Date.now() - KEEP_MS);
}

/* -------------------------------- profiles -------------------------------- */

let profilesCache: { at: number; profiles: DeviceProfile[] } | undefined;

export function deviceProfiles() {
  if (profilesCache && Date.now() - profilesCache.at < 60_000) return profilesCache.profiles;
  const rows = db.prepare('SELECT data FROM device_plays WHERE at >= ?').all(Date.now() - KEEP_MS) as { data: string }[];
  const obs: Observation[] = [];
  for (const r of rows) {
    try {
      obs.push(JSON.parse(r.data) as Observation);
    } catch {
      /* skip a damaged row */
    }
  }
  const profiles = buildProfiles(obs);
  profilesCache = { at: Date.now(), profiles };
  return profiles;
}

/* --------------------------------- library --------------------------------- */

/** Every movie and episode file on the media server, re-read at most every 6 hours. */
export function libraryFiles() {
  const source = librarySource();
  return cache.get(`playability:library:${sourceId(source)}`, 6 * 3600_000, async () => ({ files: await readLibrary(source), at: Date.now() }));
}

/* --------------------------------- answers --------------------------------- */

export function playabilityStatus() {
  return statusOf(deviceProfiles(), canReadLibrary());
}

export async function deviceReport(key: string) {
  const profile = deviceProfiles().find((p) => p.key === key);
  if (!profile) throw new PlayabilityError('StreamForge hasn’t seen this device play anything');
  const { files, at } = await libraryFiles();
  return libraryReport(profile, files, at);
}

export async function titlePlayability(itemId: string) {
  const source = librarySource();
  const profiles = deviceProfiles();
  if (!householdDevices(profiles).length) return titleReport(profiles, []);
  return titleReport(profiles, await readTitle(source, itemId));
}
