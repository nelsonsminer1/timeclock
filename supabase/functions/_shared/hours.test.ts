import { describe, expect, it } from 'vitest';
import { computeHours, formatHundredths, pairPunches, type Punch } from './hours.ts';
import { currentPeriod, lastCompletedPeriod, periodByIndex, periodForDate } from './period.ts';
import { MS_HOUR, zonedToUtc } from './time.ts';

const TZ = 'America/New_York';
const ANCHOR = '2026-11-30'; // a Monday; periods: Nov 30–Dec 13, Dec 14–Dec 27, ...
const at = (date: string, time: string) => zonedToUtc(date, time, TZ);

let seq = 0;
const p = (kind: 'in' | 'out', date: string, time: string, employeeId = 'e1'): Punch => ({
  id: `p${++seq}`,
  employeeId,
  kind,
  at: at(date, time)
});
const shift = (date: string, from: string, to: string, toDate = date) => [p('in', date, from), p('out', toDate, to)];

const DEC14 = periodForDate(ANCHOR, '2026-12-14', TZ); // Dec 14 – Dec 27
const AFTER = at('2026-12-28', '06:15'); // the morning after it ends
const hours = (punches: Punch[], nowMs = AFTER, period = DEC14) =>
  computeHours(punches, { period, nowMs, maxShiftHours: 16 });

describe('pay periods', () => {
  it('finds the period for a date, two workweeks each', () => {
    const per = periodForDate(ANCHOR, '2026-12-18', TZ);
    expect(per.index).toBe(1);
    expect([per.start, per.end]).toEqual(['2026-12-14', '2026-12-27']);
    expect(per.weeks.map((w) => [w.start, w.end])).toEqual([
      ['2026-12-14', '2026-12-20'],
      ['2026-12-21', '2026-12-27']
    ]);
    // Midnight Eastern (EST) is 05:00 UTC.
    expect(new Date(per.startMs).toISOString()).toBe('2026-12-14T05:00:00.000Z');
    expect(new Date(per.endMs).toISOString()).toBe('2026-12-28T05:00:00.000Z');
  });

  it('works for dates before the anchor too', () => {
    const per = periodForDate(ANCHOR, '2026-11-29', TZ);
    expect(per.index).toBe(-1);
    expect([per.start, per.end]).toEqual(['2026-11-16', '2026-11-29']);
  });

  it('knows the last completed period, switching at local midnight', () => {
    expect(lastCompletedPeriod(ANCHOR, at('2026-12-28', '00:00'), TZ).start).toBe('2026-12-14');
    expect(lastCompletedPeriod(ANCHOR, at('2026-12-27', '23:59'), TZ).start).toBe('2026-11-30');
    expect(currentPeriod(ANCHOR, at('2026-12-27', '23:59'), TZ).start).toBe('2026-12-14');
  });

  it('gives DST weeks their real length (169 h in fall, 167 h in spring)', () => {
    const fall = periodForDate('2026-10-26', '2026-10-26', TZ).weeks[0]; // contains Sun Nov 1
    expect((fall.endMs - fall.startMs) / MS_HOUR).toBe(169);
    const spring = periodForDate('2027-03-08', '2027-03-08', TZ).weeks[0]; // contains Sun Mar 14
    expect((spring.endMs - spring.startMs) / MS_HOUR).toBe(167);
  });
});

