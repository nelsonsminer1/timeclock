import { useState } from 'react';
import { formatDayTime } from '../../supabase/functions/_shared/time.ts';
import { Button, ErrorText, Field, Modal, Toggle } from '../components/ui.tsx';
import { adminApi, friendly, type AdminEmployee } from '../lib/api.ts';
import { useKiosk } from '../lib/kiosk.tsx';
import { Section, useAdmin } from './Admin.tsx';

export function Employees() {
  const { overview, tz, openPunches } = useAdmin();
  const [editing, setEditing] = useState<AdminEmployee | 'new' | null>(null);
  const active = overview.employees.filter((e) => e.active);
  const inactive = overview.employees.filter((e) => !e.active);

  const row = (e: AdminEmployee) => (
    <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <span>
        <span className="block text-lg font-semibold">{e.name}</span>
        <span className="text-sm text-white/55">
          {e.last ? `Last clock-${e.last.kind} ${formatDayTime(Date.parse(e.last.at), tz)}` : 'No punches yet'}
        </span>
      </span>
      <span className="flex gap-2">
        <Button onClick={() => openPunches(e.id)}>Punches</Button>
        <Button onClick={() => setEditing(e)}>Edit</Button>
      </span>
    </li>
  );

  return (
    <>
      <Section
        title={`Employees (${active.length})`}
        action={
          <Button variant="primary" onClick={() => setEditing('new')}>
            Add employee
          </Button>
        }
      >
        {active.length === 0 ? <p className="text-white/60">No employees yet.</p> : <ul className="divide-y divide-white/10 rounded-2xl bg-white/5">{active.map(row)}</ul>}
      </Section>
      {inactive.length > 0 && (
        <Section title={`Deactivated (${inactive.length})`}>
          <p className="mb-3 text-sm text-white/55">Deactivated employees can’t clock in. Their hours stay in past timesheets.</p>
          <ul className="divide-y divide-white/10 rounded-2xl bg-white/5 opacity-75">{inactive.map(row)}</ul>
        </Section>
      )}
      {editing && <EmployeeForm employee={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function EmployeeForm({ employee, onClose }: { employee: AdminEmployee | null; onClose: () => void }) {
  const { token, run, reload } = useAdmin();
  const kiosk = useKiosk();
  const [name, setName] = useState(employee?.name ?? '');
  const [pin, setPin] = useState('');
  const [active, setActive] = useState(employee?.active ?? true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const clockedIn = employee?.last?.kind === 'in';

  const save = async () => {
    setError(null);
    if (!name.trim()) return setError('Enter a name.');
    if ((!employee || pin) && !/^\d{4}$/.test(pin)) return setError('The PIN must be exactly 4 digits.');
    setBusy(true);
    try {
      await run(adminApi.saveEmployee(token, employee?.id ?? null, name.trim(), pin || null, active));
      await reload();
      await kiosk.refresh();
      onClose();
    } catch (e) {
      setError(friendly(e));
      setBusy(false);
    }
  };

  return (
    <Modal title={employee ? `Edit ${employee.name}` : 'Add employee'} onClose={onClose}>
      <div className="space-y-4">
        <Field label="Name">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" maxLength={80} />
        </Field>
        <Field label={employee ? 'New PIN (leave blank to keep the current one)' : 'PIN (4 digits)'} hint="Each active employee needs a different PIN. Tell them their PIN in person.">
          <input
            className="input num tracking-[0.5em]"
            inputMode="numeric"
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
            autoComplete="off"
            placeholder="••••"
          />
        </Field>
        {employee && (
          <Toggle
            checked={active}
            onChange={setActive}
            label="Active"
            hint={active ? 'Can clock in and out.' : 'Can’t clock in. Past hours are kept.'}
          />
        )}
        {employee && !active && clockedIn && (
          <p className="rounded-lg bg-amber-400/10 px-3 py-2 text-sm text-amber-100">{employee.name} is clocked in. Add their clock-out under Punches first, or the open shift will be flagged in the report.</p>
        )}
        <ErrorText>{error}</ErrorText>
        <div className="flex gap-3 pt-1">
          <Button variant="primary" onClick={save} disabled={busy}>
            Save
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </Modal>
  );
}
