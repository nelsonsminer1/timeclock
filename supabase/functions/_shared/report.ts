// Builds the pay-period report from punches, and renders it as CSV, Google
// Sheet rows and a PDF. Pure functions only: no network, no clock.

import { clientKey, looksAlike, splitShift } from './clients.ts';
import { computeHours, formatHundredths, toHundredths, type FlagKind, type Hours, type Punch, type Shift } from './hours.ts';
import type { Period } from './period.ts';
import { PdfDoc } from './pdf.ts';
import { formatDate, formatDay, formatDayTime, formatShortDate, formatTime, localDate, zonedToUtc } from './time.ts';

export interface ReportEmployee {
  id: string;
  name: string;
  active: boolean;
}

export interface ReportInput {
  companyName: string;
  timeZone: string;
  period: Period;
  employees: ReportEmployee[];
  /** Every punch from a couple of days before the period to a couple after. */
  punches: Punch[];
  nowMs: number;
  maxShiftHours: number;
  overtimeAfterHours?: number;
  /** Add up hours per client from the work notes ("Smith 3 hrs, Jones 7-11"). */
  clientHours?: boolean;
}

export interface ReportRow {
  employeeId: string;
  name: string;
  hours: Hours;
  reviewCount: number;
}

export interface ReviewItem {
  employeeId: string;
  name: string;
  flag: FlagKind;
  at: number;
  text: string;
}

export interface ShiftLine {
  employeeId: string;
  name: string;
  date: string; // local 'YYYY-MM-DD' of the clock-in (or the lone clock-out)
  clockIn: string;
  clockOut: string;
  hours: number; // hundredths
  /** Status: a problem to fix, or why only part of the shift counted. */
  note: string;
  /** What the employee said they worked on (clock-in and clock-out notes). */
  workNotes: string;
  inPunchId: string | null;
  outPunchId: string | null;
  inNote: string | null;
  outNote: string | null;
}

export interface EmployeeHours {
  employeeId: string;
  name: string;
  hours: number; // hundredths
}

export interface ClientRow {
  key: string;
  name: string;
  hours: number; // hundredths
  byEmployee: EmployeeHours[];
}

/** A shift whose note needs a look before the client totals are right. */
export interface ClientCheck {
  shift: ShiftLine;
  problem: string;
}

export interface ClientReport {
  rows: ClientRow[];
  /** Hours no client could be found for. */
  unassigned: number;
  unassignedBy: EmployeeHours[];
  /** Equals the payroll total: client hours plus unassigned. */
  total: number;
  checks: ClientCheck[];
}

export interface Report {
  companyName: string;
  timeZone: string;
  period: Period;
  generatedAt: number;
  rows: ReportRow[];
  totals: Hours;
  review: ReviewItem[];
  shifts: ShiftLine[];
  /** Only when hours by client is turned on. */
  clients?: ClientReport;
}

export const FLAG_LABEL: Record<FlagKind, string> = {
  missing_out: 'Missing clock-out',
  missing_in: 'Missing clock-in',
  long_shift: 'Very long shift',
  open: 'Still clocked in'
};

/** One sentence an admin can act on. */
export function describeShiftFlag(s: Shift, timeZone: string, maxShiftHours: number): string {
  const inAt = s.inPunch?.at;
  const outAt = s.outPunch?.at;
  switch (s.flag) {
    case 'missing_out':
      return `Clocked in ${formatDayTime(inAt!, timeZone)} with no clock-out. Not counted until it's fixed.`;
    case 'missing_in':
      return `Clocked out ${formatDayTime(outAt!, timeZone)} with no clock-in. Not counted until it's fixed.`;
    case 'long_shift':
      return `Shift of ${formatHundredths(toHundredths(outAt! - inAt!))} h (${formatDayTime(inAt!, timeZone)} to ${formatDayTime(outAt!, timeZone)}) is over ${maxShiftHours} h. Counted; please check.`;
    case 'open':
      return `Still clocked in since ${formatDayTime(inAt!, timeZone)}. Counted up to ${formatDayTime(s.countedUntil!, timeZone)}; please check.`;
    default:
      return '';
  }
}

