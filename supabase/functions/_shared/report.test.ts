import { describe, expect, it } from 'vitest';
import type { Punch } from './hours.ts';
import { periodForDate } from './period.ts';
import { buildReport, clientsCsv, csvField, sheetRows, sheetTabName, shiftsCsv, summaryCsv, summaryPdf } from './report.ts';
import { zonedToUtc } from './time.ts';

const TZ = 'America/New_York';
const at = (d: string, t: string) => zonedToUtc(d, t, TZ);
let n = 0;
const punch = (employeeId: string, kind: 'in' | 'out', d: string, t: string): Punch => ({ id: `p${++n}`, employeeId, kind, at: at(d, t) });
const shift = (e: string, d: string, from: string, to: string, toDate = d) => [punch(e, 'in', d, from), punch(e, 'out', toDate, to)];

const period = periodForDate('2026-11-30', '2026-12-14', TZ);

function sample() {
  const punches = [
    // Ana: 45 h in week 1, 32 h in week 2
    ...['14', '15', '16', '17', '18'].flatMap((d) => shift('ana', `2026-12-${d}`, '08:00', '17:00')),
    ...['21', '22', '23', '24'].flatMap((d) => shift('ana', `2026-12-${d}`, '09:00', '17:00')),
    // Ben: an overnight shift, and a forgotten clock-out
    ...shift('ben', '2026-12-15', '22:00', '06:30', '2026-12-16'),
    punch('ben', 'in', '2026-12-17', '08:00'),
    ...shift('ben', '2026-12-18', '08:00', '12:00').map((p, i) => ({
      ...p,
      note: i === 0 ? '  Front desk,\n  then filing ' : 'Fixed the "big" printer'
    }))
  ];
  return buildReport({
    companyName: 'Acme Dental',
    timeZone: TZ,
    period,
    employees: [
      { id: 'ben', name: 'Ben "Benny" Ortiz', active: true },
      { id: 'ana', name: 'Ana Lee', active: true },
      { id: 'old', name: 'Gone Person', active: false },
      { id: 'new', name: '=cmd()', active: true }
    ],
    punches,
    nowMs: at('2026-12-28', '06:15'),
    maxShiftHours: 16
  });
}

