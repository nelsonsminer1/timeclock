// Talking to Supabase. The tablet only ever calls database functions (RPCs);
// tables are closed to it. See supabase/migrations for what each one does.

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { LastPunch, Snapshot } from './local.ts';
import { SendError, type PunchSender } from './sync.ts';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY) as string | undefined;

export const supabase: SupabaseClient | null =
  url && key
    ? createClient(url, key, { auth: { storageKey: 'timeclock-auth', persistSession: true, autoRefreshToken: true } })
    : null;

export function client(): SupabaseClient {
  if (!supabase) throw new Error('Supabase is not configured');
  return supabase;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly hint: string | null,
    readonly network: boolean
  ) {
    super(message);
  }
}

interface RawError {
  message?: string;
  code?: string;
  hint?: string | null;
  details?: string | null;
}

function isNetwork(e: RawError): boolean {
  const m = `${e.message ?? ''} ${e.details ?? ''}`;
  return !e.code && /fetch|network|load failed|timed out|offline/i.test(m);
}

export function toApiError(e: RawError): ApiError {
  return new ApiError(e.message ?? 'Unknown error', e.code ?? '', e.hint ?? null, isNetwork(e));
}

async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await client().rpc(fn, args);
  if (error) throw toApiError(error);
  return data as T;
}

// Plain-English messages for the errors the database raises.
const MESSAGES: Record<string, string> = {
  not_kiosk: 'This tablet’s sign-in isn’t registered as a kiosk yet.',
  admin_session_expired: 'Admin was locked. Enter your admin PIN again.',
  pin_in_use: 'Another person already uses that PIN.',
  pin_format: 'Employee PINs are exactly 4 digits.',
  pin_required: 'Enter a PIN.',
  admin_pin_format: 'Admin PINs are 4 to 8 digits.',
  name_required: 'Enter a name.',
  reason_required: 'Say why the punch is being changed.',
  punch_in_future: 'That time is in the future.',
  bad_time_zone: 'That time zone isn’t recognized. Use a name like America/New_York.',
  last_admin: 'Keep at least one active admin.',
  admin_exists: 'An admin already exists. Use the admin PIN.',
  not_found: 'That record no longer exists. Refresh and try again.'
};

export function friendly(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.network) return 'No connection to the server. Check the Wi-Fi and try again.';
    return MESSAGES[e.message] ?? e.hint ?? e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

// ------------------------------------------------------------------ kiosk

interface RawSnapshot {
  server_time: string;
  has_admin: boolean;
  settings: Snapshot['settings'];
  employees: (Omit<Snapshot['employees'][number], 'last'> & { last: { id: string; kind: 'in' | 'out'; at: string } | null })[];
}

export async function fetchSnapshot(): Promise<Snapshot> {
  const raw = await rpc<RawSnapshot>('kiosk_snapshot');
  const last = (l: RawSnapshot['employees'][number]['last']): LastPunch | null => (l ? { id: l.id, kind: l.kind, at: Date.parse(l.at) } : null);
  return {
    fetchedAt: Date.now(),
    serverTime: Date.parse(raw.server_time),
    hasAdmin: raw.has_admin,
    settings: raw.settings,
    employees: raw.employees.map((e) => ({ ...e, last: last(e.last) }))
  };
}

export const isKiosk = () => rpc<boolean>('is_kiosk');

// Errors the server will never accept, so retrying is pointless.
const PERMANENT = new Set(['bad_kind', 'punch_in_future', 'punch_too_old', 'unknown_employee']);

export const punchSender: PunchSender = {
  async uploadPhoto(path, photo) {
    const { error } = await client().storage.from('punch-photos').upload(path, photo, { contentType: 'image/jpeg', upsert: false });
    if (!error) return;
    const status = Number((error as { statusCode?: string | number }).statusCode ?? (error as { status?: number }).status ?? 0);
    if (status === 409 || /already exists|duplicate/i.test(error.message)) return; // uploaded on an earlier try
    const network = !status && /fetch|network|load failed/i.test(error.message);
    throw new SendError(`Photo upload: ${error.message}`, !network && status >= 400 && status < 500);
  },
  async sendPunch(p) {
    try {
      await rpc('kiosk_punch', {
        p_id: p.id,
        p_employee: p.employeeId,
        p_kind: p.kind,
        p_at: new Date(p.at).toISOString(),
        p_device: p.deviceId,
        p_photo_path: p.photoPath
      });
    } catch (e) {
      const err = e as ApiError;
      const permanent = PERMANENT.has(err.message) || /^(22|23)/.test(err.code);
      throw new SendError(err.hint ?? err.message, permanent);
    }
  }
};

// ------------------------------------------------------------------ admin

export interface AdminSession {
  token: string;
  admin: { id: string; name: string };
}

export type LoginResult = ({ ok: true } & AdminSession) | { ok: false; error: 'wrong_pin' | 'locked'; tries_left?: number; retry_at?: string };

