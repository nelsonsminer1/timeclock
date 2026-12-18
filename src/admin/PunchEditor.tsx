import { useState } from 'react';
import { localDate, localTime24, zonedToUtc } from '../../supabase/functions/_shared/time.ts';
import { Button, ErrorText, Field, Modal } from '../components/ui.tsx';
import { adminApi, friendly } from '../lib/api.ts';
import { useAdmin } from './Admin.tsx';

interface Props {
  employeeId: string;
  employeeName: string;
  /** An existing punch to edit, or defaults for a new one. */
  punchId?: string;
  initial: { kind: 'in' | 'out'; at: number; reason?: string };
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}

export function PunchEditor({ employeeId, employeeName, punchId, initial, onClose, onSaved }: Props) {
  const { token, tz, run } = useAdmin();
  const [kind, setKind] = useState(initial.kind);
  const [date, setDate] = useState(localDate(initial.at, tz));
  const [time, setTime] = useState(localTime24(initial.at, tz));
  const [reason, setReason] = useState(initial.reason ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    if (reason.trim().length < 3) return setError('Write a short reason. It goes in the edit log.');
    setBusy(true);
    try {
      await run(fn());
      await onSaved();
    } catch (e) {
      setError(friendly(e));
      setBusy(false);
    }
  };

  // The inputs only hold minutes. If they weren't touched, keep the exact
  // moment (seconds matter: "clock out now" must land after a clock-in from
  // earlier in the same minute).
  const at = () => (date === localDate(initial.at, tz) && time === localTime24(initial.at, tz) ? initial.at : zonedToUtc(date, time, tz));
  const save = () =>
    act(() => (punchId ? adminApi.editPunch(token, punchId, kind, at(), reason.trim()) : adminApi.addPunch(token, employeeId, kind, at(), reason.trim())));
  const remove = () => act(() => adminApi.deletePunch(token, punchId!, reason.trim()));

  return (
    <Modal title={`${punchId ? 'Edit' : 'Add'} punch · ${employeeName}`} onClose={onClose}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Punch type">
          {(['in', 'out'] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              onClick={() => setKind(k)}
              className={`min-h-12 rounded-xl font-semibold ${kind === k ? (k === 'in' ? 'bg-emerald-500 text-emerald-950' : 'bg-orange-400 text-orange-950') : 'bg-white/10'}`}
            >
              Clock {k}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date">
            <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Time">
            <input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </Field>
        </div>
        <p className="text-sm text-white/55">Times are {tz.replace('_', ' ')} time.</p>
        <Field label="Reason (goes in the edit log)">
          <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Forgot to clock out, left at 5:00" />
        </Field>
        <ErrorText>{error}</ErrorText>
        <div className="flex flex-wrap gap-3 pt-1">
          <Button variant="primary" onClick={save} disabled={busy || !date || !time}>
            {punchId ? 'Save change' : 'Add punch'}
          </Button>
          {punchId && (
            <Button variant="danger" onClick={remove} disabled={busy}>
              Delete punch
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </Modal>
  );
}