describe('regular and overtime hours', () => {
  it('five 8-hour days is 40 regular, no overtime', () => {
    const punches = ['14', '15', '16', '17', '18'].flatMap((d) => shift(`2026-12-${d}`, '09:00', '17:00'));
    const h = hours(punches);
    expect(h.weeks).toEqual([4000, 0]);
    expect([h.regular, h.overtime, h.total]).toEqual([4000, 0, 4000]);
    expect(h.flagged).toHaveLength(0);
  });

  it('counts overtime per workweek, not over 80 for the period', () => {
    // Week 1: 5 × 9 h = 45 h (5 h overtime). Week 2: 4 × 8 h = 32 h.
    const w1 = ['14', '15', '16', '17', '18'].flatMap((d) => shift(`2026-12-${d}`, '08:00', '17:00'));
    const w2 = ['21', '22', '23', '24'].flatMap((d) => shift(`2026-12-${d}`, '09:00', '17:00'));
    const h = hours([...w1, ...w2]);
    expect(h.weeks).toEqual([4500, 3200]);
    expect(h.overtimeWeeks).toEqual([500, 0]);
    expect([h.regular, h.overtime, h.total]).toEqual([7200, 500, 7700]);
  });

  it('overtime in both weeks adds up', () => {
    const w1 = ['14', '15', '16', '17', '18', '19'].flatMap((d) => shift(`2026-12-${d}`, '08:00', '15:30')); // 6 × 7.5 = 45
    const w2 = ['21', '22', '23', '24', '25'].flatMap((d) => shift(`2026-12-${d}`, '07:00', '17:30')); // 5 × 10.5 = 52.5
    const h = hours([...w1, ...w2]);
    expect(h.weeks).toEqual([4500, 5250]);
    expect(h.overtimeWeeks).toEqual([500, 1250]);
    expect([h.regular, h.overtime, h.total]).toEqual([8000, 1750, 9750]);
  });

  it('a shift that crosses midnight is one shift with its full hours', () => {
    const h = hours(shift('2026-12-15', '22:00', '06:30', '2026-12-16'));
    expect(h.total).toBe(850);
    expect(h.shifts).toHaveLength(1);
    expect(h.flagged).toHaveLength(0);
  });

  it('splits an overnight shift at the workweek boundary for overtime', () => {
    // 38 h Mon–Fri of week 1, then Sun 20:00 → Mon 04:00 across into week 2.
    const w1 = ['14', '15', '16', '17'].flatMap((d) => shift(`2026-12-${d}`, '08:00', '17:30')); // 4 × 9.5 = 38
    const overnight = shift('2026-12-20', '20:00', '04:00', '2026-12-21');
    const h = hours([...w1, ...overnight]);
    expect(h.weeks).toEqual([4200, 400]); // 4 h land in each week
    expect(h.overtimeWeeks).toEqual([200, 0]);
    expect([h.regular, h.overtime, h.total]).toEqual([4400, 200, 4600]);
  });

  it('splits a shift at the pay-period boundary, each period getting its part', () => {
    const punches = shift('2026-12-13', '22:00', '06:00', '2026-12-14');
    expect(hours(punches).total).toBe(600); // Dec 14 period: midnight → 6 AM
    const prev = periodByIndex(ANCHOR, 0, TZ); // Nov 30 – Dec 13
    expect(hours(punches, AFTER, prev).total).toBe(200); // 10 PM → midnight
  });

  it('counts real elapsed time across DST changes', () => {
    const fall = periodForDate('2026-10-26', '2026-10-26', TZ);
    const fallShift = shift('2026-10-31', '22:00', '06:00', '2026-11-01'); // clocks go back at 2 AM
    expect(hours(fallShift, at('2026-11-09', '12:00'), fall).total).toBe(900);

    const spring = periodForDate('2027-03-08', '2027-03-08', TZ);
    const springShift = shift('2027-03-13', '22:00', '06:00', '2027-03-14'); // clocks go forward at 2 AM
    expect(hours(springShift, at('2027-03-22', '12:00'), spring).total).toBe(700);
  });

  it('rounds once per week, not per shift', () => {
    // Three 7-minute shifts = 21 min = 0.35 h (per-shift rounding would say 0.36).
    const punches = [...shift('2026-12-14', '09:00', '09:07'), ...shift('2026-12-15', '09:00', '09:07'), ...shift('2026-12-16', '09:00', '09:07')];
    expect(hours(punches).total).toBe(35);
  });

  it('a few seconds over 40 is a hundredth of overtime, and the parts still add up', () => {
    const punches = [
      ...['14', '15', '16', '17'].flatMap((d) => shift(`2026-12-${d}`, '08:00', '18:00')),
      { id: 'x1', employeeId: 'e1', kind: 'in' as const, at: at('2026-12-18', '08:00') },
      { id: 'x2', employeeId: 'e1', kind: 'out' as const, at: at('2026-12-18', '08:00') + 20_000 } // 20 seconds
    ];
    const h = hours(punches);
    expect(h.weeks[0]).toBe(4001);
    expect([h.regular, h.overtime]).toEqual([4000, 1]);
    expect(h.regular + h.overtime).toBe(h.total);
  });

  it('ignores punches outside the period and accepts them in any order', () => {
    const punches = [
      ...shift('2026-12-02', '09:00', '17:00'), // earlier period
      ...shift('2026-12-29', '09:00', '17:00'), // later period
      ...shift('2026-12-16', '09:00', '17:00')
    ].reverse();
    const h = hours(punches);
    expect(h.total).toBe(800);
    expect(h.shifts).toHaveLength(1);
  });
});