const zero = (): Hours => ({ weeks: [0, 0], overtimeWeeks: [0, 0], regular: 0, overtime: 0, total: 0 });

export function buildReport(input: ReportInput): Report {
  const { timeZone, period } = input;
  const byEmployee = new Map<string, Punch[]>();
  for (const p of input.punches) {
    const list = byEmployee.get(p.employeeId);
    if (list) list.push(p);
    else byEmployee.set(p.employeeId, [p]);
  }

  const rows: ReportRow[] = [];
  const review: ReviewItem[] = [];
  const shifts: ShiftLine[] = [];
  const splits: Split[] = [];
  const totals = zero();

  const employees = [...input.employees].sort((a, b) => a.name.localeCompare(b.name));
  for (const e of employees) {
    const h = computeHours(byEmployee.get(e.id) ?? [], {
      period,
      nowMs: input.nowMs,
      maxShiftHours: input.maxShiftHours,
      overtimeAfterHours: input.overtimeAfterHours
    });
    if (!e.active && h.shifts.length === 0) continue;

    rows.push({ employeeId: e.id, name: e.name, hours: h, reviewCount: h.flagged.length });
    for (let i = 0; i < 2; i++) {
      totals.weeks[i] += h.weeks[i];
      totals.overtimeWeeks[i] += h.overtimeWeeks[i];
    }
    totals.regular += h.regular;
    totals.overtime += h.overtime;
    totals.total += h.total;

    for (const s of h.shifts) {
      const anchor = (s.inPunch ?? s.outPunch)!.at;
      if (s.flag) {
        review.push({
          employeeId: e.id,
          name: e.name,
          flag: s.flag,
          at: anchor,
          text: describeShiftFlag(s, timeZone, input.maxShiftHours)
        });
      }
      shifts.push({
        employeeId: e.id,
        name: e.name,
        date: localDate(anchor, timeZone),
        clockIn: s.inPunch ? formatTime(s.inPunch.at, timeZone) : '—',
        clockOut: s.outPunch ? clockOutLabel(s.inPunch?.at ?? null, s.outPunch.at, timeZone) : '—',
        hours: toHundredths(s.countedMs),
        note: shiftNote(s),
        workNotes: workNotes(s),
        inPunchId: s.inPunch?.id ?? null,
        outPunchId: s.outPunch?.id ?? null,
        inNote: s.inPunch?.note ?? null,
        outNote: s.outPunch?.note ?? null
      });
      if (input.clientHours) {
        splits.push({
          line: shifts[shifts.length - 1],
          employeeTotal: h.total,
          split: splitShift(workNotes(s), toHundredths(s.countedMs), s.inPunch && s.outPunch ? s.outPunch.at - s.inPunch.at : null)
        });
      }
    }
  }

  const report: Report = { companyName: input.companyName, timeZone, period, generatedAt: input.nowMs, rows, totals, review, shifts };
  if (input.clientHours) report.clients = clientReport(splits);
  return report;
}

interface Split {
  line: ShiftLine;
  employeeTotal: number;
  split: ReturnType<typeof splitShift>;
}