describe('buildReport', () => {
  const r = sample();

  it('has a row per employee, sorted, skipping inactive people with no time', () => {
    expect(r.rows.map((x) => x.name)).toEqual(['=cmd()', 'Ana Lee', 'Ben "Benny" Ortiz']);
  });

  it('totals regular and overtime per person and overall', () => {
    const ana = r.rows.find((x) => x.employeeId === 'ana')!.hours;
    expect([ana.regular, ana.overtime, ana.total]).toEqual([7200, 500, 7700]);
    const ben = r.rows.find((x) => x.employeeId === 'ben')!.hours;
    expect([ben.regular, ben.overtime, ben.total]).toEqual([1250, 0, 1250]);
    expect([r.totals.regular, r.totals.overtime, r.totals.total]).toEqual([8450, 500, 8950]);
  });

  it('lists the forgotten clock-out for review with a readable explanation', () => {
    expect(r.review).toHaveLength(1);
    expect(r.review[0].name).toBe('Ben "Benny" Ortiz');
    expect(r.review[0].text).toBe("Clocked in Thu, Dec 17, 8:00 AM with no clock-out. Not counted until it's fixed.");
  });

  it('shows an overnight clock-out with its day', () => {
    const overnight = r.shifts.find((s) => s.employeeId === 'ben' && s.date === '2026-12-15')!;
    expect([overnight.clockIn, overnight.clockOut, overnight.hours]).toEqual(['10:00 PM', 'Wed, Dec 16, 6:30 AM', 850]);
  });

  it('writes the summary CSV with escaping and no formulas', () => {
    const csv = summaryCsv(r).split('\r\n');
    expect(csv[0]).toBe('Employee,Week 1 (Dec 14–Dec 20) hours,Week 2 (Dec 21–Dec 27) hours,Regular hours,Overtime hours,Total hours,Items to review');
    expect(csv[1]).toBe("'=cmd(),0.00,0.00,0.00,0.00,0.00,0");
    expect(csv[2]).toBe('Ana Lee,45.00,32.00,72.00,5.00,77.00,0');
    expect(csv[3]).toBe('"Ben ""Benny"" Ortiz",12.50,0.00,12.50,0.00,12.50,1');
    expect(csv[4]).toBe('Total,57.50,32.00,84.50,5.00,89.50,1');
    expect(csvField('-5')).toBe("'-5");
    expect(csvField(-5)).toBe('-5');
  });

  it('writes every shift to the shifts CSV', () => {
    const lines = shiftsCsv(r).trim().split('\r\n');
    expect(lines).toHaveLength(1 + 9 + 3);
    expect(lines[0]).toBe('Employee,Date,Clock in,Clock out,Hours counted,Status,Work notes');
    expect(lines).toContain('"Ben ""Benny"" Ortiz",2026-12-17,8:00 AM,—,0.00,Missing clock-out,');
    expect(lines).toContain('"Ben ""Benny"" Ortiz",2026-12-18,8:00 AM,12:00 PM,4.00,,"Front desk, then filing / Fixed the ""big"" printer"');
  });

  it('joins the clock-in and clock-out work notes of a shift', () => {
    const s = r.shifts.find((x) => x.employeeId === 'ben' && x.date === '2026-12-18')!;
    expect(s.workNotes).toBe('Front desk, then filing / Fixed the "big" printer');
    expect(r.shifts.find((x) => x.employeeId === 'ana')!.workNotes).toBe('');
  });

  it('makes sheet rows with real numbers and a dated tab name', () => {
    const rows = sheetRows(r);
    expect(sheetTabName(period)).toBe('2026-12-14 to 2026-12-27');
    expect(rows.find((x) => x[0] === 'Ana Lee')).toEqual(['Ana Lee', 45, 32, 72, 5, 77, 0]);
    expect(rows.some((x) => x[0] === 'Needs review')).toBe(true);
    expect(rows.find((x) => x[0] === 'Ben "Benny" Ortiz' && x[1] === '2026-12-18')?.[6]).toBe('Front desk, then filing / Fixed the "big" printer');
  });
});

