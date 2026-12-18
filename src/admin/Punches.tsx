import { useCallback, useEffect, useMemo, useState } from 'react';
import { computeHours, formatHundredths, toHundredths, type Punch, type Shift } from '../../supabase/functions/_shared/hours.ts';
import { currentPeriod, periodByIndex, periodForDate, type Period } from '../../supabase/functions/_shared/period.ts';
import { describeShiftFlag, weekLabel } from '../../supabase/functions/_shared/report.ts';
import { addDays, formatDay, formatDate, formatTime, localDate, MS_DAY, zonedParts } from '../../supabase/functions/_shared/time.ts';
import { Button, ErrorText, Modal } from '../components/ui.tsx';
import { adminApi, friendly, type ServerPunch } from '../lib/api.ts';
import { useKiosk } from '../lib/kiosk.tsx';
import { Section, useAdmin } from './Admin.tsx';
import { PunchEditor } from './PunchEditor.tsx';

/** The anchor to use; until one is set, periods start on this week's Monday. */
export function anchorOf(anchor: string | null, tz: string): string {
  if (anchor) return anchor;
  const today = localDate(Date.now(), tz);
  return addDays(today, -((zonedParts(Date.now(), tz).weekday + 6) % 7));
}

/** The pay period shown in Timesheets and Punches; shared, so both show the same one. */
export function usePeriodPicker() {
  const { overview, tz, periodDate, setPeriodDate } = useAdmin();
  const anchor = anchorOf(overview.settings.period_anchor, tz);
  const curIndex = currentPeriod(anchor, Date.now(), tz).index;
  const index = periodDate ? Math.min(curIndex, periodForDate(anchor, periodDate, tz).index) : curIndex;
  const period = useMemo(() => periodByIndex(anchor, index, tz), [anchor, index, tz]);
  const go = (i: number) => setPeriodDate(periodByIndex(anchor, Math.min(curIndex, i), tz).start);
  return { period, isCurrent: index === curIndex, prev: () => go(index - 1), next: () => go(index + 1) };
}

export function PeriodNav({ p }: { p: ReturnType<typeof usePeriodPicker> }) {
  return (
    <div className="flex items-center gap-2">
      <Button onClick={p.prev} aria-label="Previous pay period">
        ‹
      </Button>
      <span className="min-w-56 text-center font-semibold">
        {formatDate(p.period.start)} – {formatDate(p.period.end)}
        {p.isCurrent && <span className="block text-sm font-normal text-white/55">Current pay period</span>}
      </span>
      <Button onClick={p.next} disabled={p.isCurrent} aria-label="Next pay period">
        ›
      </Button>
    </div>
  );
}

type Editing = { punch?: ServerPunch; kind: 'in' | 'out'; at: number; reason?: string };

export function Punches({ initialEmployee }: { initialEmployee: string | null }) {
  const { overview, token, tz, run, reload } = useAdmin();
  const kiosk = useKiosk();
  const s = overview.settings;
  const [employeeId, setEmployeeId] = useState(initialEmployee ?? overview.employees.find((e) => e.active)?.id ?? overview.employees[0]?.id ?? '');
  const picker = usePeriodPicker();
  const period = picker.period;
  const [punches, setPunches] = useState<ServerPunch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const employee = overview.employees.find((e) => e.id === employeeId);

  const load = useCallback(async () => {
    if (!employeeId) return;
    setError(null);
    try {
      setPunches(await run(adminApi.punches(token, employeeId, period.startMs - 2 * MS_DAY, period.endMs + 2 * MS_DAY)));
    } catch (e) {
      setError(friendly(e));
    }
  }, [employeeId, period.startMs, period.endMs, run, token]);

  useEffect(() => {
    setPunches(null);
    void load();
  }, [load]);

  const byId = useMemo(() => new Map((punches ?? []).map((p) => [p.id, p])), [punches]);
  const hours = useMemo(() => {
    if (!punches) return null;
    const list: Punch[] = punches.map((p) => ({ id: p.id, employeeId: p.employee_id, kind: p.kind, at: Date.parse(p.at) }));
    return computeHours(list, { period, nowMs: Date.now(), maxShiftHours: s.max_shift_hours, overtimeAfterHours: Number(s.overtime_after_hours) });
  }, [punches, period, s.max_shift_hours, s.overtime_after_hours]);

  if (!employee) return <p className="text-white/60">Add an employee first.</p>;

  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <select className="input max-w-xs" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} aria-label="Employee">
          {overview.employees.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
              {e.active ? '' : ' (deactivated)'}
            </option>
          ))}
        </select>
        <PeriodNav p={picker} />
      </div>
      {!s.period_anchor && <p className="mb-4 rounded-xl bg-amber-400/10 px-4 py-3 text-amber-100">The pay period start date isn’t set, so these periods are a guess. Set it in Settings.</p>}
      <ErrorText>{error}</ErrorText>

      {hours && <Totals period={period} hours={hours} />}

      <Section
        title="Shifts"
        action={
          <Button variant="primary" onClick={() => setEditing({ kind: 'in', at: Date.now() })}>
            Add missed punch
          </Button>
        }
      >
        {!hours ? (
          <p className="text-white/60">Loading…</p>
        ) : hours.shifts.length === 0 ? (
          <p className="text-white/60">No punches in this pay period.</p>
        ) : (
          <ul className="space-y-3">
            {hours.shifts.map((sh) => (
              <ShiftCard
                key={(sh.inPunch ?? sh.outPunch)!.id}
                shift={sh}
                tz={tz}
                maxShift={s.max_shift_hours}
                full={(id) => byId.get(id)}
                onEdit={(p) => setEditing({ punch: p, kind: p.kind, at: Date.parse(p.at) })}
                onAdd={(kind, at) => setEditing({ kind, at, reason: kind === 'out' ? 'Forgot to clock out' : 'Forgot to clock in' })}
                onPhoto={async (path) => {
                  try {
                    setPhoto(await adminApi.photoUrl(path));
                  } catch (e) {
                    setError(friendly(e));
                  }
                }}
              />
            ))}
          </ul>
        )}
      </Section>

      {editing && (
        <PunchEditor
          employeeId={employee.id}
          employeeName={employee.name}
          punchId={editing.punch?.id}
          initial={{ kind: editing.kind, at: editing.at, reason: editing.reason }}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
            await reload();
            await kiosk.refresh();
          }}
        />
      )}
      {photo && (
        <Modal title="Punch photo" onClose={() => setPhoto(null)}>
          <img src={photo} alt="Photo taken at the punch" className="w-full rounded-xl" />
        </Modal>
      )}
    </>
  );
}

