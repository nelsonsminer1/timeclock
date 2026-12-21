// Hours by client. Employees write the client and their time in the work note:
//   "Smith 3 hrs, Jones 5 hrs"     hours (also 2.5h, 2h 30m, 1:30 hrs, 45 min)
//   "Smith 7-11, Jones 11:30-4"    start and finish times (am/pm optional)
//   "Smith"                        one client with no time: the whole shift
// A description may follow the time ("Smith 3h brakes, Jones 5h oil change").
//
// Each shift's counted hours are split between its clients. Whatever can't be
// given to a client stays "not given to a client", so client totals plus that
// always equal the payroll total. Notes that can't be read, or whose hours
// don't match the shift, are listed for the admin to check and fix.

export interface NoteAmount {
  /** The client as written. */
  name: string;
  /** Minutes stated in the note. */
  minutes: number;
}

export interface ParsedNote {
  amounts: NoteAmount[];
  /** Client names written without any time. */
  bare: string[];
  /** Something that looked like a time but couldn't be read. */
  unreadable: string | null;
}

// Longest spellings first, and not followed by a letter ("hrs", not "h" + "rs").
const UNIT_H = '(?:hours|hour|hrs|hr|h)(?![a-z])';
const UNIT_M = '(?:minutes|minute|mins|min|m)(?![a-z])';
const TIME = '(\\d{1,2})(?::(\\d{2}))?\\s*(?:(am|pm|a\\.m\\.|p\\.m\\.|a|p)(?![a-z]))?';
// Order matters: ranges, then hours with units, then minutes, then a bare number.
const AMOUNT = new RegExp(
  [
    `(?<range>${TIME}\\s*(?:-|–|—|to|till|until)\\s*${TIME})`,
    `(?<hm>(\\d{1,2}):(\\d{2})\\s*${UNIT_H})`,
    `(?<hours>(\\d+(?:\\.\\d+)?)\\s*${UNIT_H}(?:\\s*(\\d{1,2})\\s*${UNIT_M}|\\d{2}(?![\\d:]))?)`,
    `(?<mins>(\\d+)\\s*${UNIT_M})`,
    `(?<bareNum>(?<![\\d:])\\d+(?:\\.\\d+)?(?![\\d:]))`
  ].join('|'),
  'gi'
);
const RANGE_PARTS = new RegExp(`^${TIME}\\s*(?:-|–|—|to|till|until)\\s*${TIME}$`, 'i');

/** Minutes between two clock times, choosing am/pm that makes sense. */
export function rangeMinutes(text: string): number | null {
  const m = RANGE_PARTS.exec(text.trim());
  if (!m) return null;
  const options = (h: string, min: string | undefined, mer: string | undefined): number[] => {
    const hour = Number(h);
    const mm = min ? Number(min) : 0;
    if (hour > 23 || mm > 59) return [];
    const ap = mer?.toLowerCase()[0];
    if (ap === 'a' || ap === 'p') {
      if (hour < 1 || hour > 12) return [];
      return [((hour % 12) + (ap === 'p' ? 12 : 0)) * 60 + mm];
    }
    if (hour > 12 || hour === 0) return [hour * 60 + mm];
    return [(hour % 12) * 60 + mm, ((hour % 12) + 12) * 60 + mm];
  };
  const starts = options(m[1], m[2], m[3]);
  const ends = options(m[4], m[5], m[6]);
  let best: number | null = null;
  for (const s of starts) {
    for (const e of ends) {
      let d = e - s;
      if (d <= 0) d += 24 * 60;
      if (d > 0 && (best === null || d < best)) best = d;
    }
  }
  return best !== null && best <= 16 * 60 ? best : null;
}

