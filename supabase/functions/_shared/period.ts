// Biweekly pay periods. The admin picks the first day of any one pay period
// (the "anchor"); every period is 14 local days from there, forwards or back.
// Each period is two 7-day workweeks that start on the same weekday as the
// period, which is what weekly overtime is measured against.

import { addDays, daysBetween, localDate, zonedToUtc } from './time.ts';

export const PERIOD_DAYS = 14;

export interface Week {
  start: string; // first local day, 'YYYY-MM-DD'
  end: string; // last local day (inclusive)
  startMs: number; // local midnight at the start of `start`
  endMs: number; // local midnight after `end` (exclusive)
}

export interface Period extends Week {
  index: number; // 0 = the anchor period
  weeks: [Week, Week];
}

function week(start: string, timeZone: string): Week {
  const end = addDays(start, 6);
  return {
    start,
    end,
    startMs: zonedToUtc(start, '00:00', timeZone),
    endMs: zonedToUtc(addDays(start, 7), '00:00', timeZone)
  };
}

export function periodByIndex(anchor: string, index: number, timeZone: string): Period {
  const start = addDays(anchor, index * PERIOD_DAYS);
  const w1 = week(start, timeZone);
  const w2 = week(addDays(start, 7), timeZone);
  return { index, start, end: w2.end, startMs: w1.startMs, endMs: w2.endMs, weeks: [w1, w2] };
}

/** The pay period that contains the local date `date`. */
export function periodForDate(anchor: string, date: string, timeZone: string): Period {
  return periodByIndex(anchor, Math.floor(daysBetween(anchor, date) / PERIOD_DAYS), timeZone);
}

export function currentPeriod(anchor: string, nowMs: number, timeZone: string): Period {
  return periodForDate(anchor, localDate(nowMs, timeZone), timeZone);
}

/** The most recent pay period that has fully ended by `nowMs`. */
export function lastCompletedPeriod(anchor: string, nowMs: number, timeZone: string): Period {
  const cur = currentPeriod(anchor, nowMs, timeZone);
  return periodByIndex(anchor, cur.index - 1, timeZone);
}
