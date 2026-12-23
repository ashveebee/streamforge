import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { db } from '../server/lib/db.js';
import { dealDeck, endNight, findMatch, keepSwiping, leaveOut, nightState, vote, type Card } from '../server/services/movieNight.js';

const v = (user_id: string, item_id: string, yes = 1) => ({ user_id, item_id, yes });
const card = (id: string, extra: Partial<Card> = {}): Card => ({ id, title: id, genres: [], ...extra });

test('a match needs a yes from everyone, and the first one wins', () => {
  assert.equal(findMatch(['a', 'b'], [v('a', '1'), v('b', '2')]), undefined);
  assert.equal(findMatch(['a', 'b'], [v('a', '1'), v('a', '2'), v('b', '2'), v('b', '1')]), '2');
  assert.equal(findMatch(['a', 'b'], [v('a', '1'), v('b', '1', 0)]), undefined);
  assert.equal(findMatch(['a', 'b'], [v('a', '1'), v('b', '1')], ['1']), undefined);
  assert.equal(findMatch(['a', 'b'], [v('a', '1'), v('stranger', '1')]), undefined);
});

test('what the TV plays without converting comes first', () => {
  const deck = dealDeck([card('x', { plays: 'video' }), card('y'), card('z', { plays: 'direct' })], 2);
  assert.deepEqual(deck.map((c) => c.id), ['z', 'y']);
});

const ana = { id: 'a', name: 'Ana' };
const ben = { id: 'b', name: 'Ben' };
function night(code: string) {
  const data = { people: [ana, ben], joined: ['a'], deck: [card('1'), card('2')], passed: [] };
  db.prepare('INSERT INTO movie_nights (code, host_id, created_at, expires_at, data) VALUES (?, ?, ?, ?, ?)').run(code, 'a', Date.now(), Date.now() + 1e6, JSON.stringify(data));
}
const joined = (s: ReturnType<typeof nightState>) => {
  assert.ok(s.joined);
  return s;
};

test('a whole night: swipe, match, change your mind, end', () => {
  night('AAAAAA');
  vote(ana, 'AAAAAA', '1', true);
  assert.equal(joined(vote(ben, 'AAAAAA', '1', true)).match?.id, '1');
  assert.throws(() => keepSwiping(ben, 'AAAAAA'), /Only the person who started/);
  assert.equal(joined(keepSwiping(ana, 'AAAAAA')).match, undefined);
  vote(ana, 'AAAAAA', '2', true);
  const s = joined(vote(ben, 'AAAAAA', '2', false));
  assert.equal(s.match, undefined);
  assert.deepEqual(s.closest?.map((c) => [c.id, c.yes]), [['2', 1]]);
  endNight(ana, 'AAAAAA');
  assert.throws(() => vote(ana, 'AAAAAA', '1', true), /ended/);
});

test('strangers see nothing but who started it, and can’t vote', () => {
  night('BBBBBB');
  const s = nightState({ id: 'z', name: 'Zed' }, 'BBBBBB');
  assert.equal(s.joined, false);
  assert.ok(!('cards' in s));
  assert.throws(() => vote({ id: 'z', name: 'Zed' }, 'BBBBBB', '1', true), /Join/);
});

test('leaving someone out can settle it', () => {
  night('CCCCCC');
  vote(ana, 'CCCCCC', '2', true);
  assert.throws(() => leaveOut(ben, 'CCCCCC', 'a'), /Only the person/);
  const s = leaveOut(ana, 'CCCCCC', 'b');
  assert.ok('match' in s && s.match?.id === '2');
});

test('starting alone decides nothing until someone joins', () => {
  const data = { people: [ana], joined: ['a'], deck: [card('1')], passed: [] };
  db.prepare('INSERT INTO movie_nights (code, host_id, created_at, expires_at, data) VALUES (?, ?, ?, ?, ?)').run('DDDDDD', 'a', Date.now(), Date.now() + 1e6, JSON.stringify(data));
  const s = joined(vote(ana, 'DDDDDD', '1', true));
  assert.equal(s.match, undefined);
  assert.deepEqual(s.closest?.map((c) => c.id), ['1']);
});

test('a movie that left the deck can’t win any more', () => {
  night('EEEEEE');
  vote(ana, 'EEEEEE', '1', true);
  // Ben turns out to have seen movie 1, so joining took it out of the deck.
  db.prepare('UPDATE movie_nights SET data = ? WHERE code = ?').run(JSON.stringify({ people: [ana, ben], joined: ['a', 'b'], deck: [card('2')], passed: [] }), 'EEEEEE');
  assert.equal(joined(leaveOut(ana, 'EEEEEE', 'b') as ReturnType<typeof nightState>).match, undefined);
  assert.equal(joined(vote(ana, 'EEEEEE', '2', true)).people[0]!.voted, 1);
});
