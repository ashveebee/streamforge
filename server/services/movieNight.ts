import { randomInt } from 'node:crypto';
import { db } from '../lib/db.js';
import { HttpError } from '../lib/handle.js';
import { deviceProfiles, libraryFiles } from './playability/index.js';
import { householdDevices, predict, type Verdict } from './playability/profile.js';
import { serverApiKey } from './jellyfin.js';
import { notJellyfinMain } from './mainServer.js';
import { unseenByAll, unseenMovies, viewers, withDetails, type MovieCard, type Viewer } from './unseen.js';

/*
 * Movie night: everyone swipes through the same movies on their own phone,
 * and the first one they all say yes to wins.
 *
 * The deck only has movies nobody in the group has seen and everybody may
 * see. Pick the TV being used and the ones it plays without converting come
 * first. A night lasts 12 hours; people join with its code or link, signed in
 * as themselves.
 */

const DECK = 40;
const LASTS_MS = 12 * 3600_000;
const MAX_PEOPLE = 12;

export interface Card extends MovieCard {
  /** How the chosen TV would play it, when one was chosen and its files are known. */
  plays?: Verdict;
}

interface Night {
  code: string;
  hostId: string;
  createdAt: number;
  expiresAt: number;
  people: Viewer[];
  /** Who has opened it on their phone. */
  joined: string[];
  deck: Card[];
  device?: string;
  maxMinutes?: number;
  matchId?: string;
  /** Matches the group chose to swipe past. */
  passed: string[];
  ended?: boolean;
}

type Data = Omit<Night, 'code' | 'hostId' | 'createdAt' | 'expiresAt'>;

function load(code: string): Night {
  const r = /^[A-Z2-9]{6}$/.test(code) ? (db.prepare('SELECT * FROM movie_nights WHERE code = ? AND expires_at > ?').get(code, Date.now()) as { code: string; host_id: string; created_at: number; expires_at: number; data: string } | undefined) : undefined;
  if (!r) throw new HttpError(404, 'That movie night is over, or the code is wrong', 'not_found');
  return { code: r.code, hostId: r.host_id, createdAt: r.created_at, expiresAt: r.expires_at, ...(JSON.parse(r.data) as Data) };
}

function save(n: Night) {
  const { code, hostId, createdAt, expiresAt, ...data } = n;
  db.prepare('INSERT INTO movie_nights (code, host_id, created_at, expires_at, data) VALUES (?, ?, ?, ?, ?) ON CONFLICT(code) DO UPDATE SET data = excluded.data').run(code, hostId, createdAt, expiresAt, JSON.stringify(data));
}

function tidy() {
  db.prepare('DELETE FROM movie_nights WHERE expires_at <= ?').run(Date.now());
  db.prepare('DELETE FROM movie_night_votes WHERE code NOT IN (SELECT code FROM movie_nights)').run();
}

/** Six characters, without the ones that get mixed up when read out loud. */
function newCode() {
  const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  for (;;) {
    const code = Array.from({ length: 6 }, () => abc[randomInt(abc.length)]).join('');
    if (!db.prepare('SELECT 1 FROM movie_nights WHERE code = ?').get(code)) return code;
  }
}

const votes = (code: string) => db.prepare('SELECT user_id, item_id, yes FROM movie_night_votes WHERE code = ? ORDER BY at').all(code) as { user_id: string; item_id: string; yes: number }[];

/** The first movie everyone still in the group said yes to, in the order that was settled. */
export function findMatch(people: string[], list: { user_id: string; item_id: string; yes: number }[], skip: string[] = []) {
  if (!people.length) return undefined;
  const yes = new Map<string, Set<string>>();
  for (const v of list) {
    if (!v.yes || !people.includes(v.user_id) || skip.includes(v.item_id)) continue;
    const s = yes.get(v.item_id) ?? new Set<string>();
    s.add(v.user_id);
    yes.set(v.item_id, s);
    if (s.size === people.length) return v.item_id;
  }
  return undefined;
}

/** Shuffled, with better rated movies more likely to come early, and what plays best on the TV first. */
export function dealDeck(cards: Card[], size = DECK, random = Math.random) {
  const rank: Record<Verdict, number> = { direct: 0, remux: 0, audio: 1, video: 2 };
  return cards
    .map((c) => ({ c, tier: c.plays ? rank[c.plays] : 1, luck: random() ** (1 / (0.5 + (c.rating ?? 5) / 5)) }))
    .sort((a, b) => a.tier - b.tier || b.luck - a.luck)
    .slice(0, size)
    .map((x) => x.c);
}