function amountMinutes(g: Record<string, string | undefined>): number | null {
  if (g.range) return rangeMinutes(g.range);
  if (g.hm) {
    const [, h, m] = /(\d{1,2}):(\d{2})/.exec(g.hm)!;
    return Number(m) < 60 ? Number(h) * 60 + Number(m) : null;
  }
  if (g.hours) {
    const n = /^(\d+(?:\.\d+)?)/.exec(g.hours)![1];
    const extra = /(?:hours|hour|hrs|hr|h)\s*(\d{1,2})\s*(?:minutes|minute|mins|min|m)?\s*$/i.exec(g.hours);
    if (extra && Number(extra[1]) > 59) return null;
    return Math.round(Number(n) * 60) + (extra ? Number(extra[1]) : 0);
  }
  if (g.mins) return Number(/^\d+/.exec(g.mins)![0]);
  if (g.bareNum) {
    const n = Number(g.bareNum);
    return n > 0 && n <= 16 ? Math.round(n * 60) : null;
  }
  return null;
}

const CONNECTOR = /\b(?:and|then|plus)\b/gi;

/** Tidy a client name as written: drop leading "for"/"at"/"client:", and punctuation at the ends. */
export function cleanName(raw: string): string {
  let s = raw.replace(/\s+/g, ' ').trim();
  s = s.replace(/^[\s\-–—:;,.()&+/]+|[\s\-–—:;,.()&+/]+$/g, '');
  s = s.replace(/^(?:for|at|with|client|customer|job)\b[\s:.-]*/i, '');
  s = s.replace(/\s+(?:from|for|at|worked|was|is)$/i, '');
  s = s.replace(/^[\s\-–—:;,.()&+/]+|[\s\-–—:;,.()&+/]+$/g, '');
  return s;
}

