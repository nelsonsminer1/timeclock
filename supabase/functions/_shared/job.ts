// The pay-report job: decide which pay period to report, build it and write it
// to a Google Sheet tab. Everything that touches the outside world comes in
// through `deps`, so the logic is tested without a network.
//
// Scheduling: the Edge Function is called once a day. A scheduled run writes
// the last completed pay period, once. If writing failed, the next day's run
// tries again. "Send to Google Sheet" in admin always runs, for any period.

import type { Punch } from './hours.ts';
import { lastCompletedPeriod, periodForDate, type Period } from './period.ts';
import { buildReport, sheetHeaderRows, sheetRows, sheetTabName, type ReportEmployee } from './report.ts';
import { isDateString, MS_DAY } from './time.ts';

export interface JobSettings {
  companyName: string;
  timeZone: string;
  periodAnchor: string | null;
  maxShiftHours: number;
  overtimeAfterHours: number;
  sheetId: string | null;
  /** Add a "Hours by client" section (from the work notes). */
  clientHours?: boolean;
}

export interface PriorRuns {
  sheetDone: boolean;
}

export interface RunRecord {
  trigger: 'schedule' | 'manual';
  periodStart: string;
  periodEnd: string;
  sheetStatus: string;
  adminName: string | null;
  summary: { total: number; regular: number; overtime: number; review: number; employees: number; sheetUrl: string | null };
}

export interface JobDeps {
  now(): number;
  loadSettings(): Promise<JobSettings>;
  loadEmployees(): Promise<ReportEmployee[]>;
  loadPunches(fromMs: number, toMs: number): Promise<Punch[]>;
  priorScheduledRuns(periodStart: string): Promise<PriorRuns>;
  saveRun(run: RunRecord): Promise<void>;
  /** null when the GOOGLE_SERVICE_ACCOUNT secret isn't set. */
  writeSheet: ((spreadsheetId: string, title: string, rows: (string | number)[][], boldRows: number[]) => Promise<{ url: string }>) | null;
}

export interface JobRequest {
  trigger: 'schedule' | 'manual';
  /** Manual runs: any day in the pay period to send. Default: the last completed period. */
  periodStart?: string;
  adminName?: string | null;
}

export interface JobResult {
  status: 'done' | 'failed' | 'skipped';
  message: string;
  period?: { start: string; end: string };
  sheet?: string;
  sheetUrl?: string | null;
  summary?: RunRecord['summary'];
}

export const NOT_SET_UP = 'not set up';
const isDone = (status: string) => status === 'ok' || status.startsWith(NOT_SET_UP);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

/** Fetch margin around the period so shifts that cross its edges pair up. */
export const PUNCH_MARGIN_MS = 2 * MS_DAY;

export async function runPayReport(deps: JobDeps, req: JobRequest): Promise<JobResult> {
  const settings = await deps.loadSettings();
  if (!settings.periodAnchor) {
    return { status: 'skipped', message: 'Set the pay period start date in Admin › Settings first.' };
  }
  const now = deps.now();
  const period: Period =
    req.trigger === 'manual' && isDateString(req.periodStart)
      ? periodForDate(settings.periodAnchor, req.periodStart, settings.timeZone)
      : lastCompletedPeriod(settings.periodAnchor, now, settings.timeZone);
  const periodInfo = { start: period.start, end: period.end };

  let prior: PriorRuns = { sheetDone: false };
  if (req.trigger === 'schedule') {
    if (period.index < 0) {
      return { status: 'skipped', message: 'The first pay period has not ended yet.', period: periodInfo };
    }
    prior = await deps.priorScheduledRuns(period.start);
    if (prior.sheetDone) {
      return { status: 'skipped', message: 'This pay period was already reported.', period: periodInfo };
    }
  }

  const [employees, punches] = await Promise.all([
    deps.loadEmployees(),
    deps.loadPunches(period.startMs - PUNCH_MARGIN_MS, period.endMs + PUNCH_MARGIN_MS)
  ]);
  const report = buildReport({
    companyName: settings.companyName,
    timeZone: settings.timeZone,
    period,
    employees,
    punches,
    nowMs: now,
    maxShiftHours: settings.maxShiftHours,
    overtimeAfterHours: settings.overtimeAfterHours,
    clientHours: settings.clientHours
  });

  let sheet: string;
  let sheetUrl: string | null = null;
  if (!settings.sheetId) sheet = `${NOT_SET_UP}: add the Google Sheet in Admin › Settings`;
  else if (!deps.writeSheet) sheet = `${NOT_SET_UP}: the GOOGLE_SERVICE_ACCOUNT secret is missing`;
  else {
    try {
      const rows = sheetRows(report);
      sheetUrl = (await deps.writeSheet(settings.sheetId, sheetTabName(period), rows, sheetHeaderRows(rows))).url;
      sheet = 'ok';
    } catch (e) {
      sheet = `failed: ${errMsg(e)}`;
    }
  }

  const summary: RunRecord['summary'] = {
    total: report.totals.total,
    regular: report.totals.regular,
    overtime: report.totals.overtime,
    review: report.review.length,
    employees: report.rows.length,
    sheetUrl
  };
  await deps.saveRun({
    trigger: req.trigger,
    periodStart: period.start,
    periodEnd: period.end,
    sheetStatus: sheet,
    adminName: req.adminName ?? null,
    summary
  });

  const status = sheet.startsWith('failed') ? 'failed' : 'done';
  const message =
    status === 'done'
      ? sheet === 'ok'
        ? 'Written to the Google Sheet.'
        : 'Nothing was sent: the Google Sheet is not set up.'
      : 'Writing to the Google Sheet failed.' + (req.trigger === 'schedule' ? ' It will be tried again tomorrow.' : '');
  return { status, message, period: periodInfo, sheet, sheetUrl, summary };
}

/** Combine earlier scheduled runs for a period into what's already done. */
export function mergePriorRuns(runs: { sheet_status: string }[]): PriorRuns {
  return { sheetDone: runs.some((r) => isDone(r.sheet_status)) };
}