async function playsOn(device: string, cards: MovieCard[]): Promise<Card[]> {
  const profile = deviceProfiles().find((p) => p.key === device);
  if (!profile) throw new HttpError(400, 'StreamForge hasn’t seen that device play anything');
  const files = new Map((await libraryFiles()).files.filter((f) => f.kind === 'movie').map((f) => [f.id, f]));
  const order: Verdict[] = ['direct', 'remux', 'audio', 'video'];
  return cards.map((c) => {
    const best = files
      .get(c.id)
      ?.versions.map((v) => predict(profile, v.features).verdict)
      .sort((a, b) => order.indexOf(a) - order.indexOf(b))[0];
    return { ...c, plays: best };
  });
}

/** People, devices and any night already going, for the start page. */
export async function movieNightOptions(me: Viewer, seesPeople: boolean) {
  const all = seesPeople ? await viewers().catch(() => [] as Viewer[]) : [];
  const canCheck = !notJellyfinMain() && !!serverApiKey();
  const nights = db.prepare('SELECT code FROM movie_nights WHERE expires_at > ? ORDER BY created_at DESC').all(Date.now()) as { code: string }[];
  const active = nights.map((n) => load(n.code)).filter((n) => !n.ended && n.people.some((p) => p.id === me.id));
  return {
    me,
    people: all.filter((p) => p.id !== me.id),
    devices: canCheck ? householdDevices(deviceProfiles()).map((d) => ({ key: d.key, device: d.device, client: d.client })) : [],
    nights: active.map((n) => ({ code: n.code, host: n.people.find((p) => p.id === n.hostId)?.name, people: n.people.map((p) => p.name), matched: !!n.matchId })),
  };
}

export async function startNight(me: Viewer, input: { people: string[]; device?: string; maxMinutes?: number }, seesPeople: boolean) {
  const known = new Map((seesPeople ? await viewers() : []).map((p) => [p.id, p]));
  const people = [me];
  for (const id of new Set(input.people)) {
    if (id === me.id) continue;
    const p = known.get(id);
    if (!p) throw new HttpError(400, 'Pick people from the list');
    people.push(p);
  }
  if (people.length > MAX_PEOPLE) throw new HttpError(400, `A movie night is for up to ${MAX_PEOPLE} people`);
  let cards: Card[] = await unseenByAll(people);
  if (input.maxMinutes) cards = cards.filter((c) => !c.minutes || c.minutes <= input.maxMinutes!);
  if (input.device) cards = await playsOn(input.device, cards);
  if (!cards.length) throw new HttpError(409, 'There’s nothing left that none of you have seen. Try fewer people or a longer running time.', 'nothing_unseen');
  const order = dealDeck(cards, cards.length);
  const deck: Card[] = [];
  // How long a movie is may only show once its details are in, so keep dealing until the deck is full.
  for (let i = 0; i < order.length && i < DECK * 10 && deck.length < DECK; i += DECK) {
    const next = await withDetails(order.slice(i, i + DECK));
    deck.push(...next.filter((c) => !input.maxMinutes || !c.minutes || c.minutes <= input.maxMinutes));
  }
  deck.splice(DECK);
  if (!deck.length) throw new HttpError(409, 'There’s nothing that short that none of you have seen.', 'nothing_unseen');
  tidy();
  // One night at a time per host.
  for (const { code } of db.prepare('SELECT code FROM movie_nights WHERE host_id = ?').all(me.id) as { code: string }[]) endNight(me, code);
  const now = Date.now();
  const night: Night = { code: newCode(), hostId: me.id, createdAt: now, expiresAt: now + LASTS_MS, people, joined: [me.id], deck, device: input.device, maxMinutes: input.maxMinutes, passed: [] };
  save(night);
  return { code: night.code };
}

function member(n: Night, me: Viewer) {
  if (!n.people.some((p) => p.id === me.id)) throw new HttpError(403, 'Join this movie night first', 'not_joined');
}
function host(n: Night, me: Viewer) {
  if (n.hostId !== me.id) throw new HttpError(403, 'Only the person who started it can do that');
}