function clientReport(splits: Split[]): ClientReport {
  // Payroll rounds per workweek, shifts are rounded one by one: move the odd
  // hundredth or two onto each person's largest share, so the totals agree.
  const byEmp = new Map<string, Split[]>();
  for (const sp of splits) byEmp.set(sp.line.employeeId, [...(byEmp.get(sp.line.employeeId) ?? []), sp]);
  for (const list of byEmp.values()) {
    const sum = list.reduce((a, sp) => a + sp.line.hours, 0);
    const diff = list[0].employeeTotal - sum;
    if (diff === 0 || Math.abs(diff) > list.length) continue;
    let best: { hours: number } | null = null;
    for (const sp of list) for (const sh of sp.split.shares) if (!best || sh.hours > best.hours) best = sh;
    if (best && best.hours + diff >= 0) best.hours += diff;
    else list[0].split.unassigned += diff;
  }

  // Add up per client, using the most common spelling of each name.
  const clients = new Map<string, { names: Map<string, number>; hours: number; emp: Map<string, EmployeeHours> }>();
  const unassignedBy = new Map<string, EmployeeHours>();
  const add = (m: Map<string, EmployeeHours>, line: ShiftLine, hours: number) => {
    const e = m.get(line.employeeId) ?? { employeeId: line.employeeId, name: line.name, hours: 0 };
    e.hours += hours;
    m.set(line.employeeId, e);
  };
  let unassigned = 0;
  for (const { line, split } of splits) {
    for (const sh of split.shares) {
      const c = clients.get(sh.key) ?? { names: new Map(), hours: 0, emp: new Map() };
      c.hours += sh.hours;
      c.names.set(sh.name, (c.names.get(sh.name) ?? 0) + 1);
      add(c.emp, line, sh.hours);
      clients.set(sh.key, c);
    }
    if (split.unassigned) {
      unassigned += split.unassigned;
      add(unassignedBy, line, split.unassigned);
    }
  }
  const nameOf = (names: Map<string, number>) => [...names].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
  const rows: ClientRow[] = [...clients]
    .map(([key, c]) => ({ key, name: nameOf(c.names), hours: c.hours, byEmployee: [...c.emp.values()].filter((e) => e.hours).sort((a, b) => a.name.localeCompare(b.name)) }))
    .filter((c) => c.hours)
    .sort((a, b) => a.name.localeCompare(b.name));

  // Notes to check: unreadable or not adding up, and names that look like a typo of another client.
  const checks: ClientCheck[] = splits.filter((sp) => sp.split.problem).map((sp) => ({ shift: sp.line, problem: sp.split.problem! }));
  for (const a of rows) {
    const like = rows.find((b) => b !== a && b.hours >= a.hours && looksAlike(a.key, b.key));
    if (!like) continue;
    for (const sp of splits) {
      if (!sp.split.shares.some((sh) => sh.key === a.key) || checks.some((c) => c.shift === sp.line)) continue;
      checks.push({ shift: sp.line, problem: `“${a.name}” looks like “${like.name}”` });
    }
  }
  checks.sort((x, y) => x.shift.name.localeCompare(y.shift.name) || x.shift.date.localeCompare(y.shift.date));
  return {
    rows,
    unassigned,
    unassignedBy: [...unassignedBy.values()].filter((e) => e.hours).sort((a, b) => a.name.localeCompare(b.name)),
    total: rows.reduce((a, c) => a + c.hours, 0) + unassigned,
    checks
  };
}

/** Group key of a client name, exported for the screens. */
export { clientKey };

function clockOutLabel(inAt: number | null, outAt: number, timeZone: string): string {
  if (inAt !== null && localDate(inAt, timeZone) !== localDate(outAt, timeZone)) {
    return `${formatDay(outAt, timeZone)}, ${formatTime(outAt, timeZone)}`;
  }
  return formatTime(outAt, timeZone);
}