function Totals({ period, hours }: { period: Period; hours: ReturnType<typeof computeHours> }) {
  const cells: [string, number][] = [
    [weekLabel(period, 0), hours.weeks[0]],
    [weekLabel(period, 1), hours.weeks[1]],
    ['Regular', hours.regular],
    ['Overtime', hours.overtime],
    ['Total', hours.total]
  ];
  return (
    <div className="mb-8 grid grid-cols-2 gap-3 sm:grid-cols-5">
      {cells.map(([label, v], i) => (
        <div key={label} className={`rounded-2xl p-4 ${i === 4 ? 'bg-brand/25' : 'bg-white/5'}`}>
          <p className="text-sm text-white/60">{label}</p>
          <p className="num text-3xl font-bold">{formatHundredths(v)}</p>
        </div>
      ))}
    </div>
  );
}

function ShiftCard({
  shift,
  tz,
  maxShift,
  full,
  onEdit,
  onAdd,
  onPhoto
}: {
  shift: Shift;
  tz: string;
  maxShift: number;
  full: (id: string) => ServerPunch | undefined;
  onEdit: (p: ServerPunch) => void;
  onAdd: (kind: 'in' | 'out', at: number) => void;
  onPhoto: (path: string) => void;
}) {
  const first = (shift.inPunch ?? shift.outPunch)!;
  const crosses = shift.inPunch && shift.outPunch && localDate(shift.inPunch.at, tz) !== localDate(shift.outPunch.at, tz);

  const punchButton = (p: Shift['inPunch'], label: string) => {
    if (!p) return null;
    const sp = full(p.id);
    return (
      <span className="flex items-center gap-1">
        <button type="button" onClick={() => sp && onEdit(sp)} className="min-h-11 rounded-lg px-2 text-left hover:bg-white/10" aria-label={`Edit ${label}`}>
          <span className="block text-xs text-white/50">{label}</span>
          <span className="num text-lg font-semibold">
            {crosses && label === 'Out' ? `${formatDay(p.at, tz)}, ` : ''}
            {formatTime(p.at, tz)}
          </span>
          {sp?.source === 'admin' && <span className="ml-1 text-xs text-white/50">(admin)</span>}
        </button>
        {sp?.photo_path && (
          <button type="button" onClick={() => onPhoto(sp.photo_path!)} className="min-h-11 rounded-lg px-2 text-sm text-white/60 hover:bg-white/10">
            Photo
          </button>
        )}
      </span>
    );
  };

  return (
    <li className={`rounded-2xl p-4 ${shift.flag && shift.flag !== 'long_shift' && shift.flag !== 'open' ? 'bg-amber-400/10 ring-1 ring-amber-300/40' : 'bg-white/5'}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="min-w-32 font-semibold">{formatDay(first.at, tz)}</span>
        <span className="flex flex-1 flex-wrap items-center gap-2">
          {punchButton(shift.inPunch, 'In') ?? <span className="px-2 text-amber-200">No clock-in</span>}
          <span className="text-white/40">→</span>
          {punchButton(shift.outPunch, 'Out') ?? <span className="px-2 text-amber-200">{shift.flag === 'open' ? 'Still clocked in' : 'No clock-out'}</span>}
        </span>
        <span className="num text-2xl font-bold">{formatHundredths(toHundredths(shift.countedMs))} h</span>
      </div>
      {shift.flag && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-amber-100">{describeShiftFlag(shift, tz, maxShift)}</p>
          {shift.flag === 'missing_out' && <Button onClick={() => onAdd('out', Math.min(Date.now(), shift.inPunch!.at + 8 * 3_600_000))}>Add clock-out</Button>}
          {shift.flag === 'missing_in' && <Button onClick={() => onAdd('in', shift.outPunch!.at - 8 * 3_600_000)}>Add clock-in</Button>}
        </div>
      )}
    </li>
  );
}
