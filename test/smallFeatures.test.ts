import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import express from 'express';
import { exposition, metricsRouter, newMetricsToken, setMetrics } from '../server/services/metrics.js';
import { matchSeries, nextSeason } from '../server/services/prefetch.js';
import { extraDays, whatIf, type MediaFileSize } from '../server/services/whatIfMath.js';

/* pre-fetch */
const past = '2020-01-01T00:00:00Z';
const ep = (seasonNumber: number, episodeNumber: number, hasFile: boolean, airDateUtc = past) => ({ id: seasonNumber * 100 + episodeNumber, seasonNumber, episodeNumber, hasFile, monitored: true, airDateUtc });
const show = [ep(1, 1, true), ep(1, 2, true), ep(1, 3, true), ep(2, 1, false), ep(2, 2, false, '2999-01-01T00:00:00Z')];

test('the next season is wanted near the end of this one, only what has aired', () => {
  assert.equal(nextSeason(show, { season: 1, episode: 1 }, 1), undefined);
  const n = nextSeason(show, { season: 1, episode: 2 }, 1);
  assert.deepEqual(n?.episodes.map((e) => e.id), [201]);
  assert.equal(nextSeason(show, { season: 2, episode: 2 }, 1), undefined);
  assert.equal(nextSeason(show, { season: 0, episode: 1 }, 5), undefined);
});

test('two series with the same name are a guess, so neither is picked', () => {
  const s = (id: number, title: string, year?: number) => ({ id, title, year, monitored: true });
  assert.equal(matchSeries([s(1, 'Battlestar Galactica', 1978), s(2, 'Battlestar Galactica', 2003)], 'Battlestar Galactica'), undefined);
  assert.equal(matchSeries([s(1, 'Battlestar Galactica', 1978), s(2, 'Battlestar Galactica', 2003)], 'Battlestar Galactica (2003)')?.id, 2);
  assert.equal(matchSeries([s(1, 'Law & Order')], 'Law and Order')?.id, 1);
  assert.equal(matchSeries([s(1, 'Dark')], '東京'), undefined);
  assert.equal(matchSeries([s(1, '東京'), s(2, 'Dark')], '東京')?.id, 1);
});

/* what-if */
const file = (x: Partial<MediaFileSize>): MediaFileSize => ({ key: 'k', title: 'T', kind: 'movie', size: 60e9, minutes: 120, resolution: 2160, remux: false, codec: 'x265', volume: 'v', ...x });

test('4K to 1080p frees the difference, and never a negative amount', () => {
  const [to1080, remux, hevc] = whatIf([file({}), file({ key: 'small', size: 2e9 }), file({ key: 'hd', resolution: 1080, codec: 'x264', size: 10e9 })]);
  assert.equal(to1080?.count, 1);
  assert.equal(Math.round(to1080!.freed / 1e9), Math.round((60e9 - 120 * 65e6) / 1e9));
  assert.equal(to1080?.byVolume.v, to1080?.freed);
  assert.equal(remux?.count, 0);
  assert.equal(hevc?.items[0]?.key, 'hd');
});

test('a series’ files count as one title', () => {
  const [t] = whatIf([file({ kind: 'series' }), file({ kind: 'series' })]);
  assert.equal(t?.count, 1);
  assert.equal(t?.items[0]?.size, 120e9);
});

test('extra time only when a disk is filling up', () => {
  assert.equal(extraDays(100e9, 10e9), 10);
  assert.equal(extraDays(100e9, 0), undefined);
  assert.equal(extraDays(100e9, -5e9), undefined);
});

/* metrics */
const app = express();
app.use('/metrics', metricsRouter);
const server = createServer(app).listen(0);
const url = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}/metrics`;
after(() => server.close());

test('metrics are off by default, and need their own token', async () => {
  assert.equal((await fetch(url())).status, 404);
  const { token } = setMetrics(true);
  assert.ok(token);
  assert.equal((await fetch(url())).status, 401);
  assert.equal((await fetch(url(), { headers: { authorization: 'Bearer nope' } })).status, 401);
  assert.equal((await fetch(`${url()}?token=${token}`)).status, 401);
  const ok = await fetch(url(), { headers: { authorization: `Bearer ${token}` } });
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /^streamforge_streams 0$/m);
  newMetricsToken();
  assert.equal((await fetch(url(), { headers: { authorization: `Bearer ${token}` } })).status, 401);
  setMetrics(false);
});

test('names with quotes, backslashes and line breaks stay inside their label', () => {
  const t = exposition([{ name: 'x', help: 'h', type: 'gauge', values: [{ labels: { n: 'a"b\\c\nd' }, value: 1 }, { value: undefined }] }]);
  assert.equal(t, '# HELP x h\n# TYPE x gauge\nx{n="a\\"b\\\\c\\nd"} 1\n');
});
