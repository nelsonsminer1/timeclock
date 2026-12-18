import { useState } from 'react';
import { formatDayTime, formatDuration, formatTime, MS_HOUR } from '../../supabase/functions/_shared/time.ts';
import { Button, useTick } from '../components/ui.tsx';
import { useKiosk } from '../lib/kiosk.tsx';
import { localDb } from '../lib/local.ts';
import { Section, useAdmin, type AdminTab } from './Admin.tsx';
import { PunchEditor } from './PunchEditor.tsx';

export function Now({ onGo }: { onGo: (t: AdminTab) => void }) {
  const { overview, tz, reload, openPunches } = useAdmin();
  const kiosk = useKiosk();
  const now = useTick(30_000);
  const [clockOut, setClockOut] = useState<{ id: string; name: string } | null>(null);
  const s = overview.settings;
  const maxMs = s.max_shift_hours * MS_HOUR;

  const active = overview.employees.filter((e) => e.active);
  const inNow = active.filter((e) => e.last?.kind === 'in' && now - Date.parse(e.last.at) <= maxMs);
  const forgot = active.filter((e) => e.last?.kind === 'in' && now - Date.parse(e.last.at) > maxMs);
  const out = active.filter((e) => !inNow.includes(e) && !forgot.includes(e));
  const pending = kiosk.queue.filter((q) => q.syncedAt === null && !q.rejected);
  const rejected = kiosk.queue.filter((q) => q.rejected);

  const todo: { text: string; tab: AdminTab }[] = [];
  if (!s.period_anchor) todo.push({ text: 'Set the pay period start date so reports know when each period ends.', tab: 'settings' });
  if (!s.report_email) todo.push({ text: 'Add the email address that gets the pay-period report.', tab: 'settings' });
  if (!s.sheet_id) todo.push({ text: 'Add the Google Sheet the report is written to.', tab: 'settings' });
  if (active.length === 0) todo.push({ text: 'Add your employees and their PINs.', tab: 'employees' });

  return (
    <>
      {todo.length > 0 && (
        <Section title="To finish setting up">
          <ul className="space-y-2">
            {todo.map((t) => (
              <li key={t.text}>
                <button type="button" onClick={() => onGo(t.tab)} className="w-full rounded-xl bg-amber-400/10 px-4 py-3 text-left text-amber-100 hover:bg-amber-400/15">
                  {t.text} <span className="font-semibold">→</span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title={`Clocked in now (${inNow.length})`}>
        {inNow.length === 0 ? (
          <p className="text-white/60">Nobody is clocked in.</p>
        ) : (
          <ul className="divide-y divide-white/10 rounded-2xl bg-white/5">
            {inNow.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <button type="button" className="text-left" onClick={() => openPunches(e.id)}>
                  <span className="block text-lg font-semibold">{e.name}</span>
                  <span className="text-white/60">
                    Since {formatTime(Date.parse(e.last!.at), tz)} · {formatDuration(now - Date.parse(e.last!.at))}
                  </span>
                </button>
                <Button onClick={() => setClockOut({ id: e.id, name: e.name })}>Clock out…</Button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {forgot.length > 0 && (
        <Section title="Probably forgot to clock out">
          <ul className="divide-y divide-white/10 rounded-2xl bg-amber-400/10">
            {forgot.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <span>
                  <span className="block text-lg font-semibold">{e.name}</span>
                  <span className="text-amber-100/80">Clocked in {formatDayTime(Date.parse(e.last!.at), tz)}, no clock-out after {s.max_shift_hours} h</span>
                </span>
                <Button onClick={() => openPunches(e.id)}>Fix in Punches</Button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title={`Not clocked in (${out.length})`}>
        <p className="text-white/70">{out.map((e) => e.name).join(', ') || '—'}</p>
      </Section>

      <Section title="This tablet">
        <div className="space-y-2 rounded-2xl bg-white/5 p-4 text-white/80">
          <p>
            {kiosk.online ? 'Connected.' : 'Offline.'} {pending.length ? `${pending.length} punch${pending.length === 1 ? '' : 'es'} waiting to sync.` : 'Every punch is synced.'}
          </p>
          {rejected.map((q) => (
            <div key={q.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-red-500/10 p-3">
              <span>
                The server refused {q.employeeName}’s clock-{q.kind} at {formatDayTime(q.at, tz)}: {q.error}
              </span>
              <span className="flex gap-2">
                <Button
                  onClick={async () => {
                    await localDb.queue.update(q.id, { rejected: false, error: null });
                    await kiosk.sync();
                    await reload();
                  }}
                >
                  Retry
                </Button>
                <Button variant="danger" onClick={() => localDb.queue.delete(q.id)}>
                  Discard
                </Button>
              </span>
            </div>
          ))}
        </div>
      </Section>

      {clockOut && (
        <PunchEditor
          employeeId={clockOut.id}
          employeeName={clockOut.name}
          initial={{ kind: 'out', at: Date.now(), reason: 'Clocked out by admin' }}
          onClose={() => setClockOut(null)}
          onSaved={async () => {
            setClockOut(null);
            await reload();
            await kiosk.refresh();
          }}
        />
      )}
    </>
  );
}
