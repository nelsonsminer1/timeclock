import { useCallback, useEffect, useRef, useState } from 'react';
import { formatDuration, formatTime, formatDayTime, zonedParts } from '../../supabase/functions/_shared/time.ts';
import { Admin } from '../admin/Admin.tsx';
import { PinPad } from '../components/PinPad.tsx';
import { TouchKeyboard } from '../components/TouchKeyboard.tsx';
import { Button, ErrorText, Field, useTick } from '../components/ui.tsx';
import { adminApi, friendly, type AdminSession } from '../lib/api.ts';
import { useKiosk } from '../lib/kiosk.tsx';
import type { KioskEmployee } from '../lib/local.ts';
import { findByPin, pinMatches, Throttle } from '../lib/pin.ts';
import type { Status } from '../lib/status.ts';

type View =
  | { k: 'home' }
  | { k: 'names' }
  | { k: 'pin'; emp: KioskEmployee }
  | { k: 'choose'; emps: KioskEmployee[] }
  | { k: 'action'; emp: KioskEmployee; note?: string }
  | { k: 'note'; emp: KioskEmployee; note: string }
  | { k: 'done'; name: string; kind: 'in' | 'out'; at: number; shiftMs: number | null; missed: boolean; queued: boolean; noted: boolean }
  | { k: 'admin-pin' }
  | { k: 'admin'; session: AdminSession };

const NOTE_MAX = 500;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Go back to the home screen after `ms` without a touch. */
function useIdle(ms: number, onIdle: () => void, active = true) {
  const cb = useRef(onIdle);
  cb.current = onIdle;
  useEffect(() => {
    if (!active) return;
    let t = setTimeout(() => cb.current(), ms);
    const reset = () => {
      clearTimeout(t);
      t = setTimeout(() => cb.current(), ms);
    };
    const events = ['pointerdown', 'keydown'];
    events.forEach((e) => window.addEventListener(e, reset));
    return () => {
      clearTimeout(t);
      events.forEach((e) => window.removeEventListener(e, reset));
    };
  }, [ms, active]);
}

const throttle = new Throttle();

