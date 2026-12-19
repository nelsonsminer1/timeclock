// The hours engine: turns one employee's punches into shifts, and shifts into
// regular and overtime hours for a pay period. Shared by the kiosk's admin
// screens and the pay-report Edge Function, so both always agree.
//
// Rules
// - Punches are paired in time order: a clock-in, then the next clock-out.
// - A shift that crosses midnight is simply one shift; its time is split at
//   the workweek and pay-period boundaries (local midnight in the office's
//   time zone, so DST nights count their real 7 or 9 hours).
// - Overtime is time over 40 hours (configurable) inside each 7-day workweek.
// - Nothing is guessed. A clock-in with no clock-out (the next punch was
//   another clock-in, or it's been open longer than the max shift length) is
//   flagged "missing clock-out" and counts 0 hours until an admin fixes it.
//   A lone clock-out is flagged "missing clock-in" and counts 0.
// - A shift still open at report time that's within the max shift length
//   (someone working right now) counts up to the period end or now, whichever
//   is first, and is flagged so it's looked at.
// - A complete shift longer than the max shift length counts, but is flagged.
// - Hours are rounded to hundredths once per workweek, and everything else
//   is summed from those, so weeks, regular and overtime always add up.

import { MS_HOUR } from './time.ts';

export type PunchKind = 'in' | 'out';

export interface Punch {
  id: string;
  employeeId: string;
  kind: PunchKind;
  at: number; // UTC ms
  /** What the employee said they worked on, typed at the kiosk. */
  note?: string | null;
}

export type FlagKind = 'missing_out' | 'missing_in' | 'long_shift' | 'open';

export interface Shift {
  inPunch: Punch | null;
  outPunch: Punch | null;
  flag: FlagKind | null;
  /** Milliseconds of this shift counted inside the period. */
  countedMs: number;
  /** Counted milliseconds per workweek of the period. */
  weekMs: [number, number];
  /** Where the counted part ends (period end or "now" for open shifts). */
  countedUntil: number | null;
}

export interface PeriodBounds {
  startMs: number;
  endMs: number;
  weeks: [{ startMs: number; endMs: number }, { startMs: number; endMs: number }];
}

export interface HoursOptions {
  period: PeriodBounds;
  nowMs: number;
  maxShiftHours: number;
  overtimeAfterHours?: number;
}

/** All amounts are hundredths of an hour (1234 = 12.34 h). */
export interface Hours {
  weeks: [number, number];
  overtimeWeeks: [number, number];
  regular: number;
  overtime: number;
  total: number;
}

export interface EmployeeHours extends Hours {
  shifts: Shift[];
  flagged: Shift[];
}

interface RawShift {
  inPunch: Punch | null;
  outPunch: Punch | null;
  flag: FlagKind | null;
}

export function sortPunches(punches: Punch[]): Punch[] {
  return [...punches].sort((a, b) => a.at - b.at || (a.kind === b.kind ? 0 : a.kind === 'in' ? -1 : 1));
}

/** Pair one employee's punches into shifts and flag what doesn't pair up. */
export function pairPunches(punches: Punch[], nowMs: number, maxShiftHours: number): RawShift[] {
  const maxMs = maxShiftHours * MS_HOUR;
  const out: RawShift[] = [];
  let open: Punch | null = null;
  for (const p of sortPunches(punches)) {
    if (p.kind === 'in') {
      if (open) out.push({ inPunch: open, outPunch: null, flag: 'missing_out' });
      open = p;
    } else if (open) {
      out.push({ inPunch: open, outPunch: p, flag: p.at - open.at > maxMs ? 'long_shift' : null });
      open = null;
    } else {
      out.push({ inPunch: null, outPunch: p, flag: 'missing_in' });
    }
  }
  if (open) {
    out.push({ inPunch: open, outPunch: null, flag: nowMs - open.at > maxMs ? 'missing_out' : 'open' });
  }
  return out;
}

const overlap = (a: number, b: number, s: number, e: number) => Math.max(0, Math.min(b, e) - Math.max(a, s));

/** Hundredths of an hour, rounded half up. */
export const toHundredths = (ms: number) => Math.round(ms / 36_000);

export function computeHours(punches: Punch[], opts: HoursOptions): EmployeeHours {
  const { period, nowMs, maxShiftHours } = opts;
  const otAfter = Math.round((opts.overtimeAfterHours ?? 40) * 100);
  const shifts: Shift[] = [];

  for (const r of pairPunches(punches, nowMs, maxShiftHours)) {
    let from: number | null = null;
    let to: number | null = null;
    if (r.inPunch && r.outPunch) {
      from = r.inPunch.at;
      to = r.outPunch.at;
    } else if (r.flag === 'open' && r.inPunch) {
      from = r.inPunch.at;
      to = Math.max(from, Math.min(nowMs, period.endMs));
    }

    const anchor = (r.inPunch ?? r.outPunch)!.at;
    const counted = from !== null && to !== null ? overlap(from, to, period.startMs, period.endMs) : 0;
    const anchoredHere = anchor >= period.startMs && anchor < period.endMs;
    if (counted === 0 && !anchoredHere) continue; // belongs to another period

    const weekMs: [number, number] =
      from !== null && to !== null
        ? [
            overlap(from, to, period.weeks[0].startMs, period.weeks[0].endMs),
            overlap(from, to, period.weeks[1].startMs, period.weeks[1].endMs)
          ]
        : [0, 0];
    shifts.push({
      ...r,
      countedMs: weekMs[0] + weekMs[1],
      weekMs,
      countedUntil: r.flag === 'open' ? to : null
    });
  }

  const weekMs = [0, 0];
  for (const s of shifts) {
    weekMs[0] += s.weekMs[0];
    weekMs[1] += s.weekMs[1];
  }
  const weeks: [number, number] = [toHundredths(weekMs[0]), toHundredths(weekMs[1])];
  const overtimeWeeks: [number, number] = [Math.max(0, weeks[0] - otAfter), Math.max(0, weeks[1] - otAfter)];
  const total = weeks[0] + weeks[1];
  const overtime = overtimeWeeks[0] + overtimeWeeks[1];

  return {
    weeks,
    overtimeWeeks,
    total,
    overtime,
    regular: total - overtime,
    shifts,
    flagged: shifts.filter((s) => s.flag !== null)
  };
}

/** 1234 -> '12.34' */
export function formatHundredths(h: number): string {
  const sign = h < 0 ? '-' : '';
  const a = Math.abs(h);
  return `${sign}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}