describe('summaryPdf', () => {
  it('produces a valid PDF with the totals in it', async () => {
    const bytes = summaryPdf(sample());
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    // The xref offsets must point at the objects.
    const xref = Number(text.match(/startxref\n(\d+)/)![1]);
    expect(text.slice(xref, xref + 4)).toBe('xref');
    const first = text.slice(xref).split('\n')[3].slice(0, 10);
    expect(text.slice(Number(first), Number(first) + 7)).toBe('1 0 obj');

    const { execFileSync } = await import('node:child_process');
    const { writeFileSync, mkdtempSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const file = join(mkdtempSync(join(tmpdir(), 'pdf-')), 'r.pdf');
    writeFileSync(file, bytes);
    let out = '';
    try {
      out = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; // pdftotext not installed: structure checks above still ran
      throw e;
    }
    expect(out).toContain('Acme Dental: payroll hours');
    expect(out).toMatch(/Ana Lee\s+45\.00\s+32\.00\s+72\.00\s+5\.00\s+77\.00/);
    expect(out).toMatch(/Total\s+57\.50\s+32\.00\s+84\.50\s+5\.00\s+89\.50\s+1/);
    expect(out).toContain('Needs review');
    // Every clock-in and clock-out is listed too.
    expect(out).toContain('Clock-ins and clock-outs');
    expect(out).toMatch(/Mon, Dec 14\s+8:00 AM\s+5:00 PM\s+9\.00/);
    expect(out).toMatch(/Tue, Dec 15\s+10:00 PM\s+Wed, Dec 16, 6:30 AM\s+8\.50/);
    expect(out).toMatch(/Thu, Dec 17\s+8:00 AM\s+—\s+0\.00\s+Missing clock-out/);
    expect(out).toContain('Front desk, then filing / Fixed the "big" printer');
  });

  it('adds pages when there are many employees', () => {
    const employees = Array.from({ length: 80 }, (_, i) => ({ id: `e${i}`, name: `Person ${i}`, active: true }));
    const r = buildReport({ companyName: 'Big', timeZone: TZ, period, employees, punches: [], nowMs: at('2026-12-28', '06:15'), maxShiftHours: 16 });
    const text = new TextDecoder('latin1').decode(summaryPdf(r));
    expect(text).toMatch(/\/Count [23]/);
  });
});

describe('hours by client', () => {
  const noted = (e: string, d: string, from: string, to: string, inNote: string | null, outNote: string | null) => {
    const [a, b] = shift(e, d, from, to);
    return [{ ...a, note: inNote }, { ...b, note: outNote }];
  };
  const build = (clientHours: boolean) =>
    buildReport({
      companyName: 'Shop',
      timeZone: TZ,
      period,
      employees: [
        { id: 'ana', name: 'Ana Lee', active: true },
        { id: 'ben', name: 'Ben Ortiz', active: true }
      ],
      punches: [
        ...noted('ana', '2026-12-14', '07:00', '15:00', null, 'Smith 7-11, Jones 11-3'),
        ...noted('ana', '2026-12-15', '07:00', '15:00', 'Smith', null),
        ...noted('ben', '2026-12-14', '08:00', '16:00', 'Jones 5 hrs', 'smiths 3h'),
        ...noted('ben', '2026-12-15', '08:00', '16:00', null, 'Smtih 8h'),
        ...noted('ben', '2026-12-16', '08:00', '16:00', null, 'Jones 2h'),
        ...noted('ben', '2026-12-17', '08:00', '12:00', null, null)
      ],
      nowMs: at('2026-12-28', '06:15'),
      maxShiftHours: 16,
      clientHours
    });

  it('is left out unless turned on', () => {
    expect(build(false).clients).toBeUndefined();
  });

  it('adds up each client across employees, and matches the payroll total', () => {
    const r = build(true);
    const c = r.clients!;
    expect(c.rows.map((x) => [x.name, x.hours])).toEqual([
      ['Jones', 1100],
      ['Smith', 1500],
      ['Smtih', 800]
    ]);
    expect(c.rows.find((x) => x.name === 'Smith')!.byEmployee.map((e) => [e.name, e.hours])).toEqual([
      ['Ana Lee', 1200],
      ['Ben Ortiz', 300]
    ]);
    expect(c.unassigned).toBe(600 + 400);
    expect(c.total).toBe(r.totals.total);
  });

  it('lists the notes to check, including a likely typo', () => {
    const problems = build(true).clients!.checks.map((ch) => [ch.shift.name, ch.shift.date, ch.problem]);
    expect(problems).toEqual([
      ['Ben Ortiz', '2026-12-15', '“Smtih” looks like “Smith”'],
      ['Ben Ortiz', '2026-12-16', '6 h not given to a client (note adds up to 2 h, shift is 8 h)'],
      ['Ben Ortiz', '2026-12-17', 'No note, so no client']
    ]);
  });

  it('goes into the clients CSV, the sheet and the PDF', async () => {
    const r = build(true);
    const lines = clientsCsv(r).trim().split('\r\n');
    expect(lines[0]).toBe('Client,Employee,Hours');
    expect(lines).toContain('Smith,All employees,15.00');
    expect(lines).toContain('Smith,Ana Lee,12.00');
    expect(lines).toContain('Not given to a client,All employees,10.00');
    expect(lines[lines.length - 1]).toBe(`Total,All employees,${(r.totals.total / 100).toFixed(2)}`);
    expect(sheetRows(r).some((x) => x[0] === 'Hours by client')).toBe(true);

    const { execFileSync } = await import('node:child_process');
    const { writeFileSync, mkdtempSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const file = join(mkdtempSync(join(tmpdir(), 'pdf-')), 'c.pdf');
    writeFileSync(file, summaryPdf(r));
    let out = '';
    try {
      out = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw e;
    }
    expect(out).toContain('Hours by client');
    expect(out).toMatch(/Smith\s+15\.00 h/);
    expect(out).toMatch(/Ana Lee\s+12\.00 h/);
    expect(out).toContain('Notes to check (3)');
    expect(out).toContain('“Smtih” looks like “Smith”');
  });
});