export function nightState(me: Viewer, code: string) {
  let n = load(code);
  const inGroup = n.people.some((p) => p.id === me.id);
  const names = n.people.map((p) => p.name);
  if (!inGroup) return { code: n.code, joined: false as const, host: n.people.find((p) => p.id === n.hostId)?.name, people: names.length, ended: !!n.ended };
  if (!n.joined.includes(me.id)) {
    n = { ...n, joined: [...n.joined, me.id] };
    save(n);
  }
  const all = votes(code);
  const mine = new Set(all.filter((v) => v.user_id === me.id).map((v) => v.item_id));
  const inDeck = new Set(n.deck.map((c) => c.id));
  const done = (id: string) => all.filter((v) => v.user_id === id && inDeck.has(v.item_id)).length;
  const finished = n.people.every((p) => done(p.id) >= n.deck.length);
  const yes = (id: string) => all.filter((v) => v.item_id === id && v.yes && n.people.some((p) => p.id === v.user_id)).length;
  return {
    code: n.code,
    joined: true as const,
    isHost: n.hostId === me.id,
    ended: !!n.ended,
    total: n.deck.length,
    cards: n.deck.filter((c) => !mine.has(c.id)),
    people: n.people.map((p) => ({ id: p.id, name: p.name, here: n.joined.includes(p.id), voted: done(p.id), isMe: p.id === me.id, isHost: p.id === n.hostId })),
    match: n.matchId ? n.deck.find((c) => c.id === n.matchId) : undefined,
    /** Nobody agreed on anything: what came closest. */
    closest: finished && !n.matchId ? [...n.deck].filter((c) => !n.passed.includes(c.id)).map((c) => ({ ...c, yes: yes(c.id) })).filter((c) => c.yes > 0).sort((a, b) => b.yes - a.yes || (b.rating ?? 0) - (a.rating ?? 0)).slice(0, 3) : undefined,
  };
}

/** Only movies still in the deck: ones that left it when someone joined keep their votes. */
function settleMatch(n: Night): Night {
  const inDeck = new Set(n.deck.map((c) => c.id));
  return { ...n, matchId: findMatch(n.people.map((p) => p.id), votes(n.code).filter((v) => inDeck.has(v.item_id)), n.passed) };
}

export function vote(me: Viewer, code: string, itemId: string, yes: boolean) {
  const n = load(code);
  member(n, me);
  if (n.ended) throw new HttpError(409, 'This movie night has ended');
  if (!n.deck.some((c) => c.id === itemId)) throw new HttpError(400, 'That movie isn’t in this deck');
  // The first match stands; a late swipe doesn't change it.
  if (!n.matchId) {
    db.prepare('INSERT INTO movie_night_votes (code, user_id, item_id, yes, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(code, user_id, item_id) DO UPDATE SET yes = excluded.yes, at = excluded.at').run(code, me.id, itemId, yes ? 1 : 0, Date.now());
    // Alone so far: the others haven't used the code yet, so nothing is decided.
    save(n.people.length > 1 ? settleMatch(n) : n);
  }
  return nightState(me, code);
}

/** Someone who wasn't picked joins with the code: their seen movies leave the deck. */
export async function joinNight(me: Viewer, code: string) {
  const before = load(code);
  if (before.ended) throw new HttpError(409, 'This movie night has ended');
  if (before.people.some((p) => p.id === me.id)) return nightState(me, code);
  const mine = new Set((await unseenMovies(me)).map((m) => m.id));
  // Read again: people kept voting while that was looked up.
  const n = load(code);
  if (n.people.some((p) => p.id === me.id)) return nightState(me, code);
  if (n.people.length >= MAX_PEOPLE) throw new HttpError(409, 'This movie night is full');
  if (n.matchId) throw new HttpError(409, 'They’ve already picked a movie');
  const deck = n.deck.filter((c) => mine.has(c.id));
  if (!deck.length) throw new HttpError(409, 'You’ve seen everything in this deck already', 'nothing_unseen');
  save({ ...n, deck, people: [...n.people, me], joined: [...n.joined, me.id] });
  return nightState(me, code);
}

/** Leaves someone out (they didn't show up), or yourself. */
export function leaveOut(me: Viewer, code: string, id: string) {
  const n = load(code);
  member(n, me);
  if (id !== me.id) host(n, me);
  if (id === n.hostId) throw new HttpError(400, 'The host can’t be left out. End the movie night instead.');
  const next = { ...n, people: n.people.filter((p) => p.id !== id), joined: n.joined.filter((x) => x !== id) };
  save(next.matchId ? next : settleMatch(next));
  return id === me.id ? { left: true } : nightState(me, code);
}

/** Not that one after all: carry on swiping. */
export function keepSwiping(me: Viewer, code: string) {
  const n = load(code);
  member(n, me);
  host(n, me);
  if (n.matchId) save(settleMatch({ ...n, passed: [...n.passed, n.matchId] }));
  return nightState(me, code);
}

export function endNight(me: Viewer, code: string) {
  const n = load(code);
  host(n, me);
  save({ ...n, ended: true });
  return { ended: true };
}