/** The clock-in and clock-out notes of a shift, joined. */
export function workNotes(s: Pick<Shift, 'inPunch' | 'outPunch'>): string {
  return [s.inPunch?.note, s.outPunch?.note]
    .map((n) => (n ?? '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' / ');
}

function shiftNote(s: Shift): string {
  if (s.flag) return FLAG_LABEL[s.flag];
  if (s.inPunch && s.outPunch && s.countedMs < s.outPunch.at - s.inPunch.at) {
    return 'Crosses pay periods: only this period’s part counted';
  }
  return '';
}

// ---------- naming ----------

export function periodLabel(p: Period): string {
  return `${formatDate(p.start)} – ${formatDate(p.end)}`;
}

export function weekLabel(p: Period, i: 0 | 1): string {
  const w = p.weeks[i];
  return `Week ${i + 1} (${formatShortDate(w.start)}–${formatShortDate(w.end)})`;
}

/** Google Sheet tab name, e.g. '2026-12-07 to 2026-12-20'. */
export function sheetTabName(p: Period): string {
  return `${p.start} to ${p.end}`;
}

export function fileBase(p: Period): string {
  return `hours-${p.start}-to-${p.end}`;
}

// ---------- CSV ----------

export function csvField(v: string | number): string {
  let s = String(v);
  // Stop spreadsheet apps from running a name like "=HYPERLINK(...)" as a formula.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: (string | number)[][]): string {
  return rows.map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}

const hrs = formatHundredths;

export function summaryCsv(r: Report): string {
  const rows: (string | number)[][] = [
    ['Employee', `${weekLabel(r.period, 0)} hours`, `${weekLabel(r.period, 1)} hours`, 'Regular hours', 'Overtime hours', 'Total hours', 'Items to review']
  ];
  for (const row of r.rows) {
    const h = row.hours;
    rows.push([row.name, hrs(h.weeks[0]), hrs(h.weeks[1]), hrs(h.regular), hrs(h.overtime), hrs(h.total), row.reviewCount]);
  }
  const t = r.totals;
  rows.push(['Total', hrs(t.weeks[0]), hrs(t.weeks[1]), hrs(t.regular), hrs(t.overtime), hrs(t.total), r.review.length]);
  return toCsv(rows);
}

export function shiftsCsv(r: Report): string {
  const rows: (string | number)[][] = [['Employee', 'Date', 'Clock in', 'Clock out', 'Hours counted', 'Status', 'Work notes']];
  for (const s of r.shifts) rows.push([s.name, s.date, s.clockIn, s.clockOut, hrs(s.hours), s.note, s.workNotes]);
  return toCsv(rows);
}

/** Hours by client: a total line per client, then each employee's part. */
export function clientsCsv(r: Report): string {
  const rows: (string | number)[][] = [['Client', 'Employee', 'Hours']];
  const c = r.clients;
  if (c) {
    for (const row of c.rows) {
      rows.push([row.name, 'All employees', hrs(row.hours)]);
      for (const e of row.byEmployee) rows.push([row.name, e.name, hrs(e.hours)]);
    }
    if (c.unassigned) {
      rows.push([NOT_GIVEN, 'All employees', hrs(c.unassigned)]);
      for (const e of c.unassignedBy) rows.push([NOT_GIVEN, e.name, hrs(e.hours)]);
    }
    rows.push(['Total', 'All employees', hrs(c.total)]);
  }
  return toCsv(rows);
}

export const NOT_GIVEN = 'Not given to a client';

// ---------- Google Sheet ----------

const num = (h: number) => h / 100;

export function sheetRows(r: Report): (string | number)[][] {
  const out: (string | number)[][] = [
    [`${r.companyName}: payroll hours`],
    ['Pay period', periodLabel(r.period)],
    ['Generated', formatDayTime(r.generatedAt, r.timeZone) + ` (${r.timeZone})`],
    [],
    ['Employee', weekLabel(r.period, 0), weekLabel(r.period, 1), 'Regular', 'Overtime', 'Total', 'Items to review']
  ];
  for (const row of r.rows) {
    const h = row.hours;
    out.push([row.name, num(h.weeks[0]), num(h.weeks[1]), num(h.regular), num(h.overtime), num(h.total), row.reviewCount]);
  }
  const t = r.totals;
  out.push(['Total', num(t.weeks[0]), num(t.weeks[1]), num(t.regular), num(t.overtime), num(t.total), r.review.length]);
  out.push([]);
  out.push(['Needs review']);
  if (r.review.length === 0) out.push(['Nothing to review.']);
  for (const item of r.review) out.push([item.name, item.text]);
  out.push([]);
  out.push(['Shifts']);
  out.push(['Employee', 'Date', 'Clock in', 'Clock out', 'Hours counted', 'Status', 'Work notes']);
  for (const s of r.shifts) out.push([s.name, s.date, s.clockIn, s.clockOut, num(s.hours), s.note, s.workNotes]);
  if (r.clients) {
    out.push([]);
    out.push(['Hours by client']);
    out.push(['Client', 'Employee', 'Hours']);
    for (const row of r.clients.rows) {
      out.push([row.name, 'All employees', num(row.hours)]);
      for (const e of row.byEmployee) out.push([row.name, e.name, num(e.hours)]);
    }
    if (r.clients.unassigned) out.push([NOT_GIVEN, 'All employees', num(r.clients.unassigned)]);
    if (r.clients.checks.length) {
      out.push([]);
      out.push(['Notes to check']);
      for (const ch of r.clients.checks) out.push([ch.shift.name, ch.shift.date, ch.shift.workNotes, ch.problem]);
    }
  }
  return out;
}

/** Row indexes (0-based) of header rows, for bold formatting. */
export function sheetHeaderRows(rows: (string | number)[][]): number[] {
  return rows
    .map((row, i) => ({ row, i }))
    .filter(({ row, i }) => i === 0 || ['Employee', 'Needs review', 'Shifts', 'Total', 'Hours by client', 'Client', 'Notes to check'].includes(String(row[0])))
    .map(({ i }) => i);
}

// ---------- PDF ----------

/** Break text into lines that fit maxWidth; very long words are split. */
function wrap(doc: PdfDoc, text: string, maxWidth: number, size: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (let w of text.split(/\s+/).filter(Boolean)) {
    while (doc.textWidth(w, size) > maxWidth) {
      let cut = w.length - 1;
      while (cut > 1 && doc.textWidth(w.slice(0, cut), size) > maxWidth) cut--;
      if (line) lines.push(line);
      lines.push(w.slice(0, cut));
      line = '';
      w = w.slice(cut);
    }
    const next = line ? `${line} ${w}` : w;
    if (doc.textWidth(next, size) > maxWidth) {
      lines.push(line);
      line = w;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

export function summaryPdf(r: Report): Uint8Array {
  const doc = new PdfDoc();
  const L = 48;
  const R = doc.width - 48;
  const blue: [number, number, number] = [0.04, 0.35, 1];
  const gray: [number, number, number] = [0.4, 0.4, 0.4];
  const cols = [R - 300, R - 240, R - 180, R - 120, R - 60, R]; // right edges of number columns
  let y = 0;

  const header = (first: boolean) => {
    doc.rect(0, 0, doc.width, 8, blue);
    y = 56;
    doc.text(L, y, first ? `${r.companyName}: payroll hours` : `${r.companyName}: payroll hours (continued)`, { size: 18, bold: true });
    y += 20;
    doc.text(L, y, `Pay period ${periodLabel(r.period)}`, { size: 11 });
    doc.text(R, y, `Generated ${formatDayTime(r.generatedAt, r.timeZone)}`, { size: 9, align: 'right', color: gray });
    y += 30;
  };
  const ensure = (space: number) => {
    if (y + space > doc.height - 56) {
      doc.addPage();
      header(false);
    }
  };
  const tableHead = () => {
    // Week columns get two lines: "Week 1" over a short date range.
    const range = (i: 0 | 1) => {
      const w = r.period.weeks[i];
      const [, sm] = w.start.split('-');
      const [, em, ed] = w.end.split('-');
      return sm === em ? `${formatShortDate(w.start)}–${Number(ed)}` : `${formatShortDate(w.start)}–${formatShortDate(w.end)}`;
    };
    y += 4;
    doc.text(L, y, 'Employee', { size: 9, bold: true });
    ['Week 1', 'Week 2', 'Regular', 'Overtime', 'Total', 'Review'].forEach((h, i) =>
      doc.text(cols[i], i < 2 ? y - 10 : y, h, { size: 9, bold: true, align: 'right' })
    );
    doc.text(cols[0], y, range(0), { size: 8, align: 'right', color: gray });
    doc.text(cols[1], y, range(1), { size: 8, align: 'right', color: gray });
    y += 6;
    doc.line(L, y, R, y, 1.25);
    y += 15;
  };

  header(true);
  tableHead();
  for (const row of r.rows) {
    ensure(18);
    const h = row.hours;
    doc.text(L, y, doc.fit(row.name, cols[0] - L - 70, 10), { size: 10 });
    [h.weeks[0], h.weeks[1], h.regular, h.overtime, h.total].forEach((v, i) =>
      doc.text(cols[i], y, hrs(v), { size: 10, align: 'right', bold: i === 4 })
    );
    if (row.reviewCount) doc.text(cols[5], y, String(row.reviewCount), { size: 10, align: 'right', bold: true, color: [0.78, 0, 0.12] });
    y += 6;
    doc.line(L, y, R, y, 0.5, 0.8);
    y += 13;
  }
  ensure(24);
  const t = r.totals;
  doc.text(L, y, 'Total', { size: 10, bold: true });
  [t.weeks[0], t.weeks[1], t.regular, t.overtime, t.total].forEach((v, i) =>
    doc.text(cols[i], y, hrs(v), { size: 10, align: 'right', bold: true })
  );
  if (r.review.length) doc.text(cols[5], y, String(r.review.length), { size: 10, align: 'right', bold: true });
  y += 10;
  doc.text(L, y + 12, 'Overtime is hours over 40 in each workweek. Hours are rounded to hundredths.', { size: 8, color: gray });
  y += 40;

  ensure(40);
  doc.text(L, y, r.review.length ? 'Needs review' : 'Nothing needs review.', { size: 13, bold: true });
  y += 18;
  for (const item of r.review) {
    const lines = wrap(doc, `${item.name}: ${item.text}`, R - L - 12, 9.5);
    ensure(lines.length * 13 + 4);
    doc.text(L, y, '•', { size: 9.5 });
    for (const l of lines) {
      doc.text(L + 12, y, l, { size: 9.5 });
      y += 13;
    }
    y += 4;
  }

  // Every clock-in and clock-out, grouped by employee.
  if (r.shifts.length) {
    doc.addPage();
    header(false);
    doc.text(L, y, 'Clock-ins and clock-outs', { size: 13, bold: true });
    y += 22;
    const c = { date: L, in: L + 80, out: L + 160, hours: L + 300, note: L + 316 };
    const shiftHead = () => {
      doc.text(c.date, y, 'Date', { size: 8.5, bold: true, color: gray });
      doc.text(c.in, y, 'Clock in', { size: 8.5, bold: true, color: gray });
      doc.text(c.out, y, 'Clock out', { size: 8.5, bold: true, color: gray });
      doc.text(c.hours, y, 'Hours', { size: 8.5, bold: true, color: gray, align: 'right' });
      doc.text(c.note, y, 'Status', { size: 8.5, bold: true, color: gray });
      y += 14;
    };
    let current = '';
    for (const s of r.shifts) {
      if (s.employeeId !== current) {
        current = s.employeeId;
        ensure(52);
        y += 6;
        const row = r.rows.find((x) => x.employeeId === s.employeeId);
        doc.text(L, y, s.name, { size: 11, bold: true });
        if (row) doc.text(R, y, `${hrs(row.hours.total)} h`, { size: 10, bold: true, align: 'right' });
        y += 5;
        doc.line(L, y, R, y, 1);
        y += 13;
        shiftHead();
      } else if (y + 15 > doc.height - 56) {
        ensure(15);
        doc.text(L, y, `${s.name} (continued)`, { size: 11, bold: true });
        y += 16;
        shiftHead();
      }
      const flagged = s.note && Object.values(FLAG_LABEL).includes(s.note);
      const red: [number, number, number] = [0.78, 0, 0.12];
      doc.text(c.date, y, formatDay(zonedToUtc(s.date, '12:00', r.timeZone), r.timeZone), { size: 9.5 });
      doc.text(c.in, y, s.clockIn, { size: 9.5, color: s.clockIn === '—' ? red : undefined });
      doc.text(c.out, y, doc.fit(s.clockOut, c.hours - c.out - 30, 9.5), { size: 9.5, color: s.clockOut === '—' ? red : undefined });
      doc.text(c.hours, y, hrs(s.hours), { size: 9.5, align: 'right' });
      if (s.note) doc.text(c.note, y, doc.fit(s.note, R - c.note, 8.5), { size: 8.5, color: flagged ? red : gray, bold: !!flagged });
      y += 15;
      if (s.workNotes) {
        // The work notes, in full, on their own lines under the shift.
        const lines = wrap(doc, s.workNotes, R - c.in, 9);
        for (const l of lines) {
          ensure(12);
          doc.text(c.in, y - 3, l, { size: 9, color: gray });
          y += 12;
        }
        y += 3;
      }
    }
  }
  // Hours by client, and the notes to check.
  const c = r.clients;
  if (c) {
    doc.addPage();
    header(false);
    doc.text(L, y, 'Hours by client', { size: 13, bold: true });
    y += 22;
    const line = (left: string, hours: number, o: { bold?: boolean; indent?: number; color?: [number, number, number] } = {}) => {
      ensure(16);
      doc.text(L + (o.indent ?? 0), y, doc.fit(left, R - L - 90 - (o.indent ?? 0), o.bold ? 10.5 : 9.5, o.bold), { size: o.bold ? 10.5 : 9.5, bold: o.bold, color: o.color });
      doc.text(R, y, `${hrs(hours)} h`, { size: o.bold ? 10.5 : 9.5, bold: o.bold, align: 'right', color: o.color });
      y += o.bold ? 16 : 14;
    };
    if (!c.rows.length) {
      doc.text(L, y, 'No client hours in the notes for this pay period.', { size: 10, color: gray });
      y += 16;
    }
    for (const row of c.rows) {
      ensure(18 + row.byEmployee.length * 14);
      line(row.name, row.hours, { bold: true });
      for (const e of row.byEmployee) line(e.name, e.hours, { indent: 14, color: gray });
      y += 4;
    }
    if (c.unassigned) {
      line(NOT_GIVEN, c.unassigned, { bold: true });
      for (const e of c.unassignedBy) line(e.name, e.hours, { indent: 14, color: gray });
      y += 4;
    }
    ensure(24);
    doc.line(L, y - 6, R, y - 6, 1);
    y += 6;
    line('Total (same as payroll)', c.total, { bold: true });
    y += 12;
    if (c.checks.length) {
      ensure(40);
      doc.text(L, y, `Notes to check (${c.checks.length})`, { size: 13, bold: true });
      y += 18;
      for (const ch of c.checks) {
        const lines = wrap(doc, `${ch.shift.name}, ${formatDay(zonedToUtc(ch.shift.date, '12:00', r.timeZone), r.timeZone)}: ${ch.problem}. Note: “${ch.shift.workNotes || '—'}”`, R - L - 12, 9.5);
        ensure(lines.length * 13 + 4);
        doc.text(L, y, '•', { size: 9.5 });
        for (const l of lines) {
          doc.text(L + 12, y, l, { size: 9.5 });
          y += 13;
        }
        y += 4;
      }
    }
  }
  return doc.output();
}
