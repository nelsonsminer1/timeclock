import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatHundredths } from '../../supabase/functions/_shared/hours.ts';
import { currentPeriod, lastCompletedPeriod } from '../../supabase/functions/_shared/period.ts';
import { buildReport, periodLabel, weekLabel, type Report } from '../../supabase/functions/_shared/report.ts';
import { formatDate, formatDayTime, MS_DAY } from '../../supabase/functions/_shared/time.ts';
import { Button, ErrorText } from '../components/ui.tsx';
import { adminApi, friendly, type ReportRun, type RunReportResult } from '../lib/api.ts';
import { Section, useAdmin } from './Admin.tsx';
import { anchorOf } from './Punches.tsx';

export function Reports() {
  const { overview, token, tz, run } = useAdmin();
  const s = overview.settings;
  const [which, setWhich] = useState<'last' | 'current'>('last');
  const [report, setReport] = useState<Report | null>(null);
  const [runs, setRuns] = useState<ReportRun[]>([]);
  const [result, setResult] = useState<RunReportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const anchor = anchorOf(s.period_anchor, tz);
  const period = useMemo(
    () => (which === 'last' ? lastCompletedPeriod(anchor, Date.now(), tz) : currentPeriod(anchor, Date.now(), tz)),
    [which, anchor, tz]
  );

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

  useEffect(() => {
    let stale = false;
    setReport(null);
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
            punches: punches.map((p) => ({ id: p.id, employeeId: p.employee_id, kind: p.kind, at: Date.parse(p.at) })),
            nowMs: Date.now(),
            maxShiftHours: s.max_shift_hours,
            overtimeAfterHours: Number(s.overtime_after_hours)
          })
        );
      } catch (e) {
        if (!stale) setError(friendly(e));
      }
    })();
    return () => {
      stale = true;
    };
  }, [period, run, token, overview.employees, s.company_name, s.max_shift_hours, s.overtime_after_hours, tz]);

  const runNow = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await adminApi.runReport(token, which));
      await loadRuns();
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Section title="Pay-period report">
        <p className="mb-4 text-white/70">
          {s.period_anchor
            ? 'The report runs by itself the morning after each pay period ends. Fix any flagged punches first, then use “Run report now” to send it again with the corrected numbers.'
            : 'Set the pay period start date in Settings, so the report knows when each period ends.'}
        </p>
        <div className="mb-5 flex flex-wrap items-center gap-3">
          <div className="grid grid-cols-2 gap-2 rounded-xl bg-white/5 p-1" role="radiogroup" aria-label="Which period">
            {(
              [
                ['last', 'Last completed period'],
                ['current', 'Current period so far']
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={which === id}
                onClick={() => setWhich(id)}
                className={`min-h-11 rounded-lg px-4 font-semibold ${which === id ? 'bg-brand' : 'text-white/70'}`}
              >
                {label}
              </button>
            ))}
          </div>
          <Button variant="primary" onClick={runNow} disabled={busy || !s.period_anchor}>
            {busy ? 'Running…' : 'Run report now'}
          </Button>
        </div>
        <ErrorText>{error}</ErrorText>
        {result && <RunResult result={result} />}
      </Section>

      <Section title={`Preview · ${periodLabel(period)}`}>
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
                <h3 className="mb-2 font-bold text-amber-100">Needs review ({report.review.length})</h3>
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

      <Section title="Recent runs">
        {runs.length === 0 ? (
          <p className="text-white/60">No reports have run yet.</p>
        ) : (
          <ul className="divide-y divide-white/10 rounded-2xl bg-white/5">
            {runs.map((r) => (
              <li key={r.id} className="px-4 py-3">
                <p className="font-semibold">
                  {formatDate(r.period_start)} – {formatDate(r.period_end)}{' '}
                  <span className="font-normal text-white/55">
                    · {r.trigger === 'schedule' ? 'automatic' : `run by ${r.admin_name ?? 'admin'}`} · {formatDayTime(Date.parse(r.created_at), tz)}
                  </span>
                </p>
                <p className="text-sm text-white/70">
                  Sheet: <StatusText s={r.sheet_status} /> · Email: <StatusText s={r.email_status} />
                  {r.summary && ` · ${formatHundredths(r.summary.total)} h total, ${formatHundredths(r.summary.overtime)} overtime`}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

function StatusText({ s }: { s: string }) {
  const cls = s === 'ok' ? 'text-emerald-300' : s.startsWith('failed') ? 'text-red-300' : 'text-white/60';
  return <span className={cls}>{s === 'ok' ? 'sent' : s}</span>;
}

function RunResult({ result }: { result: RunReportResult }) {
  const color = result.status === 'done' ? 'bg-emerald-500/15' : result.status === 'skipped' ? 'bg-white/5' : 'bg-red-500/15';
  return (
    <div className={`mt-4 space-y-1 rounded-xl p-4 ${color}`} role="status">
      <p className="font-semibold">{result.message}</p>
      {result.sheet && (
        <p>
          Google Sheet: <StatusText s={result.sheet} />{' '}
          {result.sheetUrl && (
            <a className="underline" href={result.sheetUrl} target="_blank" rel="noreferrer">
              open
            </a>
          )}
        </p>
      )}
      {result.email && (
        <p>
          Email: <StatusText s={result.email} />
        </p>
      )}
    </div>
  );
}
