import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { formatHundredths } from '../../supabase/functions/_shared/hours.ts';
import {
  buildReport,
  clientsCsv,
  FLAG_LABEL,
  fileBase,
  NOT_GIVEN,
  periodLabel,
  shiftsCsv,
  summaryCsv,
  summaryPdf,
  weekLabel,
  type ClientReport,
  type EmployeeHours,
  type Report,
  type ShiftLine
} from '../../supabase/functions/_shared/report.ts';
import { formatDate, formatDay, formatDayTime, MS_DAY, zonedToUtc } from '../../supabase/functions/_shared/time.ts';
import { Button, ErrorText } from '../components/ui.tsx';
import { adminApi, friendly, type ReportRun, type RunReportResult } from '../lib/api.ts';
import { shareFiles } from '../lib/share.ts';
import { Section, useAdmin } from './Admin.tsx';
import { NoteEditor, type NoteTarget } from './NoteEditor.tsx';
import { PeriodNav, usePeriodPicker } from './Punches.tsx';

const FLAGS = new Set(Object.values(FLAG_LABEL));

/** Everyone's hours and every clock-in and clock-out for one pay period, with PDF/CSV export. */
export function Timesheets() {
  const { overview, token, tz, run, openPunches } = useAdmin();
  const s = overview.settings;
  const picker = usePeriodPicker();
  const period = picker.period;
  const [loaded, setReport] = useState<Report | null>(null);
  // Only show numbers for the period on screen (not the previous one while the next loads).
  const report = loaded && loaded.period.start === period.start ? loaded : null;
  const [error, setError] = useState<string | null>(null);
  const [shared, setShared] = useState<string | null>(null);
  const [who, setWho] = useState<string>('all');
  const [version, setVersion] = useState(0); // bumped after a note is fixed
  const [editing, setEditing] = useState<NoteTarget | null>(null);

  useEffect(() => {
    let stale = false;
    setReport(null);
    setError(null);
    setShared(null);
    (async () => {
      try {
        const punches = await run(adminApi.punches(token, null, period.startMs - 2 * MS_DAY, period.endMs + 2 * MS_DAY));
        if (stale) return;
        setReport(
          buildReport({
            companyName: s.company_name,
            timeZone: tz,
            period,
            employees: overview.employees.map((e) => ({ id: e.id, name: e.name, active: e.active })),
            punches: punches.map((p) => ({ id: p.id, employeeId: p.employee_id, kind: p.kind, at: Date.parse(p.at), note: p.note ?? null })),
            nowMs: Date.now(),
            maxShiftHours: s.max_shift_hours,
            overtimeAfterHours: Number(s.overtime_after_hours),
            clientHours: s.client_hours === true
          })
        );
      } catch (e) {
        if (!stale) setError(friendly(e));
      }
    })();
    return () => {
      stale = true;
    };
  }, [period, run, token, overview.employees, s.company_name, s.max_shift_hours, s.overtime_after_hours, s.client_hours, tz, version]);

  const shiftsBy = useMemo(() => {
    const m = new Map<string, ShiftLine[]>();
    for (const sh of report?.shifts ?? []) {
      const list = m.get(sh.employeeId);
      if (list) list.push(sh);
      else m.set(sh.employeeId, [sh]);
    }
    return m;
  }, [report]);

  // Build the files right inside the tap: iPadOS only opens the share sheet
  // during the tap itself.
  const share = async (kind: 'pdf' | 'csv') => {
    if (!report) return;
    setShared(null);
    const base = fileBase(report.period);
    const files =
      kind === 'pdf'
        ? [new File([summaryPdf(report) as BlobPart], `${base}.pdf`, { type: 'application/pdf' })]
        : [
            new File([summaryCsv(report)], `${base}-summary.csv`, { type: 'text/csv' }),
            new File([shiftsCsv(report)], `${base}-clock-ins-and-outs.csv`, { type: 'text/csv' }),
            ...(report.clients ? [new File([clientsCsv(report)], `${base}-hours-by-client.csv`, { type: 'text/csv' })] : [])
          ];
    try {
      const outcome = await shareFiles(files, `Timesheets ${periodLabel(report.period)}`);
      if (outcome === 'downloaded') setShared(`Downloaded ${files.map((f) => f.name).join(', ').replace(/, ([^,]*)$/, ' and $1')}.`);
    } catch (e) {
      setError(friendly(e));
    }
  };

  const rows = report ? report.rows.filter((r) => who === 'all' || r.employeeId === who) : [];

  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <PeriodNav p={picker} />
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => share('pdf')} disabled={!report}>
            Share PDF
          </Button>
          <Button onClick={() => share('csv')} disabled={!report}>
            Share CSV
          </Button>
        </div>
      </div>
      {!s.period_anchor && (
        <p className="mb-4 rounded-xl bg-amber-400/10 px-4 py-3 text-amber-100">The pay period start date isn’t set, so these periods are a guess. Set it in Settings.</p>
      )}
      {picker.isCurrent && <p className="mb-4 text-white/60">This pay period isn’t over yet: hours are so far, and anyone still clocked in is counted up to now.</p>}
      <ErrorText>{error}</ErrorText>
      {shared && (
        <p className="mb-4 text-white/70" role="status">
          {shared}
        </p>
      )}

      <Section title={`Hours · ${periodLabel(period)}`}>
        {!report ? (
          <p className="text-white/60">Loading…</p>
        ) : (
          <>
            <div className="overflow-x-auto rounded-2xl bg-white/5">
              <table className="w-full min-w-[40rem] text-left">
                <thead className="text-sm text-white/60">
                  <tr>
                    <th className="px-4 py-3">Employee</th>
                    <th className="px-4 py-3 text-right">{weekLabel(period, 0)}</th>
                    <th className="px-4 py-3 text-right">{weekLabel(period, 1)}</th>
                    <th className="px-4 py-3 text-right">Regular</th>
                    <th className="px-4 py-3 text-right">Overtime</th>
                    <th className="px-4 py-3 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="num">
                  {report.rows.map((r) => (
                    <tr key={r.employeeId} className="border-t border-white/10">
                      <td className="px-4 py-3 font-semibold">
                        {r.name}
                        {r.reviewCount > 0 && <span className="ml-2 rounded-full bg-amber-400/20 px-2 py-0.5 text-xs text-amber-100">{r.reviewCount} to review</span>}
                      </td>
                      {[r.hours.weeks[0], r.hours.weeks[1], r.hours.regular, r.hours.overtime, r.hours.total].map((v, i) => (
                        <td key={i} className={`px-4 py-3 text-right ${i === 4 ? 'font-bold' : ''}`}>
                          {formatHundredths(v)}
                        </td>
                      ))}
                    </tr>
                  ))}
                  <tr className="border-t-2 border-white/30 font-bold">
                    <td className="px-4 py-3">Total</td>
                    {[report.totals.weeks[0], report.totals.weeks[1], report.totals.regular, report.totals.overtime, report.totals.total].map((v, i) => (
                      <td key={i} className="px-4 py-3 text-right">
                        {formatHundredths(v)}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-sm text-white/50">Overtime is hours over {Number(s.overtime_after_hours)} in each workweek.</p>
            {report.review.length > 0 && (
              <div className="mt-5 rounded-2xl bg-amber-400/10 p-4">
                <h3 className="mb-1 font-bold text-amber-100">Needs review ({report.review.length})</h3>
                <p className="mb-2 text-sm text-amber-50/70">Tap “Fix punches” next to the person below to correct these.</p>
                <ul className="list-disc space-y-1 pl-5 text-amber-50/90">
                  {report.review.map((r, i) => (
                    <li key={i}>
                      <b>{r.name}</b>: {r.text}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </Section>

      {report?.clients && (
        <ClientHours
          c={report.clients}
          tz={tz}
          onEdit={(sh, problem) =>
            setEditing({
              title: `${sh.name}, ${formatDay(zonedToUtc(sh.date, '12:00', tz), tz)} (${sh.clockIn} – ${sh.clockOut})`,
              problem,
              inPunchId: sh.inPunchId,
              outPunchId: sh.outPunchId,
              inNote: sh.inNote,
              outNote: sh.outNote
            })
          }
        />
      )}
      {editing && <NoteEditor target={editing} onClose={() => setEditing(null)} onSaved={() => setVersion((v) => v + 1)} />}

      <Section
        title="Clock-ins and clock-outs"
        action={
          report && report.rows.length > 1 ? (
            <select className="input max-w-xs" value={who} onChange={(e) => setWho(e.target.value)} aria-label="Show">
              <option value="all">Everyone</option>
              {report.rows.map((r) => (
                <option key={r.employeeId} value={r.employeeId}>
                  {r.name}
                </option>
              ))}
            </select>
          ) : undefined
        }
      >
        {!report ? (
          <p className="text-white/60">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="text-white/60">Nobody has clocked in during this pay period.</p>
        ) : (
          <div className="space-y-4">
            {rows.map((r) => {
              const list = shiftsBy.get(r.employeeId) ?? [];
              return (
                <div key={r.employeeId} className="rounded-2xl bg-white/5">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-4 py-3">
                    <div>
                      <h3 className="text-lg font-bold">{r.name}</h3>
                      <p className="num text-sm text-white/60">
                        {formatHundredths(r.hours.total)} h total · {formatHundredths(r.hours.regular)} regular · {formatHundredths(r.hours.overtime)} overtime
                      </p>
                    </div>
                    <Button onClick={() => openPunches(r.employeeId)}>{r.reviewCount > 0 ? 'Fix punches' : 'Edit punches'}</Button>
                  </div>
                  {list.length === 0 ? (
                    <p className="px-4 py-3 text-white/60">No punches in this pay period.</p>
                  ) : (
                    <table className="w-full table-fixed text-left">
                      <thead className="text-sm text-white/50">
                        <tr>
                          <th className="w-[22%] px-4 pt-2 pb-1 font-medium md:w-[17%]">Date</th>
                          <th className="w-[20%] px-4 pt-2 pb-1 font-medium md:w-[14%]">Clock in</th>
                          <th className="px-4 pt-2 pb-1 font-medium md:w-[24%]">Clock out</th>
                          <th className="w-[16%] px-4 pt-2 pb-1 text-right font-medium md:w-[11%]">Hours</th>
                          <th className="hidden px-4 pt-2 pb-1 font-medium md:table-cell">Status</th>
                        </tr>
                      </thead>
                      <tbody className="num">
                        {list.map((sh, i) => {
                          const flagged = FLAGS.has(sh.note);
                          return (
                            <Fragment key={i}>
                              <tr className={`border-t border-white/5 ${flagged ? 'bg-amber-400/10' : ''}`}>
                                <td className="px-4 py-2">{formatDay(zonedToUtc(sh.date, '12:00', tz), tz)}</td>
                                <td className={`px-4 py-2 ${sh.clockIn === '—' ? 'text-amber-200' : ''}`}>{sh.clockIn}</td>
                                <td className={`px-4 py-2 ${sh.clockOut === '—' ? 'text-amber-200' : ''}`}>{sh.clockOut}</td>
                                <td className="px-4 py-2 text-right">{formatHundredths(sh.hours)}</td>
                                <td className={`hidden px-4 py-2 text-sm md:table-cell ${flagged ? 'font-semibold text-amber-100' : 'text-white/55'}`}>{sh.note}</td>
                              </tr>
                              {sh.workNotes && (
                                <tr className={flagged ? 'bg-amber-400/10' : ''}>
                                  <td colSpan={5} className="px-4 pb-2.5 font-sans text-[0.95rem] break-words text-white/80">
                                    <span className="mr-2 text-sm font-semibold text-white/45">Worked on</span>
                                    {sh.workNotes}
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Section>

      {s.sheet_id && <GoogleSheet periodStart={period.start} />}
    </>
  );
}

/** Only shown when a Google Sheet is set in Settings. */
function GoogleSheet({ periodStart }: { periodStart: string }) {
  const { token, tz, run } = useAdmin();
  const [runs, setRuns] = useState<ReportRun[]>([]);
  const [result, setResult] = useState<RunReportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadRuns = useCallback(async () => {
    try {
      setRuns(await run(adminApi.reportRuns(token)));
    } catch (e) {
      setError(friendly(e));
    }
  }, [run, token]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  useEffect(() => setResult(null), [periodStart]);

  const send = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await adminApi.sendToSheet(token, periodStart));
      await loadRuns();
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      title="Google Sheet"
      action={
        <Button variant="primary" onClick={send} disabled={busy}>
          {busy ? 'Sending…' : 'Send this pay period to the sheet'}
        </Button>
      }
    >
      <p className="mb-3 text-white/60">Each pay period is copied to its own tab the morning after it ends. Fixed a punch? Send it again to update the tab.</p>
      <ErrorText>{error}</ErrorText>
      {result && (
        <div className={`mb-4 space-y-1 rounded-xl p-4 ${result.status === 'failed' ? 'bg-red-500/15' : result.status === 'skipped' ? 'bg-white/5' : 'bg-emerald-500/15'}`} role="status">
          <p className="font-semibold">{result.message}</p>
          {result.sheet && result.sheet !== 'ok' && <p className="text-white/70">{result.sheet}</p>}
          {result.sheetUrl && (
            <a className="underline" href={result.sheetUrl} target="_blank" rel="noreferrer">
              Open the sheet
            </a>
          )}
        </div>
      )}
      {runs.length > 0 && (
        <ul className="divide-y divide-white/10 rounded-2xl bg-white/5">
          {runs.map((r) => (
            <li key={r.id} className="px-4 py-3">
              <p className="font-semibold">
                {formatDate(r.period_start)} – {formatDate(r.period_end)}{' '}
                <span className="font-normal text-white/55">
                  · {r.trigger === 'schedule' ? 'automatic' : `sent by ${r.admin_name ?? 'admin'}`} · {formatDayTime(Date.parse(r.created_at), tz)}
                </span>
              </p>
              <p className="text-sm">
                <span className={r.sheet_status === 'ok' ? 'text-emerald-300' : r.sheet_status.startsWith('failed') ? 'text-red-300' : 'text-white/60'}>
                  {r.sheet_status === 'ok' ? 'written' : r.sheet_status}
                </span>
              </p>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** Each client's hours for the pay period, who worked them, and the notes to check. */
function ClientHours({ c, tz, onEdit }: { c: ClientReport; tz: string; onEdit: (sh: ShiftLine, problem: string) => void }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (k: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const row = (key: string, name: string, hours: number, by: EmployeeHours[], muted = false) => (
    <Fragment key={key}>
      <tr className="border-t border-white/10">
        <td className="px-4 py-3">
          <button type="button" className={`min-h-9 text-left font-semibold ${muted ? 'text-white/60' : ''}`} onClick={() => toggle(key)} aria-expanded={open.has(key)}>
            <span className="mr-2 inline-block w-3 text-white/40" aria-hidden>{open.has(key) ? '▾' : '▸'}</span>
            {name}
          </button>
        </td>
        <td className="px-4 py-3 text-right font-bold">{formatHundredths(hours)}</td>
      </tr>
      {open.has(key) &&
        by.map((e) => (
          <tr key={e.employeeId} className="text-white/70">
            <td className="py-1.5 pr-4 pl-12">{e.name}</td>
            <td className="px-4 py-1.5 text-right">{formatHundredths(e.hours)}</td>
          </tr>
        ))}
    </Fragment>
  );
  return (
    <Section title="Hours by client">
      <p className="mb-3 text-white/60">From the clients and hours your team writes in their notes. Tap a client to see who worked on it.</p>
      <div className="overflow-x-auto rounded-2xl bg-white/5">
        <table className="w-full text-left">
          <thead className="text-sm text-white/60">
            <tr>
              <th className="px-4 py-3">Client</th>
              <th className="px-4 py-3 text-right">Hours</th>
            </tr>
          </thead>
          <tbody className="num">
            {c.rows.length === 0 && (
              <tr>
                <td colSpan={2} className="px-4 py-3 text-white/60">
                  No client hours in the notes yet.
                </td>
              </tr>
            )}
            {c.rows.map((r) => row(r.key, r.name, r.hours, r.byEmployee))}
            {c.unassigned > 0 && row('__none', NOT_GIVEN, c.unassigned, c.unassignedBy, true)}
            <tr className="border-t-2 border-white/30 font-bold">
              <td className="px-4 py-3">Total (same as payroll)</td>
              <td className="px-4 py-3 text-right">{formatHundredths(c.total)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      {c.checks.length > 0 && (
        <div className="mt-5 rounded-2xl bg-amber-400/10 p-4">
          <h3 className="mb-1 font-bold text-amber-100">Notes to check ({c.checks.length})</h3>
          <p className="mb-3 text-sm text-amber-50/70">Fix the note so the hours go to the right client. Each fix is saved in the edit log.</p>
          <ul className="space-y-3">
            {c.checks.map((ch, i) => (
              <li key={i} className="flex flex-wrap items-start justify-between gap-3 border-t border-amber-200/10 pt-3 first:border-0 first:pt-0">
                <div className="min-w-0 flex-1">
                  <p className="text-amber-50">
                    <b>{ch.shift.name}</b>, {formatDay(zonedToUtc(ch.shift.date, '12:00', tz), tz)} · {formatHundredths(ch.shift.hours)} h
                  </p>
                  <p className="text-sm text-amber-100">{ch.problem}</p>
                  <p className="mt-1 text-sm break-words text-white/70">{ch.shift.workNotes ? `“${ch.shift.workNotes}”` : 'No note'}</p>
                </div>
                {(ch.shift.inPunchId || ch.shift.outPunchId) && <Button onClick={() => onEdit(ch.shift, ch.problem)}>Edit note</Button>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}
