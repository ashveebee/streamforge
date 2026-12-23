import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { longestBinge, personality, summarise, type WrappedPlay } from '../server/services/wrappedStats.js';

const MIN = 60_000;
const at = (month: number, day: number, hour: number, min = 0) => new Date(2025, month - 1, day, hour, min).getTime();
const ep = (user: string, series: string, title: string, when: number, minutes = 40): WrappedPlay => ({ user, series, title, type: 'Episode', device: 'TV', method: 'DirectPlay', at: when, watchedMs: minutes * MIN });
const film = (user: string, title: string, when: number, minutes = 100): WrappedPlay => ({ user, title, type: 'Movie', device: 'Phone', method: 'Transcode', at: when, watchedMs: minutes * MIN });

test('a binge is one show, one person, without long breaks', () => {
  const plays = [ep('Ana', 'Dark', 'E1', at(3, 1, 20)), ep('Ana', 'Dark', 'E2', at(3, 1, 20, 45)), ep('Ana', 'Dark', 'E3', at(3, 1, 21, 30)), ep('Ana', 'Dark', 'E4', at(3, 2, 20)), ep('Ben', 'Dark', 'E5', at(3, 1, 22, 15))];
  const b = longestBinge(plays);
  assert.equal(b?.episodes, 3);
  assert.equal(b?.user, 'Ana');
  assert.equal(b?.ms, 120 * MIN);
});

test('stopping and resuming an episode counts it once, and one episode is no binge', () => {
  assert.equal(longestBinge([ep('Ana', 'Dark', 'E1', at(3, 1, 20), 20), ep('Ana', 'Dark', 'E1', at(3, 1, 20, 25), 20)]), undefined);
});

test('the totals leave music out and count titles once', () => {
  const s = summarise([ep('Ana', 'Dark', 'E1', at(1, 1, 20)), ep('Ana', 'Dark', 'E2', at(1, 2, 20)), film('Ana', 'Heat', at(1, 3, 20)), film('Ana', 'Heat', at(6, 3, 20)), { ...film('Ana', 'A song', at(2, 1, 9)), type: 'Audio' }]);
  assert.equal(s.plays, 4);
  assert.equal(s.movies, 1);
  assert.equal(s.titles, 2);
  assert.equal(s.streak, 3);
  assert.equal(s.musicMs, 100 * MIN);
  assert.equal(s.watchedMs, 280 * MIN);
  assert.equal(s.topMovies[0]?.title, 'Heat');
  assert.equal(s.directShare, 0.5);
  assert.equal(s.people, undefined);
});

test('an empty year doesn’t trip over itself', () => {
  const s = summarise([], { server: true });
  assert.equal(s.watchedMs, 0);
  assert.equal(s.personality, 'regular');
  assert.deepEqual(s.people, []);
});

test('the personality is the trait that stands out', () => {
  const base = { byHour: Array(24).fill(1), byWeekday: Array(7).fill(24 / 7), total: 24, bingeMs: 0, topShare: 0, movieShare: 0, titles: 5 };
  assert.equal(personality(base), 'regular');
  const late = Array(24).fill(0);
  late[23] = 24;
  assert.equal(personality({ ...base, byHour: late }), 'nightOwl');
  assert.equal(personality({ ...base, titles: 200 }), 'explorer');
});
