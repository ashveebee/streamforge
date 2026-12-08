import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { decide, inWindow, RuleError, validateRule, type Rule } from '../server/services/rules.js';

/** A local date on a known weekday: 2026-12-07 is a Monday. */
const at = (day: number, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(2026, 11, 7 + day, h, m);
};
const MON = 0, FRI = 4, SAT = 5, SUN = 6;

describe('inWindow', () => {
  const evening = { from: '18:00', to: '23:00', days: 'every' as const };
  test('a daytime window includes its start and excludes its end', () => {
    assert.equal(inWindow(evening, at(MON, '17:59')), false);
    assert.equal(inWindow(evening, at(MON, '18:00')), true);
    assert.equal(inWindow(evening, at(MON, '22:59')), true);
    assert.equal(inWindow(evening, at(MON, '23:00')), false);
  });

  test('an overnight window belongs to the day it starts', () => {
    const night = { from: '22:00', to: '06:00', days: 'weekdays' as const };
    assert.equal(inWindow(night, at(FRI, '23:30')), true, 'Friday night starts on a weekday');
    assert.equal(inWindow(night, at(SAT, '03:00')), true, 'early Saturday is still Friday night');
    assert.equal(inWindow(night, at(SAT, '23:00')), false, 'Saturday night is a weekend');
    assert.equal(inWindow(night, at(MON, '03:00')), false, 'early Monday is Sunday night');
    assert.equal(inWindow(night, at(MON, '12:00')), false);
  });

  test('equal times mean all day on matching days', () => {
    const allDay = { from: '00:00', to: '00:00', days: 'weekends' as const };
    assert.equal(inWindow(allDay, at(SUN, '13:00')), true);
    assert.equal(inWindow(allDay, at(MON, '13:00')), false);
  });
});

describe('decide', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');
  const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString();

  test('fires on a new match only', () => {
    assert.deepEqual(decide({}, true, 24, { now }), { fire: true, clear: false });
    assert.deepEqual(decide({ matched: true, lastFired: hoursAgo(1), active: true }, true, 24, { now }), { fire: false, clear: false });
  });

  test('fires again after its cooldown, never with cooldown 0', () => {
    assert.equal(decide({ matched: true, lastFired: hoursAgo(25), active: true }, true, 24, { now }).fire, true);
    assert.equal(decide({ matched: true, lastFired: hoursAgo(500), active: true }, true, 0, { now }).fire, false);
  });

  test('force fires while matched', () => {
    assert.equal(decide({ matched: true, lastFired: hoursAgo(1) }, true, 24, { now, force: true }).fire, true);
    assert.equal(decide({}, false, 24, { now, force: true }).fire, false);
  });

  test('clears once, only after firing', () => {
    assert.deepEqual(decide({ matched: true, active: true }, false, 24, { now }), { fire: false, clear: true });
    assert.deepEqual(decide({ matched: false, active: false }, false, 24, { now }), { fire: false, clear: false });
    assert.deepEqual(decide({ matched: true }, false, 24, { now }), { fire: false, clear: false }, 'matched but never fired (old state)');
  });
});

describe('validateRule', () => {
  const base: Omit<Rule, 'id' | 'createdAt'> = { name: '', enabled: true, condition: 'disk_usage', value: 90, actions: ['notify'], cooldownHours: 24 };
  const bad = (r: Partial<Rule>, msg: RegExp) => assert.throws(() => validateRule({ ...base, ...r }), (e: unknown) => e instanceof RuleError && msg.test(e.message));

  test('accepts a plain rule', () => validateRule(base));
  test('checks the value range', () => bad({ value: 10 }, /between 50 and 99/));
  test('needs an action', () => bad({ actions: [] }, /at least one action/));
  test('limits actions to their conditions', () => bad({ actions: ['unmonitor'] }, /doesn’t apply/));
  test('in_window needs a window and ignores the value', () => {
    bad({ condition: 'in_window', value: 0 }, /time window/);
    validateRule({ ...base, condition: 'in_window', value: 0, actions: ['pause_downloads'], window: { from: '18:00', to: '23:00', days: 'every' } });
  });
  test('checks window times', () => bad({ window: { from: '25:00', to: '23:00', days: 'every' } }, /18:00/));
  test('limit_downloads needs a speed', () => {
    bad({ actions: ['limit_downloads'] }, /speed/);
    validateRule({ ...base, actions: ['limit_downloads'], limitMbps: 5 });
  });
  test('only some actions can run on clear', () => {
    bad({ clearActions: ['run_cleanup'] }, /can’t run when a rule clears/);
    validateRule({ ...base, clearActions: ['notify', 'resume_downloads', 'restore_limits'] });
  });
});
