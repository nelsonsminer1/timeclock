import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, ErrorText } from '../components/ui.tsx';
import { adminApi, ApiError, friendly, type AdminSession, type Overview } from '../lib/api.ts';
import { useKiosk } from '../lib/kiosk.tsx';
import { Employees } from './Employees.tsx';
import { Log } from './Log.tsx';
import { Now } from './Now.tsx';
import { Punches } from './Punches.tsx';
import { SettingsTab } from './SettingsTab.tsx';
import { Timesheets } from './Timesheets.tsx';

interface AdminState {
  token: string;
  admin: AdminSession['admin'];
  overview: Overview;
  tz: string;
  reload(): Promise<void>;
  /** Runs an admin call; if the session ended, locks admin. */
  run<T>(p: Promise<T>): Promise<T>;
  openPunches(employeeId: string): void;
  /** A day in the pay period picked in Timesheets/Punches; null = current period. */
  periodDate: string | null;
  setPeriodDate(date: string): void;
  lock(): void;
}

const Ctx = createContext<AdminState | null>(null);
export function useAdmin(): AdminState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAdmin outside Admin');
  return v;
}

const TABS = [
  ['now', 'Now'],
  ['timesheets', 'Timesheets'],
  ['punches', 'Punches'],
  ['employees', 'Employees'],
  ['log', 'Edit log'],
  ['settings', 'Settings']
] as const;
type Tab = (typeof TABS)[number][0];

const IDLE_MS = 3 * 60_000;

export function Admin({ session, onLock }: { session: AdminSession; onLock: () => void }) {
  const kiosk = useKiosk();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('now');
  const [punchesFor, setPunchesFor] = useState<string | null>(null);
  const [periodDate, setPeriodDate] = useState<string | null>(null);
  const locked = useRef(false);

  // Keep `lock` stable: the kiosk state changes every sync, and admin screens
  // would otherwise refetch each time.
  const kioskRef = useRef(kiosk);
  kioskRef.current = kiosk;
  const onLockRef = useRef(onLock);
  onLockRef.current = onLock;
  const lock = useCallback(() => {
    if (locked.current) return;
    locked.current = true;
    void adminApi.logout(session.token).catch(() => {});
    void kioskRef.current.refresh();
    onLockRef.current();
  }, [session.token]);

  const run = useCallback(
    async <T,>(p: Promise<T>): Promise<T> => {
      try {
        return await p;
      } catch (e) {
        if (e instanceof ApiError && e.message === 'admin_session_expired') lock();
        throw e;
      }
    },
    [lock]
  );

  const reload = useCallback(async () => {
    try {
      setOverview(await run(adminApi.overview(session.token)));
      setError(null);
    } catch (e) {
      setError(friendly(e));
    }
  }, [run, session.token]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Lock after 3 idle minutes, or as soon as the app is hidden.
  useEffect(() => {
    let t = setTimeout(lock, IDLE_MS);
    const reset = () => {
      clearTimeout(t);
      t = setTimeout(lock, IDLE_MS);
    };
    const hidden = () => document.visibilityState === 'hidden' && lock();
    window.addEventListener('pointerdown', reset);
    window.addEventListener('keydown', reset);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      clearTimeout(t);
      window.removeEventListener('pointerdown', reset);
      window.removeEventListener('keydown', reset);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [lock]);

  if (!overview) {
    return (
      <div className="flex min-h-full flex-col items-center justify-center gap-4 p-8 text-center">
        {error ? <ErrorText>{error}</ErrorText> : <p className="text-lg text-white/70">Loading…</p>}
        <Button onClick={lock}>Back to the clock</Button>
      </div>
    );
  }

  const value: AdminState = {
    token: session.token,
    admin: session.admin,
    overview,
    tz: overview.settings.time_zone,
    reload,
    run,
    lock,
    periodDate,
    setPeriodDate,
    openPunches: (id) => {
      setPunchesFor(id);
      setTab('punches');
    }
  };

  return (
    <Ctx.Provider value={value}>
      <div className="flex min-h-full flex-col bg-ink pb-safe">
        <header className="sticky top-0 z-30 border-b border-white/10 bg-ink/95 pt-safe backdrop-blur">
          <div className="flex items-center justify-between gap-3 px-safe pt-3">
            <p className="font-semibold text-white/70">
              Admin · <span className="text-white">{session.admin.name}</span>
            </p>
            <Button variant="primary" onClick={lock}>
              Lock
            </Button>
          </div>
          <nav className="flex gap-1 overflow-x-auto px-safe pt-2" aria-label="Admin sections">
            {TABS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                aria-current={tab === id ? 'page' : undefined}
                className={`min-h-12 shrink-0 border-b-[3px] px-4 font-semibold ${tab === id ? 'border-brand text-white' : 'border-transparent text-white/55 hover:text-white'}`}
              >
                {label}
              </button>
            ))}
          </nav>
        </header>
        <main className="mx-auto w-full max-w-5xl flex-1 px-safe py-6">
          {error && <ErrorText>{error}</ErrorText>}
          {tab === 'now' && <Now onGo={setTab} />}
          {tab === 'employees' && <Employees />}
          {tab === 'timesheets' && <Timesheets />}
          {tab === 'punches' && <Punches key={punchesFor ?? ''} initialEmployee={punchesFor} />}
          {tab === 'log' && <Log />}
          {tab === 'settings' && <SettingsTab />}
        </main>
      </div>
    </Ctx.Provider>
  );
}

export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-8">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-xl font-bold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export type AdminTab = Tab;