export function Kiosk() {
  const k = useKiosk();
  const [view, setView] = useState<View>({ k: 'home' });
  const home = useCallback(() => setView({ k: 'home' }), []);
  const settings = k.snapshot?.settings;

  useIdle(view.k === 'action' ? 20_000 : view.k === 'note' ? 60_000 : 30_000, home, view.k !== 'home' && view.k !== 'done' && view.k !== 'admin');

  const doPunch = async (emp: KioskEmployee, kind: 'in' | 'out', note: string) => {
    const status = k.statusOf(emp);
    let q;
    try {
      q = await k.punch(emp, kind, note);
    } catch {
      home(); // the clock isn't set: the waiting screen explains
      return;
    }
    setView({
      k: 'done',
      name: emp.name,
      kind,
      at: q.at,
      shiftMs: kind === 'out' && status.state === 'in' ? q.at - status.since : null,
      missed: status.state === 'out' && !!status.missedOut,
      queued: !navigator.onLine || !k.online,
      noted: !!q.note
    });
  };

  if (!k.snapshot || !settings) {
    return (
      <Centered>
        <h1 className="text-3xl font-bold">Getting ready…</h1>
        <p className="mt-3 max-w-md text-lg text-white/70">
          {k.online
            ? 'Downloading the employee list.'
            : 'This tablet needs to reach the internet once to download the employee list. Check the Wi-Fi.'}
        </p>
      </Centered>
    );
  }

  const tz = settings.time_zone;

  if (!k.clockOk && view.k !== 'admin' && view.k !== 'admin-pin') {
    return (
      <div className="flex min-h-full flex-col pb-safe">
        <TopBar />
        <main className="flex flex-1 flex-col items-center justify-center px-safe py-10 text-center">
          <h1 className="text-4xl font-bold">Waiting for the correct time</h1>
          <p className="mt-4 max-w-xl text-xl text-white/75">
            This clock restarted without the internet, so its time may be wrong. Clocking in and out starts again as soon as it’s back online.
          </p>
          <p className="mt-4 max-w-xl text-lg text-white/60">Starting or ending a shift right now? Tell your manager the time so they can add it.</p>
        </main>
      </div>
    );
  }

  switch (view.k) {
    case 'admin':
      return <Admin session={view.session} onLock={home} />;
    case 'admin-pin':
      return <AdminGate onCancel={home} onUnlock={(session) => setView({ k: 'admin', session })} />;
    case 'done':
      return <Done view={view} tz={tz} onClose={home} />;
    case 'note':
      return (
        <NoteEntry
          emp={view.emp}
          kind={k.statusOf(view.emp).state === 'in' ? 'out' : 'in'}
          note={view.note}
          onChange={(note) => setView({ ...view, note })}
          clients={!!settings.client_hours}
          onBack={() => setView({ k: 'action', emp: view.emp, note: view.note })}
          onPunch={(kind) => doPunch(view.emp, kind, view.note)}
        />
      );
    case 'action':
      return (
        <Action
          emp={view.emp}
          status={k.statusOf(view.emp)}
          tz={tz}
          now={k.now}
          note={view.note ?? ''}
          canNote={!!settings.notes}
          noteLabel={settings.client_hours ? 'Add clients & hours' : 'Add a note'}
          onNote={() => setView({ k: 'note', emp: view.emp, note: view.note ?? '' })}
          onCancel={home}
          onPunch={(kind) => doPunch(view.emp, kind, view.note ?? '')}
        />
      );
    case 'names':
      return (
        <Names
          employees={k.snapshot.employees}
          statusOf={k.statusOf}
          onPick={(emp) => setView({ k: 'pin', emp })}
          onCancel={home}
        />
      );
    case 'choose':
      return (
        <Centered>
          <h1 className="mb-6 text-3xl font-bold">Which one are you?</h1>
          <div className="flex flex-wrap justify-center gap-4">
            {view.emps.map((e) => (
              <Button key={e.id} variant="primary" className="min-h-20 px-10 text-2xl" onClick={() => setView({ k: 'action', emp: e })}>
                {e.name}
              </Button>
            ))}
          </div>
          <Button variant="ghost" className="mt-8" onClick={home}>
            Cancel
          </Button>
        </Centered>
      );
    case 'pin':
      return <PinFor emp={view.emp} onCancel={home} onOk={() => setView({ k: 'action', emp: view.emp })} />;
    default:
      return (
        <Home
          onPin={async (pin) => {
            const hits = await findByPin(pin, k.snapshot!.employees);
            if (hits.length === 0) return false;
            setView(hits.length === 1 ? { k: 'action', emp: hits[0] } : { k: 'choose', emps: hits });
            return true;
          }}
          onNames={() => setView({ k: 'names' })}
          onAdmin={() => setView({ k: 'admin-pin' })}
        />
      );
  }
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-full flex-col items-center justify-center px-safe py-10 text-center">{children}</div>;
}

