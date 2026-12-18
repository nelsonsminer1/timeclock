// Builds the pay-period report from punches, and renders it as CSV, Google
// Sheet rows, an email and a PDF. Pure functions only: no network, no clock.

import { computeHours, formatHundredths, toHundredths, type FlagKind, type Hours, type Punch, type Shift } from './hours.ts';
import type { Period } from './period.ts';
import { PdfDoc } from './pdf.ts';
import { formatDate, formatDay, formatDayTime, formatShortDate, formatTime, localDate } from './time.ts';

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
  note: string;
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
        note: shiftNote(s)
      });
    }
  }

  return { companyName: input.companyName, timeZone, period, generatedAt: input.nowMs, rows, totals, review, shifts };
}

function clockOutLabel(inAt: number | null, outAt: number, timeZone: string): string {
  if (inAt !== null && localDate(inAt, timeZone) !== localDate(outAt, timeZone)) {
    return `${formatDay(outAt, timeZone)}, ${formatTime(outAt, timeZone)}`;
  }
  return formatTime(outAt, timeZone);
}

function shiftNote(s: Shift): string {
  if (s.flag) return FLAG_LABEL[s.flag];
  if (s.inPunch && s.outPunch && s.countedMs < s.outPunch.at - s.inPunch.at) {
    return 'Crosses into another pay period; only this period’s part is counted';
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
  const rows: (string | number)[][] = [['Employee', 'Date', 'Clock in', 'Clock out', 'Hours counted', 'Note']];
  for (const s of r.shifts) rows.push([s.name, s.date, s.clockIn, s.clockOut, hrs(s.hours), s.note]);
  return toCsv(rows);
}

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
  out.push(['Employee', 'Date', 'Clock in', 'Clock out', 'Hours counted', 'Note']);
  for (const s of r.shifts) out.push([s.name, s.date, s.clockIn, s.clockOut, num(s.hours), s.note]);
  return out;
}

/** Row indexes (0-based) of header rows, for bold formatting. */
export function sheetHeaderRows(rows: (string | number)[][]): number[] {
  return rows
    .map((row, i) => ({ row, i }))
    .filter(({ row, i }) => i === 0 || row[0] === 'Employee' || row[0] === 'Needs review' || row[0] === 'Shifts' || row[0] === 'Total')
    .map(({ i }) => i);
}

// ---------- email ----------

export function emailSubject(r: Report): string {
  const review = r.review.length ? ` (${r.review.length} to review)` : '';
  return `Payroll hours ${formatShortDate(r.period.start)} – ${formatDate(r.period.end)}${review}`;
}

export function emailText(r: Report, sheetUrl: string | null): string {
  const lines = [
    `${r.companyName}: payroll hours for ${periodLabel(r.period)}`,
    '',
    ...r.rows.map(
      (row) =>
        `${row.name}: ${hrs(row.hours.total)} h total (${hrs(row.hours.regular)} regular, ${hrs(row.hours.overtime)} overtime)` +
        (row.reviewCount ? `, ${row.reviewCount} to review` : '')
    ),
    '',
    `Everyone: ${hrs(r.totals.total)} h (${hrs(r.totals.regular)} regular, ${hrs(r.totals.overtime)} overtime)`
  ];
  if (r.review.length) {
    lines.push('', 'Needs review (fix these in Admin > Punches, then use "Run report now"):');
    for (const item of r.review) lines.push(`- ${item.name}: ${item.text}`);
  }
  if (sheetUrl) lines.push('', `Google Sheet: ${sheetUrl}`);
  lines.push('', 'The summary and every shift are attached as CSV and PDF.');
  return lines.join('\n');
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function emailHtml(r: Report, sheetUrl: string | null): string {
  const td = 'style="padding:6px 10px;border-bottom:1px solid #ddd"';
  const tdn = 'style="padding:6px 10px;border-bottom:1px solid #ddd;text-align:right;font-variant-numeric:tabular-nums"';
  const head = ['Employee', weekLabel(r.period, 0), weekLabel(r.period, 1), 'Regular', 'Overtime', 'Total']
    .map((h, i) => `<th style="padding:6px 10px;border-bottom:2px solid #111;text-align:${i ? 'right' : 'left'}">${esc(h)}</th>`)
    .join('');
  const row = (name: string, h: Hours, bold = false) =>
    `<tr${bold ? ' style="font-weight:bold"' : ''}><td ${td}>${esc(name)}</td>` +
    [h.weeks[0], h.weeks[1], h.regular, h.overtime, h.total].map((v) => `<td ${tdn}>${hrs(v)}</td>`).join('') +
    '</tr>';
  const review = r.review.length
    ? `<h3 style="margin:24px 0 8px">Needs review</h3><p style="margin:0 0 8px;color:#555">Fix these in Admin › Punches, then use “Run report now”.</p><ul>` +
      r.review.map((i) => `<li><b>${esc(i.name)}</b>: ${esc(i.text)}</li>`).join('') +
      '</ul>'
    : '<p style="color:#555">Nothing needs review.</p>';
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:14px;color:#111">
<h2 style="margin:0 0 4px">${esc(r.companyName)}: payroll hours</h2>
<p style="margin:0 0 16px;color:#555">${esc(periodLabel(r.period))}</p>
<table style="border-collapse:collapse">${'<tr>' + head + '</tr>'}${r.rows.map((x) => row(x.name, x.hours)).join('')}${row('Total', r.totals, true)}</table>
${review}
${sheetUrl ? `<p><a href="${esc(sheetUrl)}">Open the Google Sheet</a></p>` : ''}
<p style="color:#555">The summary and every shift are attached as CSV and PDF.</p></div>`;
}

// ---------- PDF ----------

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
    const words = `${item.name}: ${item.text}`.split(' ');
    let line = '';
    const lines: string[] = [];
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (doc.textWidth(next, 9.5) > R - L - 12) {
        lines.push(line);
        line = w;
      } else line = next;
    }
    if (line) lines.push(line);
    ensure(lines.length * 13 + 4);
    doc.text(L, y, '•', { size: 9.5 });
    for (const l of lines) {
      doc.text(L + 12, y, l, { size: 9.5 });
      y += 13;
    }
    y += 4;
  }
  return doc.output();
}
