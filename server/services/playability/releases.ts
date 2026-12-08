import { householdDevices, normCodec, predict, type DeviceProfile, type FileFeatures, type Verdict } from './profile.js';

/*
 * Release names read for what they say about the file, and scored against
 * household devices. Pure, so the demo can use it too.
 */

const SEVERITY: Record<Verdict, number> = { direct: 0, remux: 1, audio: 2, video: 3 };

/** What a release name says about the file, as far as it says anything. */
export function releaseFeatures(name: string, resolution?: number): FileFeatures {
  const n = ` ${name.replace(/[._\-[\]()]+/g, ' ').toLowerCase()} `;
  const has = (re: RegExp) => re.test(n);
  const f: FileFeatures = {};

  if (has(/ (2160p|4k|uhd) /)) f.res = '4K';
  else if (has(/ 1080[pi] /)) f.res = '1080p';
  else if (has(/ 720p /)) f.res = '720p';
  else if (has(/ (480p|576p|sd|dvdrip) /)) f.res = 'SD';
  else if (resolution) f.res = resolution >= 2000 ? '4K' : resolution >= 1000 ? '1080p' : resolution >= 700 ? '720p' : 'SD';

  if (has(/ (x ?265|h ?265|hevc) /)) f.vcodec = 'hevc';
  else if (has(/ (x ?264|h ?264|avc) /)) f.vcodec = 'h264';
  else if (has(/ av1 /)) f.vcodec = 'av1';
  else if (has(/ vc ?1 /)) f.vcodec = 'vc1';
  else if (has(/ mpeg ?2 /)) f.vcodec = 'mpeg2video';
  else if (has(/ (xvid|divx) /)) f.vcodec = 'mpeg4';

  const dv = has(/ (dv|dovi|dolby ?vision) /);
  const hdr10p = has(/ (hdr10 ?plus|hdr10\+|hdr10p) /) || /hdr10\+/i.test(name);
  const hdr = hdr10p || has(/ (hdr|hdr10) /);
  if (dv) f.range = hdr ? 'DOVIWithHDR10' : 'DOVI';
  else if (hdr10p) f.range = 'HDR10Plus';
  else if (hdr) f.range = 'HDR10';
  else if (has(/ hlg /)) f.range = 'HLG';
  else if (f.vcodec) f.range = 'SDR';

  if (has(/ (10 ?bit|hi10p?) /) || (f.range && f.range !== 'SDR')) f.bitdepth = 10;

  if (has(/ truehd\d? /)) f.acodec = 'truehd';
  else if (has(/ (dts ?hd|dts ?x|dts ?ma|dts) /)) f.acodec = 'dts';
  else if (has(/ (ddp|dd\+|e ?ac ?3|eac3) /) || /dd\+|ddp/i.test(name)) f.acodec = 'eac3';
  else if (has(/ atmos /)) f.acodec = 'eac3';
  else if (has(/ (dd\d?|ac3|dolby digital) /)) f.acodec = 'ac3';
  else if (has(/ aac\d? /)) f.acodec = 'aac';
  else if (has(/ flac\d? /)) f.acodec = 'flac';
  else if (has(/ opus\d? /)) f.acodec = 'opus';

  const ch = name.match(/(?:^|[^\d])([1-7])[. ]([01])(?:[^\d]|$)/);
  if (ch && f.acodec) f.channels = Number(ch[1]) + Number(ch[2]);

  if (has(/ mp4 /)) f.container = 'mp4';
  else if (has(/ (mkv|remux) /)) f.container = 'mkv';
  if (f.acodec) f.acodec = normCodec(f.acodec);
  return f;
}

export interface ArrRelease {
  guid: string;
  indexerId: number;
  indexer?: string;
  title: string;
  size?: number;
  seeders?: number;
  leechers?: number;
  protocol?: 'torrent' | 'usenet' | string;
  age?: number;
  ageHours?: number;
  rejected?: boolean;
  rejections?: string[];
  customFormatScore?: number;
  quality?: { quality?: { name?: string; resolution?: number } };
}

export interface ScoredRelease {
  guid: string;
  indexerId: number;
  title: string;
  indexer?: string;
  size?: number;
  seeders?: number;
  protocol?: string;
  quality?: string;
  ageDays?: number;
  rejected: boolean;
  rejections: string[];
  /** The worst way it plays on any household device. */
  verdict: Verdict;
  /** How many household devices play it without converting the video or audio. */
  direct: number;
  devices: { key: string; verdict: Verdict; problems: string[] }[];
}

/** Every release checked against every household device, the best for them first. */
export function scoreReleases(releases: ArrRelease[], profiles: DeviceProfile[]): ScoredRelease[] {
  const devices = householdDevices(profiles);
  return releases
    .map((r) => {
      const features = releaseFeatures(r.title, r.quality?.quality?.resolution);
      const per = devices.map((d) => {
        const p = predict(d, features);
        return { key: d.key, verdict: p.verdict, problems: p.problems.map((x) => x.text) };
      });
      const verdict = per.reduce<Verdict>((w, d) => (SEVERITY[d.verdict] > SEVERITY[w] ? d.verdict : w), 'direct');
      return {
        guid: r.guid,
        indexerId: r.indexerId,
        title: r.title,
        indexer: r.indexer,
        size: r.size,
        seeders: r.seeders,
        protocol: r.protocol,
        quality: r.quality?.quality?.name,
        ageDays: r.age,
        rejected: !!r.rejected,
        rejections: r.rejections ?? [],
        verdict,
        direct: per.filter((d) => SEVERITY[d.verdict] <= 1).length,
        devices: per,
        score: r.customFormatScore ?? 0,
      };
    })
    .sort(
      (a, b) =>
        SEVERITY[a.verdict] - SEVERITY[b.verdict] ||
        b.direct - a.direct ||
        Number(a.rejected) - Number(b.rejected) ||
        b.score - a.score ||
        (b.seeders ?? 0) - (a.seeders ?? 0),
    )
    .map(({ score: _score, ...r }) => r);
}
