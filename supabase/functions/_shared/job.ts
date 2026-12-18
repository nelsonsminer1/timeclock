// The pay-report job: decide which pay period to report, build it, write the
// Google Sheet tab and send the email. Everything that touches the outside
// world comes in through `deps`, so the logic is tested without a network.
//
// Scheduling: the Edge Function is called once a day. A scheduled run reports
// the last completed pay period, once. If the sheet or the email failed, the
// next day's run retries only the part that failed. "Run report now" always
// runs.

import type { Punch } from './hours.ts';
import { currentPeriod, lastCompletedPeriod, type Period } from './period.ts';
import {
  buildReport,
  emailHtml,
  emailSubject,
  emailText,
  fileBase,
  sheetHeaderRows,
  sheetRows,
  sheetTabName,
  shiftsCsv,
  summaryCsv,
  summaryPdf,
  type ReportEmployee
} from './report.ts';
import type { Attachment } from './email.ts';
import { MS_DAY } from './time.ts';

export interface JobSettings {
  companyName: string;
  timeZone: string;
  periodAnchor: string | null;
  maxShiftHours: number;
  overtimeAfterHours: number;
  reportEmail: string[];
  sheetId: string | null;
}

export interface PriorRuns {
  sheetDone: boolean;
  emailDone: boolean;
}

export interface RunRecord {
  trigger: 'schedule' | 'manual';
  periodStart: string;
  periodEnd: string;
  sheetStatus: string;
  emailStatus: string;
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
  /** null when the RESEND_API_KEY secret isn't set. */
  sendEmail: ((to: string[], subject: string, text: string, html: string, attachments: Attachment[]) => Promise<void>) | null;
}

export interface JobRequest {
  trigger: 'schedule' | 'manual';
  which?: 'last' | 'current';
  adminName?: string | null;
}

export interface JobResult {
  status: 'done' | 'partial' | 'failed' | 'skipped';
  message: string;
  period?: { start: string; end: string };
  sheet?: string;
  email?: string;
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
    req.which === 'current'
      ? currentPeriod(settings.periodAnchor, now, settings.timeZone)
      : lastCompletedPeriod(settings.periodAnchor, now, settings.timeZone);
  const periodInfo = { start: period.start, end: period.end };

  let prior: PriorRuns = { sheetDone: false, emailDone: false };
  if (req.trigger === 'schedule') {
    if (period.index < 0) {
      return { status: 'skipped', message: 'The first pay period has not ended yet.', period: periodInfo };
    }
    prior = await deps.priorScheduledRuns(period.start);
    if (prior.sheetDone && prior.emailDone) {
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
    overtimeAfterHours: settings.overtimeAfterHours
  });

  // 1. Google Sheet
  let sheet: string;
  let sheetUrl: string | null = null;
  if (prior.sheetDone) sheet = 'skipped (already written)';
  else if (!settings.sheetId) sheet = `${NOT_SET_UP}: add the Google Sheet in Admin › Settings`;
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

  // 2. Email with CSV + PDF
  let email: string;
  if (prior.emailDone) email = 'skipped (already sent)';
  else if (settings.reportEmail.length === 0) email = `${NOT_SET_UP}: add your email in Admin › Settings`;
  else if (!deps.sendEmail) email = `${NOT_SET_UP}: the RESEND_API_KEY secret is missing`;
  else {
    try {
      const base = fileBase(period);
      const enc = new TextEncoder();
      await deps.sendEmail(settings.reportEmail, emailSubject(report), emailText(report, sheetUrl), emailHtml(report, sheetUrl), [
        { filename: `${base}-summary.csv`, bytes: enc.encode(summaryCsv(report)) },
        { filename: `${base}-shifts.csv`, bytes: enc.encode(shiftsCsv(report)) },
        { filename: `${base}-summary.pdf`, bytes: summaryPdf(report) }
      ]);
      email = 'ok';
    } catch (e) {
      email = `failed: ${errMsg(e)}`;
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
    emailStatus: email,
    adminName: req.adminName ?? null,
    summary
  });

  const failed = [sheet, email].filter((s) => s.startsWith('failed')).length;
  const worked = [sheet, email].filter((s) => s === 'ok').length;
  const status = failed === 0 ? 'done' : worked > 0 || prior.sheetDone || prior.emailDone ? 'partial' : 'failed';
  const message =
    status === 'done'
      ? 'Report finished.'
      : status === 'partial'
        ? 'Part of the report failed. A scheduled run retries the failed part tomorrow.'
        : 'The report could not be delivered.';
  return { status, message, period: periodInfo, sheet, email, sheetUrl, summary };
}

/** Combine earlier scheduled runs for a period into what's already done. */
export function mergePriorRuns(runs: { sheet_status: string; email_status: string }[]): PriorRuns {
  return {
    sheetDone: runs.some((r) => isDone(r.sheet_status)),
    emailDone: runs.some((r) => isDone(r.email_status))
  };
}
