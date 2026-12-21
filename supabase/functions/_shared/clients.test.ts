import { describe, expect, it } from 'vitest';
import { clientKey, looksAlike, parseNote, rangeMinutes, splitShift } from './clients.ts';

const H = 3_600_000;
const amounts = (note: string) => parseNote(note).amounts.map((a) => [a.name, a.minutes]);

describe('reading client hours from a note', () => {
  it('reads hours in the ways people write them', () => {
    expect(amounts('Smith 3 hrs, Jones 5 hrs')).toEqual([['Smith', 180], ['Jones', 300]]);
    expect(amounts('Smith 3h; Jones 2.5h')).toEqual([['Smith', 180], ['Jones', 150]]);
    expect(amounts('Smith 2 hours 30 minutes')).toEqual([['Smith', 150]]);
    expect(amounts('Smith 2h30')).toEqual([['Smith', 150]]);
    expect(amounts('Smith 1:30 hrs')).toEqual([['Smith', 90]]);
    expect(amounts('Smith 45 min')).toEqual([['Smith', 45]]);
    expect(amounts('Smith: 4')).toEqual([['Smith', 240]]);
    expect(amounts('Smith 1 hour')).toEqual([['Smith', 60]]);
  });

  it('reads start and finish times, with or without am/pm', () => {
    expect(amounts('Smith 7-11, Jones 11:30-4')).toEqual([['Smith', 240], ['Jones', 270]]);
    expect(amounts('Smith 7am-11am Jones 12-4:30pm')).toEqual([['Smith', 240], ['Jones', 270]]);
    expect(amounts('Smith from 7 to 11')).toEqual([['Smith', 240]]);
    expect(amounts('Smith 7:15 – 9:45')).toEqual([['Smith', 150]]);
    expect(amounts('Smith 13:00-17:30')).toEqual([['Smith', 270]]);
    expect(rangeMinutes('9-5')).toBe(480);
    expect(rangeMinutes('10pm-2am')).toBe(240);
    expect(rangeMinutes('7 - 7')).toBe(720);
  });

  it('keeps the name before the time and ignores the description after it', () => {
    expect(amounts('Smith 3h brakes, Jones 5h oil change')).toEqual([['Smith', 180], ['Jones', 300]]);
    expect(amounts('Smith 3 hrs and Jones 5 hrs')).toEqual([['Smith', 180], ['Jones', 300]]);
    expect(amounts('Smith 3h replaced brakes and Jones 5h')).toEqual([['Smith', 180], ['Jones', 300]]);
    expect(amounts('Smith and Sons 3h')).toEqual([['Smith and Sons', 180]]);
    expect(amounts('For Smith - 3 hrs')).toEqual([['Smith', 180]]);
    expect(amounts('3h Smith')).toEqual([['Smith', 180]]);
    expect(amounts('Smith 7-11 at the shop')).toEqual([['Smith', 240]]);
  });

  it('reads the clock-in and clock-out notes together', () => {
    expect(amounts('Smith 7-11 / Jones 11:30-4')).toEqual([['Smith', 240], ['Jones', 270]]);
  });

  it('matches names whatever the case, punctuation or plural', () => {
    expect(clientKey('Smith')).toBe(clientKey('smith'));
    expect(clientKey('Smith')).toBe(clientKey("Smith's"));
    expect(clientKey('Smith')).toBe(clientKey('Smiths'));
    expect(clientKey('  O’Brien Co. ')).toBe(clientKey('obrien co'));
    expect(clientKey('Smith')).not.toBe(clientKey('Smyth Farms'));
    expect(looksAlike(clientKey('Smtih'), clientKey('Smith'))).toBe(true);
    expect(looksAlike(clientKey('Jones'), clientKey('Smith'))).toBe(false);
  });
});

describe('splitting a shift between clients', () => {
  const split = (note: string | null, hours: number, lengthH: number | null = hours / 100) => splitShift(note, hours, lengthH === null ? null : lengthH * H);
  const shares = (s: ReturnType<typeof splitShift>) => s.shares.map((x) => [x.name, x.hours]);

  it('splits by the stated hours when they match the shift', () => {
    const s = split('Smith 3h, Jones 5h', 800);
    expect(shares(s)).toEqual([['Smith', 300], ['Jones', 500]]);
    expect([s.unassigned, s.problem]).toEqual([0, null]);
  });

  it('gives a lone client the whole shift', () => {
    expect(shares(split('Smith', 812))).toEqual([['Smith', 812]]);
    expect(shares(split('Smith - replaced the brakes', 812))).toEqual([['Smith', 812]]);
  });

  it('absorbs a few minutes of difference so the totals still match payroll', () => {
    const s = split('Smith 7-11, Jones 11:30-3:30', 812); // 8 h stated, 8.12 h worked (lunch, rounding)
    expect(s.problem).toBeNull();
    expect(s.shares.reduce((a, b) => a + b.hours, 0)).toBe(812);
    expect(shares(s)).toEqual([['Smith', 406], ['Jones', 406]]);
  });

  it('keeps time not given to a client separate, and says so', () => {
    const s = split('Smith 3h', 800);
    expect(shares(s)).toEqual([['Smith', 300]]);
    expect(s.unassigned).toBe(500);
    expect(s.problem).toMatch(/5 h not given to a client/);
  });

  it('flags a note that adds up to more than the shift, scaled to what was worked', () => {
    const s = split('Smith 6h, Jones 6h', 800);
    expect(shares(s)).toEqual([['Smith', 400], ['Jones', 400]]);
    expect(s.problem).toBe('Note adds up to 12 h, but the shift is 8 h');
  });

  it('adds up repeats of the same client', () => {
    expect(shares(split('Smith 2h, Jones 4h, smith 2h', 800))).toEqual([['Smith', 400], ['Jones', 400]]);
  });

  it('flags notes without a client or that it can’t read', () => {
    expect(split(null, 800)).toEqual({ shares: [], unassigned: 800, problem: 'No note, so no client' });
    expect(split('Smith, Jones', 800).problem).toMatch(/Couldn’t tell the client \(Smith, Jones\)/);
    expect(split('Fixed the lift and changed the oil on the truck', 800).problem).toBe('No client name found');
    expect(split('Smith 99', 800).problem).toMatch(/Couldn’t read/);
  });

  it('scales a shift that is only partly in this pay period', () => {
    // 8 h shift, 2 h of it in this period
    expect(shares(split('Smith 4h, Jones 4h', 200, 8))).toEqual([['Smith', 100], ['Jones', 100]]);
  });

  it('ignores shifts that count no hours', () => {
    expect(split('Smith 8h', 0)).toEqual({ shares: [], unassigned: 0, problem: null });
  });
});
