import { useEffect, useState } from 'react';
import { formatDayTime, formatTime, localDate } from '../../supabase/functions/_shared/time.ts';
import { ErrorText } from '../components/ui.tsx';
import { adminApi, friendly, type AuditEntry } from '../lib/api.ts';
import { Section, useAdmin } from './Admin.tsx';

const punchText = (v: Record<string, unknown> | undefined, tz: string) =>
  v ? `clock-${String(v.kind)} ${formatDayTime(Date.parse(String(v.at)), tz)}` : '';

const SETTING_NAMES: Record<string, string> = {
  company_name: 'company name',
  time_zone: 'time zone',
  period_anchor: 'pay period start',
  max_shift_hours: 'max shift hours',
  sheet_id: 'Google Sheet',
  client_hours: 'hours by client',
  overtime_after_hours: 'overtime after'
};

/** One readable line: who changed what. */
export function describeAudit(e: AuditEntry, tz: string): string {
  const who = e.employee_name ?? 'an employee';
  const { before, after, pin_changed } = e.details;
  switch (e.action) {
    case 'punch_added':
      return `Added ${who}’s ${punchText(after, tz)}`;
    case 'punch_edited': {
      if (before?.kind === after?.kind) {
        const b = Date.parse(String(before?.at));
        const a = Date.parse(String(after?.at));
        const to = localDate(a, tz) === localDate(b, tz) ? formatTime(a, tz) : formatDayTime(a, tz);
        return `Changed ${who}’s clock-${String(after?.kind)} from ${formatDayTime(b, tz)} to ${to}`;
      }
      return `Changed ${who}’s ${punchText(before, tz)} to ${punchText(after, tz)}`;
    }
    case 'note_edited': {
      const q = (v: unknown) => (v ? `“${String(v)}”` : '(none)');
      return `Changed ${who}’s note on the ${punchText(after, tz)}: ${q(before?.note)} → ${q(after?.note)}`;
    }
    case 'punch_deleted':
      return `Deleted ${who}’s ${punchText(before, tz)}`;
    case 'employee_added':
      return `Added employee ${String(after?.name)}`;
    case 'employee_deactivated':
      return `Deactivated ${String(after?.name)}`;
    case 'employee_reactivated':
      return `Reactivated ${String(after?.name)}`;
    case 'employee_updated': {
      const parts: string[] = [];
      if (before?.name !== after?.name) parts.push(`renamed ${String(before?.name)} → ${String(after?.name)}`);
      if (pin_changed) parts.push(`changed ${String(after?.name)}’s PIN`);
      return parts.length ? parts.join(', ').replace(/^./, (c) => c.toUpperCase()) : `Updated ${String(after?.name)}`;
    }
    case 'admin_added':
      return `Added admin ${String(after?.name)}`;
    case 'admin_updated': {
      const parts: string[] = [];
      if (before?.name !== after?.name) parts.push(`renamed admin ${String(before?.name)} → ${String(after?.name)}`);
      if (before?.active !== after?.active) parts.push(`${after?.active ? 'reactivated' : 'deactivated'} admin ${String(after?.name)}`);
      if (pin_changed) parts.push(`changed admin PIN for ${String(after?.name)}`);
      return (parts.join(', ') || `updated admin ${String(after?.name)}`).replace(/^./, (c) => c.toUpperCase());
    }
    case 'settings_changed': {
      const changed = Object.keys(after ?? {})
        .filter((k) => JSON.stringify(before?.[k]) !== JSON.stringify(after?.[k]))
        .map((k) => `${SETTING_NAMES[k] ?? k}: ${before?.[k] ?? '—'} → ${after?.[k] ?? '—'}`);
      return changed.length ? `Settings: ${changed.join('; ')}` : 'Saved settings (no changes)';
    }
    default:
      return e.action;
  }
}

export function Log() {
  const { token, tz, run } = useAdmin();
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    run(adminApi.audit(token, 300))
      .then(setEntries)
      .catch((e) => setError(friendly(e)));
  }, [run, token]);

  return (
    <Section title="Edit log">
      <p className="mb-4 text-white/70">Every change made in admin, newest first. Entries can’t be edited or deleted.</p>
      <ErrorText>{error}</ErrorText>
      {!entries ? (
        <p className="text-white/60">Loading…</p>
      ) : entries.length === 0 ? (
        <p className="text-white/60">No changes yet.</p>
      ) : (
        <ul className="divide-y divide-white/10 rounded-2xl bg-white/5">
          {entries.map((e) => (
            <li key={e.id} className="px-4 py-3">
              <p className="text-sm text-white/55">
                {formatDayTime(Date.parse(e.at), tz)} · <span className="font-semibold text-white/80">{e.admin_name}</span>
              </p>
              <p className="mt-0.5">{describeAudit(e, tz)}</p>
              {e.reason && <p className="mt-0.5 text-sm text-white/65">Reason: {e.reason}</p>}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