export interface AdminEmployee {
  id: string;
  name: string;
  active: boolean;
  created_at: string;
  last: ServerPunch | null;
}

export interface ServerPunch {
  id: string;
  employee_id: string;
  kind: 'in' | 'out';
  at: string;
  source: 'kiosk' | 'admin';
  photo_path: string | null;
  device_id: string | null;
  received_at: string;
}

export interface Settings {
  company_name: string;
  time_zone: string;
  period_anchor: string | null;
  max_shift_hours: number;
  overtime_after_hours: number;
  photos_enabled: boolean;
  sheet_id: string | null;
  updated_at: string;
}

export interface Overview {
  admin: { id: string; name: string };
  settings: Settings;
  employees: AdminEmployee[];
  admins: { id: string; name: string; active: boolean }[];
}

export interface AuditEntry {
  id: number;
  at: string;
  admin_name: string;
  action: string;
  employee_id: string | null;
  employee_name: string | null;
  punch_id: string | null;
  details: { before?: Record<string, unknown>; after?: Record<string, unknown>; pin_changed?: boolean };
  reason: string | null;
}

export interface ReportRun {
  id: number;
  created_at: string;
  trigger: 'schedule' | 'manual';
  period_start: string;
  period_end: string;
  sheet_status: string;
  admin_name: string | null;
  summary: { total: number; regular: number; overtime: number; review: number; employees: number; sheetUrl: string | null } | null;
}

export interface RunReportResult {
  status: 'done' | 'failed' | 'skipped';
  message: string;
  period?: { start: string; end: string };
  sheet?: string;
  sheetUrl?: string | null;
}

const iso = (ms: number) => new Date(ms).toISOString();

export const adminApi = {
  bootstrap: (name: string, pin: string) => rpc<AdminSession>('admin_bootstrap', { p_name: name, p_pin: pin }),
  login: (pin: string) => rpc<LoginResult>('admin_login', { p_pin: pin }),
  logout: (token: string) => rpc<void>('admin_logout', { p_token: token }),
  overview: (token: string) => rpc<Overview>('admin_overview', { p_token: token }),
  saveEmployee: (token: string, id: string | null, name: string, pin: string | null, active: boolean) =>
    rpc<{ id: string }>('admin_save_employee', { p_token: token, p_id: id, p_name: name, p_pin: pin, p_active: active }),
  punches: (token: string, employeeId: string | null, fromMs: number, toMs: number) =>
    rpc<ServerPunch[]>('admin_punches', { p_token: token, p_employee: employeeId, p_from: iso(fromMs), p_to: iso(toMs) }),
  addPunch: (token: string, employeeId: string, kind: 'in' | 'out', atMs: number, reason: string) =>
    rpc<ServerPunch>('admin_add_punch', { p_token: token, p_employee: employeeId, p_kind: kind, p_at: iso(atMs), p_reason: reason }),
  editPunch: (token: string, id: string, kind: 'in' | 'out', atMs: number, reason: string) =>
    rpc<ServerPunch>('admin_edit_punch', { p_token: token, p_id: id, p_kind: kind, p_at: iso(atMs), p_reason: reason }),
  deletePunch: (token: string, id: string, reason: string) => rpc<void>('admin_delete_punch', { p_token: token, p_id: id, p_reason: reason }),
  audit: (token: string, limit = 200) => rpc<AuditEntry[]>('admin_audit', { p_token: token, p_limit: limit }),
  saveSettings: (token: string, s: Partial<Settings>) => rpc<Settings>('admin_save_settings', { p_token: token, p_settings: s }),
  saveAdmin: (token: string, id: string | null, name: string, pin: string | null, active: boolean) =>
    rpc<{ id: string }>('admin_save_admin', { p_token: token, p_id: id, p_name: name, p_pin: pin, p_active: active }),
  reportRuns: (token: string) => rpc<ReportRun[]>('admin_report_runs', { p_token: token }),

  /** Write one pay period (the one containing periodStart) to the Google Sheet. */
  async sendToSheet(token: string, periodStart: string): Promise<RunReportResult> {
    const { data, error } = await client().functions.invoke('pay-report', { body: { adminToken: token, periodStart } });
    if (error) {
      const ctx = (error as { context?: Response }).context;
      let msg = error.message;
      if (ctx && typeof ctx.json === 'function') {
        const body = await ctx.json().catch(() => null);
        msg = body?.error ?? body?.message ?? msg;
      }
      if (/Failed to send a request|fetch/i.test(msg)) msg = 'Could not reach the pay-report function. Is it deployed? (README step G1)';
      throw new Error(msg);
    }
    return data as RunReportResult;
  },

  async photoUrl(path: string): Promise<string> {
    const { data, error } = await client().storage.from('punch-photos').createSignedUrl(path, 300);
    if (error) throw new Error(error.message);
    return data.signedUrl;
  }
};
