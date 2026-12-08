import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { releaseFeatures, scoreReleases } from '../server/services/playability/releases.js';
import type { Capability, DeviceProfile } from '../server/services/playability/profile.js';

describe('releaseFeatures', () => {
  test('a 4K Dolby Vision WEB-DL', () => {
    assert.deepEqual(releaseFeatures('Movie.2024.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-GRP'), {
      res: '4K', vcodec: 'hevc', range: 'DOVIWithHDR10', bitdepth: 10, acodec: 'eac3', channels: 6,
    });
  });
  test('a 1080p x264 BluRay with DTS', () => {
    assert.deepEqual(releaseFeatures('Movie 2010 1080p BluRay DTS 5.1 x264-GRP'), { res: '1080p', vcodec: 'h264', range: 'SDR', acodec: 'dts', channels: 6 });
  });
  test('a remux with TrueHD 7.1 is an mkv', () => {
    const f = releaseFeatures('Movie.2019.UHD.BluRay.2160p.TrueHD.Atmos.7.1.HEVC.REMUX-GRP');
    assert.equal(f.acodec, 'truehd');
    assert.equal(f.channels, 8);
    assert.equal(f.container, 'mkv');
    assert.equal(f.range, 'SDR');
  });
  test('falls back to Radarr’s resolution and says nothing it can’t tell', () => {
    assert.deepEqual(releaseFeatures('Some Movie 2001', 720), { res: '720p' });
  });
  test('HDR10+ and plain AAC', () => {
    const f = releaseFeatures('Show.2023.2160p.AMZN.WEB-DL.AAC2.0.HDR10+.HEVC-GRP');
    assert.equal(f.range, 'HDR10Plus');
    assert.equal(f.acodec, 'aac');
    assert.equal(f.channels, 2);
  });
});

const cap = (kind: Capability['kind'], value: string, status: 'yes' | 'no'): Capability => ({ kind, value, label: value, status, ok: status === 'yes' ? 3 : 0, bad: status === 'no' ? 3 : 0, lastAt: Date.now() });
const tv: DeviceProfile = {
  key: '|TV', device: 'TV', plays: 10, lastSeen: Date.now(), direct: 5, converted: 5, bitrateLimited: 0,
  capabilities: [cap('vcodec', 'hevc', 'yes'), cap('vcodec', 'h264', 'yes'), cap('range', 'DOVI', 'no'), cap('range', 'DOVIWithHDR10', 'no'), cap('range', 'HDR10', 'yes'), cap('acodec', 'truehd', 'no'), cap('acodec', 'eac3', 'yes')],
};
const rel = (title: string, over = {}) => ({ guid: title, indexerId: 1, title, ...over });

describe('scoreReleases', () => {
  test('the release that plays everywhere comes first; rejected ones sink among equals', () => {
    const out = scoreReleases(
      [rel('M.2160p.DV.HEVC.TrueHD-A'), rel('M.2160p.HDR.HEVC.DDP5.1-B', { rejected: true, rejections: ['Not wanted'] }), rel('M.2160p.HDR.HEVC.DDP5.1-C'), rel('M.2160p.HDR.HEVC.TrueHD-D')],
      [tv],
    );
    assert.deepEqual(out.map((r) => r.title), ['M.2160p.HDR.HEVC.DDP5.1-C', 'M.2160p.HDR.HEVC.DDP5.1-B', 'M.2160p.HDR.HEVC.TrueHD-D', 'M.2160p.DV.HEVC.TrueHD-A']);
    assert.equal(out[0]!.verdict, 'direct');
    assert.equal(out[2]!.verdict, 'audio');
    assert.equal(out[3]!.verdict, 'video');
    assert.deepEqual(out[3]!.devices[0]!.problems.length, 2);
  });
  test('devices seen rarely don’t count', () => {
    const out = scoreReleases([rel('M.2160p.DV.HEVC-A')], [{ ...tv, plays: 1 }]);
    assert.equal(out[0]!.verdict, 'direct');
    assert.deepEqual(out[0]!.devices, []);
  });
});