function useThrottledPin(check: (pin: string) => Promise<boolean>) {
  const [error, setError] = useState<string | null>(null);
  const [reset, setReset] = useState(0);
  const [, force] = useState(0);
  const errorTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(errorTimer.current), []);
  const blocked = throttle.blockedFor();
  useEffect(() => {
    if (!blocked) return;
    const t = setInterval(() => force((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [blocked]);
  const submit = async (pin: string) => {
    if (throttle.blockedFor()) return;
    if (await check(pin)) {
      throttle.ok();
      setError(null);
    } else {
      throttle.fail();
      setError('That PIN didn’t match. Try again.');
      setReset((r) => r + 1);
      clearTimeout(errorTimer.current);
      errorTimer.current = setTimeout(() => setError(null), 4000);
    }
  };
  const msg = blocked ? `Too many tries. Wait ${Math.ceil(blocked / 1000)} seconds.` : error;
  return { submit, error: msg, reset, blocked: blocked > 0 };
}

function TopBar({ onAdmin }: { onAdmin?: () => void }) {
  const k = useKiosk();
  const pending = k.queue.filter((q) => q.syncedAt === null && !q.rejected).length;
  const rejected = k.queue.filter((q) => q.rejected).length;
  const online = k.online && navigator.onLine;
  return (
    <header className="flex items-center justify-between gap-4 px-safe pt-safe">
      <p className="truncate pt-4 text-lg font-semibold text-white/70">{k.snapshot?.settings.company_name}</p>
      <div className="flex items-center gap-2 pt-4">
        <span className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-medium ${online ? 'bg-emerald-400/10 text-emerald-200' : 'bg-amber-400/15 text-amber-200'}`}>
          <span className={`h-2.5 w-2.5 rounded-full ${online ? 'bg-emerald-400' : 'bg-amber-400'}`} />
          {online ? (pending ? `Syncing ${pending}…` : 'Online') : pending ? `Offline · ${pending} saved on tablet` : 'Offline · punches are saved'}
        </span>
        {rejected > 0 && <span className="rounded-full bg-red-500/20 px-3 py-1.5 text-sm text-red-200">{rejected} need admin</span>}
        {onAdmin && (
          <button type="button" onClick={onAdmin} className="min-h-11 rounded-full px-4 text-sm font-semibold text-white/45 hover:bg-white/10 hover:text-white">
            Admin
          </button>
        )}
      </div>
    </header>
  );
}

function BigClock() {
  const k = useKiosk();
  useTick(1000);
  const tz = k.snapshot!.settings.time_zone;
  const now = k.now();
  const p = zonedParts(now, tz);
  const [hm, ampm] = formatTime(now, tz).split(' ');
  return (
    <div className="text-center short:text-left lg:text-left">
      <p className="num text-[min(22vw,11rem)] leading-none font-bold tracking-tight short:text-[6rem] lg:text-[10rem]">
        {hm}
        <span className="ml-3 text-[0.32em] font-semibold text-white/70">{ampm}</span>
      </p>
      <p className="mt-3 text-3xl font-medium text-white/80 short:mt-1 short:text-xl">
        {DAYS[p.weekday]}, {MONTHS[p.month - 1]} {p.day}
      </p>
    </div>
  );
}

function Home({ onPin, onNames, onAdmin }: { onPin: (pin: string) => Promise<boolean>; onNames: () => void; onAdmin: () => void }) {
  const pin = useThrottledPin(onPin);
  return (
    <div className="flex min-h-full flex-col pb-safe">
      <TopBar onAdmin={onAdmin} />
      <main className="flex flex-1 flex-col items-center justify-center gap-10 px-safe py-6 short:flex-row short:justify-around short:gap-4 short:py-2 lg:flex-row lg:justify-around">
        <div className="flex flex-col items-center gap-8 short:items-start short:gap-4 lg:items-start">
          <BigClock />
          <Button variant="plain" className="min-h-16 px-8 text-xl short:min-h-12 short:px-6 short:text-lg" onClick={onNames}>
            Tap your name instead
          </Button>
        </div>
        <PinPad length={4} label="Enter your 4-digit PIN" onSubmit={pin.submit} error={pin.error} resetKey={pin.reset} disabled={pin.blocked} />
      </main>
    </div>
  );
}

function Names({
  employees,
  statusOf,
  onPick,
  onCancel
}: {
  employees: KioskEmployee[];
  statusOf: (e: KioskEmployee) => Status;
  onPick: (e: KioskEmployee) => void;
  onCancel: () => void;
}) {
  return (
    <div className="flex min-h-full flex-col pb-safe">
      <TopBar />
      <div className="flex items-center justify-between px-safe py-6">
        <h1 className="text-3xl font-bold">Tap your name</h1>
        <Button variant="plain" onClick={onCancel}>
          Back
        </Button>
      </div>
      {employees.length === 0 ? (
        <p className="px-safe text-lg text-white/70">No employees yet. An admin can add them under Admin › Employees.</p>
      ) : (
        <div className="grid grid-cols-2 gap-4 px-safe pb-8 md:grid-cols-3 lg:grid-cols-4">
          {employees.map((e) => {
            const s = statusOf(e);
            return (
              <button
                key={e.id}
                type="button"
                onClick={() => onPick(e)}
                className="flex min-h-24 items-center gap-3 rounded-2xl bg-white/10 px-5 text-left text-xl font-semibold active:bg-white/20"
              >
                <span className={`h-3.5 w-3.5 shrink-0 rounded-full ${s.state === 'in' ? 'bg-emerald-400' : 'bg-white/25'}`} aria-label={s.state === 'in' ? 'clocked in' : 'clocked out'} />
                <span className="truncate">{e.name}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function PinFor({ emp, onOk, onCancel }: { emp: KioskEmployee; onOk: () => void; onCancel: () => void }) {
  const pin = useThrottledPin(async (p) => {
    const ok = await pinMatches(p, emp.pin_salt, emp.pin_hash);
    if (ok) onOk();
    return ok;
  });
  return (
    <div className="flex min-h-full flex-col pb-safe">
      <TopBar />
      <main className="flex flex-1 flex-col items-center justify-center gap-6 px-safe py-6">
        <h1 className="text-4xl font-bold">Hi, {emp.name}</h1>
        <PinPad length={4} label="Enter your PIN" onSubmit={pin.submit} error={pin.error} resetKey={pin.reset} disabled={pin.blocked} />
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </main>
    </div>
  );
}

function Action({
  emp,
  status,
  tz,
  now,
  note,
  canNote,
  noteLabel,
  onNote,
  onPunch,
  onCancel
}: {
  emp: KioskEmployee;
  status: Status;
  tz: string;
  now: () => number;
  note: string;
  canNote: boolean;
  noteLabel: string;
  onNote: () => void;
  onPunch: (kind: 'in' | 'out') => Promise<void>;
  onCancel: () => void;
}) {
  useTick(1000);
  const [busy, setBusy] = useState(false);
  const kind = status.state === 'in' ? 'out' : 'in';
  const go = async () => {
    if (busy) return;
    setBusy(true);
    await onPunch(kind);
  };
  return (
    <div className="flex min-h-full flex-col pb-safe">
      <TopBar />
      <main className="flex flex-1 flex-col items-center justify-center gap-8 px-safe py-6 text-center short:gap-4 short:py-3">
        <div>
          <h1 className="text-5xl font-bold short:text-4xl">{emp.name}</h1>
          <p className="mt-4 text-2xl text-white/75 short:mt-2 short:text-xl">
            {status.state === 'in'
              ? `Clocked in since ${formatTime(status.since, tz)} · ${formatDuration(now() - status.since)}`
              : status.last?.kind === 'out'
                ? `Clocked out at ${formatDayTime(status.last.at, tz)}`
                : 'You’re clocked out'}
          </p>
          {status.state === 'out' && status.missedOut && (
            <p className="mx-auto mt-4 max-w-xl rounded-xl bg-amber-400/15 px-4 py-3 text-lg text-amber-100 short:mt-2 short:py-2 short:text-base">
              Your clock-in from {formatDayTime(status.missedOut.at, tz)} has no clock-out. That’s OK: clock in now, and your manager will fix the missing one.
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={go}
          disabled={busy}
          autoFocus // so Enter on a USB number pad presses it
          className={`h-40 w-full outline-none max-w-xl rounded-3xl text-5xl font-extrabold shadow-xl transition-transform active:scale-[0.98] disabled:opacity-60 short:h-28 ${
            kind === 'in' ? 'bg-emerald-500 text-emerald-950' : 'bg-orange-400 text-orange-950'
          }`}
        >
          {kind === 'in' ? 'Clock In' : 'Clock Out'}
          {note && <span className="mt-1 block text-xl font-semibold opacity-80">with your note</span>}
        </button>
        <div className="flex w-full max-w-xl flex-wrap items-center justify-center gap-3">
          {canNote && (
            <Button variant="plain" className="min-h-16 max-w-full flex-1 px-6 text-xl short:min-h-12" onClick={onNote}>
              <span className="truncate">{note ? `Note: ${note}` : noteLabel}</span>
            </Button>
          )}
          <Button variant="ghost" className="min-h-16 px-6 text-lg short:min-h-12" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </main>
    </div>
  );
}

function NoteEntry({
  emp,
  kind,
  note,
  clients,
  onChange,
  onBack,
  onPunch
}: {
  emp: KioskEmployee;
  kind: 'in' | 'out';
  note: string;
  clients: boolean;
  onChange: (note: string) => void;
  onBack: () => void;
  onPunch: (kind: 'in' | 'out') => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const change = useCallback((v: string) => changeRef.current(v), []);
  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [note]);
  const go = async () => {
    if (busy) return;
    setBusy(true);
    await onPunch(kind);
  };
  return (
    <div className="flex min-h-full flex-col gap-3 px-safe pt-safe pb-safe short:gap-2">
      <div className="flex items-center justify-between gap-3 pt-3 short:pt-2">
        <h1 className="truncate text-2xl font-bold short:text-xl">
          {clients ? `${emp.name}: which clients, and how long?` : `${emp.name}: what did you work on${kind === 'in' ? ' or plan to' : ''}?`}
        </h1>
        <Button variant="plain" className="shrink-0 px-6 text-lg short:min-h-10" onClick={onBack}>
          Back
        </Button>
      </div>
      <div className="flex gap-3 short:gap-2">
        <div className="relative min-w-0 flex-1">
          <div
            ref={box}
            role="textbox"
            aria-label="Your note"
            aria-multiline="true"
            className="h-28 overflow-y-auto rounded-2xl bg-white px-4 py-3 text-xl break-words whitespace-pre-wrap text-slate-900 short:h-20 short:py-2 short:text-lg"
          >
            {note || <span className="text-slate-400">{clients ? 'Like: Smith 3 hrs, Jones 7-11' : 'Type with the keys below'}</span>}
            <span className="ml-0.5 inline-block h-6 w-0.5 animate-pulse bg-slate-900 align-middle" aria-hidden />
          </div>
          <span className="absolute right-3 bottom-1 text-xs text-slate-400">
            {note.length}/{NOTE_MAX}
          </span>
        </div>
        <button
          type="button"
          onClick={go}
          disabled={busy}
          className={`w-48 shrink-0 rounded-2xl text-2xl leading-tight font-extrabold shadow-xl active:scale-[0.98] disabled:opacity-60 short:w-40 short:text-xl ${
            kind === 'in' ? 'bg-emerald-500 text-emerald-950' : 'bg-orange-400 text-orange-950'
          }`}
        >
          {kind === 'in' ? 'Clock In' : 'Clock Out'}
          {note.trim() && <span className="block text-base font-semibold opacity-80">with note</span>}
        </button>
      </div>
      <TouchKeyboard value={note} onChange={change} max={NOTE_MAX} />
    </div>
  );
}

function Done({ view, tz, onClose }: { view: Extract<View, { k: 'done' }>; tz: string; onClose: () => void }) {
  useEffect(() => {
    const t = setTimeout(onClose, 3000);
    return () => clearTimeout(t);
  }, [onClose]);
  const isIn = view.kind === 'in';
  return (
    <button type="button" onClick={onClose} className={`flex min-h-full w-full flex-col items-center justify-center gap-4 px-safe text-center ${isIn ? 'bg-emerald-700' : 'bg-orange-700'}`}>
      <span className="text-8xl" aria-hidden>
        ✓
      </span>
      <span className="text-5xl font-extrabold">{isIn ? 'Clocked In' : 'Clocked Out'}</span>
      <span className="text-4xl font-semibold">{view.name}</span>
      <span className="num text-6xl font-bold">{formatTime(view.at, tz)}</span>
      {view.shiftMs !== null && <span className="text-2xl">Shift: {formatDuration(view.shiftMs)}</span>}
      {view.noted && <span className="text-2xl">Note saved</span>}
      {view.missed && <span className="max-w-xl text-xl">Your manager has been told about the missing clock-out.</span>}
      {view.queued && <span className="mt-2 rounded-full bg-black/20 px-4 py-2 text-lg">Saved on this tablet. It will sync when the Wi-Fi is back.</span>}
    </button>
  );
}

function AdminGate({ onCancel, onUnlock }: { onCancel: () => void; onUnlock: (s: AdminSession) => void }) {
  const k = useKiosk();
  const [error, setError] = useState<string | null>(null);
  const [reset, setReset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [pin1, setPin1] = useState('');
  const [pin2, setPin2] = useState('');

  if (!k.snapshot!.hasAdmin) {
    const create = async () => {
      setError(null);
      if (!name.trim()) return setError('Enter your name.');
      if (!/^\d{4,8}$/.test(pin1)) return setError('The admin PIN must be 4 to 8 digits. 6 or more is safer.');
      if (pin1 !== pin2) return setError('The two PINs don’t match.');
      setBusy(true);
      try {
        const s = await adminApi.bootstrap(name.trim(), pin1);
        await k.refresh();
        onUnlock(s);
      } catch (e) {
        setError(friendly(e));
        setBusy(false);
      }
    };
    return (
      <Centered>
        <div className="w-full max-w-md text-left">
          <h1 className="text-3xl font-bold">Create the admin PIN</h1>
          <p className="mt-2 mb-6 text-white/70">This is the first time admin is opened on this system. The admin PIN unlocks employees, timesheets, punches and settings.</p>
          <div className="space-y-4">
            <Field label="Your name">
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
            </Field>
            <Field label="Admin PIN (4–8 digits)" hint="Use 6 or more digits, and not the same as an employee PIN.">
              <input className="input" type="password" inputMode="numeric" value={pin1} onChange={(e) => setPin1(e.target.value.replace(/\D/g, ''))} maxLength={8} autoComplete="new-password" />
            </Field>
            <Field label="Admin PIN again">
              <input className="input" type="password" inputMode="numeric" value={pin2} onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))} maxLength={8} autoComplete="new-password" />
            </Field>
            <ErrorText>{error}</ErrorText>
            <div className="flex gap-3 pt-2">
              <Button variant="primary" onClick={create} disabled={busy}>
                Create admin
              </Button>
              <Button variant="ghost" onClick={onCancel}>
                Cancel
              </Button>
            </div>
          </div>
        </div>
      </Centered>
    );
  }

  const submit = async (pin: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await adminApi.login(pin);
      if (r.ok) return onUnlock(r);
      setReset((n) => n + 1);
      if (r.error === 'locked') {
        setError(`Too many wrong PINs. Admin is locked until ${r.retry_at ? formatTime(Date.parse(r.retry_at), k.snapshot!.settings.time_zone) : 'later'}.`);
      } else {
        setError(r.tries_left ? `Wrong admin PIN. ${r.tries_left} ${r.tries_left === 1 ? 'try' : 'tries'} left.` : 'Wrong admin PIN.');
      }
    } catch (e) {
      setReset((n) => n + 1);
      setError(friendly(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-full flex-col pb-safe">
      <TopBar />
      <main className="flex flex-1 flex-col items-center justify-center gap-6 px-safe py-6 short:flex-row short:justify-around short:py-2">
        {/* Stacked: title, PIN pad, Cancel. Short screens: title and Cancel on the left, PIN pad on the right. */}
        <div className="contents short:flex short:flex-col short:items-start short:gap-4">
          <h1 className="text-3xl font-bold">Admin</h1>
          {!navigator.onLine && <p className="text-amber-200">Admin needs an internet connection.</p>}
          <Button variant="ghost" className="order-last short:order-none" onClick={onCancel}>
            Cancel
          </Button>
        </div>
        <PinPad length={{ min: 4, max: 8 }} label="Enter the admin PIN" onSubmit={submit} error={error} resetKey={reset} disabled={busy} size="md" />
      </main>
    </div>
  );
}