describe('missed punches are flagged, not guessed', () => {
  it('a clock-in followed by another clock-in: the first is a missing clock-out and counts 0', () => {
    const punches = [p('in', '2026-12-15', '08:00'), ...shift('2026-12-16', '08:00', '16:00')];
    const h = hours(punches);
    expect(h.total).toBe(800);
    expect(h.flagged.map((s) => s.flag)).toEqual(['missing_out']);
    expect(h.flagged[0].countedMs).toBe(0);
  });

  it('a clock-in left open past the max shift length is a missing clock-out', () => {
    const h = hours([p('in', '2026-12-26', '08:00')]); // report runs Dec 28
    expect(h.total).toBe(0);
    expect(h.flagged.map((s) => s.flag)).toEqual(['missing_out']);
  });

  it('someone still working at period end counts up to period end, flagged', () => {
    const h = hours([p('in', '2026-12-27', '22:00')]); // report at 6:15 AM Dec 28
    expect(h.total).toBe(200);
    expect(h.flagged.map((s) => s.flag)).toEqual(['open']);
    expect(h.flagged[0].countedUntil).toBe(DEC14.endMs);
  });

  it('a report run mid-period counts an open shift up to now', () => {
    const h = hours([p('in', '2026-12-18', '08:00')], at('2026-12-18', '12:00'));
    expect(h.total).toBe(400);
    expect(h.flagged[0].flag).toBe('open');
  });

  it('a clock-out with no clock-in is flagged and counts 0', () => {
    const h = hours([p('out', '2026-12-15', '17:00'), ...shift('2026-12-16', '09:00', '17:00')]);
    expect(h.total).toBe(800);
    expect(h.flagged.map((s) => s.flag)).toEqual(['missing_in']);
  });

  it('a complete shift longer than the max is counted but flagged', () => {
    const h = hours(shift('2026-12-15', '08:00', '03:00', '2026-12-16'));
    expect(h.total).toBe(1900);
    expect(h.flagged.map((s) => s.flag)).toEqual(['long_shift']);
  });

  it('flags a forgotten clock-out from the previous period in that period, not this one', () => {
    const punches = [p('in', '2026-12-12', '08:00'), ...shift('2026-12-15', '09:00', '17:00')];
    expect(hours(punches).flagged).toHaveLength(0);
    expect(hours(punches, AFTER, periodByIndex(ANCHOR, 0, TZ)).flagged.map((s) => s.flag)).toEqual(['missing_out']);
  });

  it('pairs a sequence with several problems', () => {
    const raw = pairPunches(
      [p('out', '2026-12-14', '07:00'), p('in', '2026-12-14', '08:00'), p('in', '2026-12-15', '08:00'), p('out', '2026-12-15', '16:00'), p('in', '2026-12-16', '08:00')],
      at('2026-12-16', '09:00'),
      16
    );
    expect(raw.map((s) => s.flag)).toEqual(['missing_in', 'missing_out', null, 'open']);
  });
});

describe('formatHundredths', () => {
  it('formats hundredths as hours', () => {
    expect([formatHundredths(0), formatHundredths(5), formatHundredths(1234), formatHundredths(4000)]).toEqual(['0.00', '0.05', '12.34', '40.00']);
  });
});