/** How names are matched: case, punctuation and a trailing "s" / "'s" don't matter. */
export function clientKey(name: string): string {
  return cleanName(name)
    .toLowerCase()
    .replace(/['’]s\b/g, '')
    .replace(/['’.]/g, '')
    .replace(/[^a-z0-9& ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/s$/, '');
}

const isName = (s: string) => /[a-z]/i.test(s) && !/\d/.test(s);

export function parseNote(note: string | null | undefined): ParsedNote {
  const out: ParsedNote = { amounts: [], bare: [], unreadable: null };
  const text = (note ?? '').replace(/[–—]/g, '-');
  // Pieces: one per client, usually. " / " joins the clock-in and clock-out notes.
  for (const piece of text.split(/\s+\/\s+|[\n;,]/)) {
    if (!piece.trim()) continue;
    const found: { start: number; end: number; minutes: number | null; text: string }[] = [];
    AMOUNT.lastIndex = 0;
    for (let m = AMOUNT.exec(piece); m; m = AMOUNT.exec(piece)) {
      found.push({ start: m.index, end: m.index + m[0].length, minutes: amountMinutes(m.groups ?? {}), text: m[0] });
    }
    if (found.length === 0) {
      // No time: maybe a client for the whole shift ("Smith" or "Smith - brakes"),
      // maybe just a description. Long text without a separator is a description.
      const head = piece.split(/\s[-:]\s|:\s/)[0];
      const name = cleanName(head);
      if (name && isName(name) && name.split(' ').length <= 4) out.bare.push(name);
      else if (/\d/.test(piece)) out.unreadable ??= piece.trim();
      continue;
    }
    let prevEnd = 0;
    for (const f of found) {
      let between = piece.slice(prevEnd, f.start);
      // "… brakes and Jones 5h": a later name is after the last "and".
      // (Not the first one, so "Smith and Sons 3h" stays whole.)
      if (prevEnd > 0) {
        const parts = between.split(CONNECTOR);
        between = parts[parts.length - 1];
      }
      let name = cleanName(between);
      if (!name && prevEnd === 0) {
        // Time first: "3h Smith". Take the words after the time.
        name = cleanName(piece.slice(f.end).split(CONNECTOR)[0].split(/\s[-:]\s/)[0]);
      }
      if (f.minutes === null) out.unreadable ??= f.text.trim();
      else if (name && isName(name)) out.amounts.push({ name, minutes: f.minutes });
      else if (!out.unreadable) out.unreadable = piece.trim();
      prevEnd = f.end;
    }
  }
  return out;
}

export interface ClientShare {
  key: string;
  name: string;
  hours: number; // hundredths
}

export interface ShiftSplit {
  shares: ClientShare[];
  unassigned: number; // hundredths
  problem: string | null;
}

const fmt = (h: number) => (h / 100).toFixed(2).replace(/\.?0+$/, '') || '0';

/** Split a whole number of hundredths in proportion to weights; parts add up exactly. */
function apportion(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / sum);
  const out = raw.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, f: r - Math.floor(r) })).sort((a, b) => b.f - a.f);
  for (const { i } of order) {
    if (left <= 0) break;
    out[i]++;
    left--;
  }
  return out;
}

/**
 * Split one shift's counted hours between the clients in its note.
 * countedHours: hundredths counted for payroll. lengthMs: full shift length if
 * known (both punches), so a shift only partly in the period is scaled.
 */
export function splitShift(note: string | null | undefined, countedHours: number, lengthMs: number | null): ShiftSplit {
  if (countedHours <= 0) return { shares: [], unassigned: 0, problem: null };
  const none = (problem: string): ShiftSplit => ({ shares: [], unassigned: countedHours, problem });
  if (!note?.trim()) return none('No note, so no client');
  const p = parseNote(note);

  if (p.amounts.length === 0) {
    const keys = new Map(p.bare.map((n) => [clientKey(n), n]));
    if (p.unreadable) return none(`Couldn’t read “${p.unreadable}”`);
    if (keys.size === 1) {
      const [[key, name]] = [...keys];
      return { shares: [{ key, name, hours: countedHours }], unassigned: 0, problem: null };
    }
    if (keys.size > 1) return none(`Couldn’t tell the client (${[...keys.values()].join(', ')}). Add hours, like “${[...keys.values()][0]} 8h”`);
    return none('No client name found');
  }

  // Merge repeats of the same client.
  const merged = new Map<string, { name: string; minutes: number }>();
  for (const a of p.amounts) {
    const k = clientKey(a.name);
    const m = merged.get(k);
    if (m) m.minutes += a.minutes;
    else merged.set(k, { name: a.name, minutes: a.minutes });
  }
  const list = [...merged].map(([key, v]) => ({ key, ...v }));
  const statedMin = list.reduce((a, b) => a + b.minutes, 0);
  // Full-shift scale: a shift only partly inside this period counts its part.
  const shiftMin = lengthMs !== null && lengthMs > 0 ? lengthMs / 60_000 : (countedHours * 60) / 100;
  const scale = (countedHours * 60) / 100 / shiftMin; // 1 unless partly counted
  const stated = Math.round(((statedMin * scale) / 60) * 100);
  const tolerance = 25; // 15 minutes
  let problem: string | null = p.unreadable ? `Couldn’t read “${p.unreadable}”` : null;

  if (Math.abs(stated - countedHours) <= tolerance || stated > countedHours) {
    if (stated > countedHours + tolerance) problem ??= `Note adds up to ${fmt(Math.round((statedMin / 60) * 100))} h, but the shift is ${fmt(Math.round(shiftMin / 0.6))} h`;
    const parts = apportion(countedHours, list.map((c) => c.minutes));
    return { shares: list.map((c, i) => ({ key: c.key, name: c.name, hours: parts[i] })), unassigned: 0, problem };
  }
  const parts = apportion(stated, list.map((c) => c.minutes));
  const unassigned = countedHours - stated;
  problem ??= `${fmt(unassigned)} h not given to a client (note adds up to ${fmt(Math.round((statedMin / 60) * 100))} h, shift is ${fmt(Math.round(shiftMin / 0.6))} h)`;
  return { shares: list.map((c, i) => ({ key: c.key, name: c.name, hours: parts[i] })), unassigned, problem };
}

/** Edit distance where swapping two neighbouring letters counts as one, for spotting "Smtih" next to "Smith". */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

export function looksAlike(a: string, b: string): boolean {
  if (a === b) return false;
  const n = Math.min(a.length, b.length);
  if (n < 4) return false;
  return editDistance(a, b) <= (n >= 8 ? 2 : 1);
}
