// pay-report Edge Function
//
// Called two ways:
//  1. Daily by pg_cron with the header `x-cron-secret: <CRON_SECRET>`.
//     Reports the pay period that just ended (once), and prunes old photos.
//  2. By the kiosk's "Run report now" button with { adminToken, which }.
//
// Secrets (Supabase dashboard > Edge Functions > Secrets):
//   CRON_SECRET             the same random string the cron job sends
//   GOOGLE_SERVICE_ACCOUNT  the service account's JSON key (whole file)
//   RESEND_API_KEY          from resend.com
//   REPORT_FROM             optional, default "Time Clock <onboarding@resend.dev>"
//   PHOTO_RETENTION_DAYS    optional, default 90
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided automatically.
//
// Deploy with JWT verification off (it checks its own secrets):
//   npx supabase functions deploy pay-report --no-verify-jwt

import { createClient } from 'npm:@supabase/supabase-js@2';
import { parseRecipients, sendEmail } from '../_shared/email.ts';
import { googleAccessToken, parseServiceAccount, spreadsheetIdFrom, writeSheetTab } from '../_shared/google.ts';
import type { Punch } from '../_shared/hours.ts';
import { mergePriorRuns, runPayReport, type JobDeps } from '../_shared/job.ts';
import { MS_DAY } from '../_shared/time.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

const env = (name: string) => Deno.env.get(name)?.trim() || null;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'Use POST.' });

  const url = env('SUPABASE_URL');
  // Provided automatically. SERVICE_ROLE_KEY is a fallback you can add yourself
  // (Edge Functions > Secrets) if your project doesn't provide the first one.
  const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY') ?? env('SERVICE_ROLE_KEY');
  if (!url || !serviceKey) {
    return reply(500, { error: 'No service key. Add an Edge Function secret SERVICE_ROLE_KEY with your secret (service_role) key.' });
  }
  const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const body = await req.json().catch(() => ({}));

  // Who is calling?
  let trigger: 'schedule' | 'manual';
  let adminName: string | null = null;
  const cronHeader = req.headers.get('x-cron-secret');
  if (cronHeader !== null) {
    const secret = env('CRON_SECRET');
    if (!secret || !safeEqual(cronHeader, secret)) return reply(401, { error: 'Wrong or missing CRON_SECRET.' });
    trigger = 'schedule';
  } else if (typeof body.adminToken === 'string' && body.adminToken.length >= 32) {
    const { data, error } = await db
      .from('admin_sessions')
      .select('expires_at, admins(name, active)')
      .eq('token_hash', await sha256Hex(body.adminToken))
      .maybeSingle();
    if (error) return reply(500, { error: error.message });
    const admin = Array.isArray(data?.admins) ? data?.admins[0] : data?.admins;
    if (!data || new Date(data.expires_at).getTime() < Date.now() || !admin?.active) {
      return reply(401, { error: 'Your admin session ended. Unlock admin again.' });
    }
    adminName = admin.name;
    trigger = 'manual';
  } else {
    return reply(401, { error: 'Not allowed.' });
  }

  const googleJson = env('GOOGLE_SERVICE_ACCOUNT');
  const resendKey = env('RESEND_API_KEY');

  const deps: JobDeps = {
    now: () => Date.now(),
    async loadSettings() {
      const { data, error } = await db.from('settings').select('*').eq('id', 1).single();
      if (error) throw new Error(`Could not read settings: ${error.message}`);
      return {
        companyName: data.company_name,
        timeZone: data.time_zone,
        periodAnchor: data.period_anchor,
        maxShiftHours: data.max_shift_hours,
        overtimeAfterHours: Number(data.overtime_after_hours),
        reportEmail: parseRecipients(data.report_email ?? ''),
        sheetId: data.sheet_id ? spreadsheetIdFrom(data.sheet_id) : null
      };
    },
    async loadEmployees() {
      const { data, error } = await db.from('employees').select('id, name, active');
      if (error) throw new Error(`Could not read employees: ${error.message}`);
      return data;
    },
    async loadPunches(fromMs, toMs) {
      const out: Punch[] = [];
      const page = 1000; // the API returns at most 1,000 rows per request
      for (let i = 0; ; i += page) {
        const { data, error } = await db
          .from('punches')
          .select('id, employee_id, kind, at')
          .is('deleted_at', null)
          .gte('at', new Date(fromMs).toISOString())
          .lt('at', new Date(toMs).toISOString())
          .order('at')
          .order('id')
          .range(i, i + page - 1);
        if (error) throw new Error(`Could not read punches: ${error.message}`);
        for (const p of data) out.push({ id: p.id, employeeId: p.employee_id, kind: p.kind, at: Date.parse(p.at) });
        if (data.length < page) return out;
      }
    },
    async priorScheduledRuns(periodStart) {
      const { data, error } = await db
        .from('report_runs')
        .select('sheet_status, email_status')
        .eq('trigger', 'schedule')
        .eq('period_start', periodStart);
      if (error) throw new Error(`Could not read report history: ${error.message}`);
      return mergePriorRuns(data);
    },
    async saveRun(r) {
      const { error } = await db.from('report_runs').insert({
        trigger: r.trigger,
        period_start: r.periodStart,
        period_end: r.periodEnd,
        sheet_status: r.sheetStatus,
        email_status: r.emailStatus,
        admin_name: r.adminName,
        summary: r.summary
      });
      if (error) console.error('saving report run failed', error.message);
    },
    writeSheet: googleJson
      ? async (spreadsheetId, title, rows, boldRows) => {
          const token = await googleAccessToken(parseServiceAccount(googleJson));
          return writeSheetTab(token, spreadsheetId, title, rows, boldRows);
        }
      : null,
    sendEmail: resendKey
      ? async (to, subject, text, html, attachments) => {
          await sendEmail(resendKey, { from: env('REPORT_FROM') ?? 'Time Clock <onboarding@resend.dev>', to, subject, text, html, attachments });
        }
      : null
  };

  if (trigger === 'schedule') {
    try {
      await prunePhotos(db, Number(env('PHOTO_RETENTION_DAYS') ?? 90));
    } catch (e) {
      console.error('photo cleanup failed', e);
    }
  }

  try {
    const result = await runPayReport(deps, { trigger, which: body.which === 'current' ? 'current' : 'last', adminName });
    console.log(JSON.stringify({ trigger, ...result }));
    return reply(200, result);
  } catch (e) {
    console.error(e);
    return reply(500, { status: 'failed', message: e instanceof Error ? e.message : String(e) });
  }
});

/** Delete punch photos older than `days` so the free storage tier never fills up. */
// deno-lint-ignore no-explicit-any
async function prunePhotos(db: any, days: number) {
  if (!(days > 0)) return;
  const cutoff = new Date(Date.now() - days * MS_DAY).toISOString();
  const { data, error } = await db.from('punches').select('id, photo_path').not('photo_path', 'is', null).lt('at', cutoff).limit(500);
  if (error) throw error;
  for (let i = 0; i < data.length; i += 100) {
    const batch = data.slice(i, i + 100);
    const { error: rmError } = await db.storage.from('punch-photos').remove(batch.map((p: { photo_path: string }) => p.photo_path));
    if (rmError) throw rmError;
    await db
      .from('punches')
      .update({ photo_path: null })
      .in('id', batch.map((p: { id: string }) => p.id));
  }
}
