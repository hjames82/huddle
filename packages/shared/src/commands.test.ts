import { describe, expect, it } from 'vitest';
import { isDndActive, matchCommands, BUILTIN_COMMANDS, nextOccurrence, parseRemind, parseWhen, presenceOf, splitCommand, withinSchedule, zonedParts, zonedTime } from './commands';
import { parseBody } from './format';

// Wednesday 2026-12-02 10:15 in New York (15:15 UTC)
const NY = 'America/New_York';
const now = new Date('2026-12-02T15:15:00Z');
const local = (d: Date) => {
  const p = zonedParts(d, NY);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
};

describe('time zones', () => {
  it('converts wall-clock time across DST', () => {
    expect(zonedTime(2026, 7, 1, 9, 0, NY).toISOString()).toBe('2026-07-01T13:00:00.000Z');
    expect(zonedTime(2026, 12, 1, 9, 0, NY).toISOString()).toBe('2026-12-01T14:00:00.000Z');
  });
});

describe('parseWhen', () => {
  const w = (s: string) => {
    const r = parseWhen(s, now, NY);
    return r ? local(r.at) : null;
  };
  it('understands common phrases', () => {
    expect(w('in 10 minutes')).toBe('2026-12-02 10:25');
    expect(w('in an hour')).toBe('2026-12-02 11:15');
    expect(w('at 3pm')).toBe('2026-12-02 15:00');
    expect(w('at 9am')).toBe('2026-12-03 09:00'); // already passed today
    expect(w('tomorrow')).toBe('2026-12-03 09:00');
    expect(w('tomorrow at 2:30pm')).toBe('2026-12-03 14:30');
    expect(w('on Friday')).toBe('2026-12-04 09:00');
    expect(w('friday at 4pm')).toBe('2026-12-04 16:00');
    expect(w('next wednesday')).toBe('2026-12-09 09:00');
    expect(w('next week')).toBe('2026-12-07 09:00');
    expect(w('2026-12-24 at 10:00')).toBe('2026-12-24 10:00');
    expect(w('whenever')).toBeNull();
    expect(w('call bob')).toBeNull();
  });
  it('recurring', () => {
    const r = parseWhen('every weekday at 9am', now, NY)!;
    expect(r.recurrence?.kind).toBe('weekdays');
    expect(local(r.at)).toBe('2026-12-03 09:00');
    // Friday 9am → next is Monday
    expect(local(nextOccurrence(r.recurrence!, new Date('2026-12-04T14:00:00Z')))).toBe('2026-12-07 09:00');
  });
});

describe('parseRemind', () => {
  it('splits text and time either way round', () => {
    const a = parseRemind('me to call Bob at 3pm', now, NY);
    expect('text' in a && [a.text, local(a.at)]).toEqual(['call Bob', '2026-12-02 15:00']);
    const b = parseRemind('me in 5 minutes to check the oven', now, NY);
    expect('text' in b && b.text).toBe('check the oven');
    expect('error' in parseRemind('me to stretch', now, NY)).toBe(true);
    expect('error' in parseRemind('@bob to stretch in 5 minutes', now, NY)).toBe(true);
  });
});

describe('availability', () => {
  const sched = { days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00', tz: NY };
  it('schedule windows, including overnight', () => {
    expect(withinSchedule(sched, now)).toBe(true);
    expect(withinSchedule(sched, new Date('2026-12-02T23:30:00Z'))).toBe(false); // 6:30pm
    expect(withinSchedule(sched, new Date('2026-12-05T15:00:00Z'))).toBe(false); // Saturday
    const night = { days: [3], start: '22:00', end: '06:00', tz: NY };
    expect(withinSchedule(night, new Date('2026-12-03T08:00:00Z'))).toBe(true); // Thu 3am, belongs to Wed
  });
  it('dnd and presence', () => {
    expect(isDndActive({ dndUntil: new Date(now.getTime() + 1000).toISOString() }, now)).toBe(true);
    expect(isDndActive({ dndUntil: new Date(now.getTime() - 1000).toISOString() }, now)).toBe(false);
    expect(isDndActive({ dndSchedule: sched }, new Date('2026-12-05T15:00:00Z'))).toBe(true);
    expect(presenceOf({ manualAway: true }, true, now)).toMatchObject({ active: false, dnd: false });
  });
});

describe('commands', () => {
  it('splits and matches', () => {
    expect(splitCommand('/remind me x')).toEqual({ name: 'remind', args: 'me x' });
    expect(splitCommand('//not a command')).toBeNull();
    expect(matchCommands(BUILTIN_COMMANDS, '/m').map((c) => c.name)).toEqual(['mute', 'msg', 'me']);
  });
  it('the shrug survives formatting', () => {
    expect(parseBody('ok ¯\\_(ツ)_/¯')).toEqual([{ type: 'text', text: 'ok ¯\\_(ツ)_/¯' }]);
  });
});
