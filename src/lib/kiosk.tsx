// The kiosk's live state: the cached snapshot, the punch queue, and the
// background loop that syncs punches and refreshes the snapshot.

import { useLiveQuery } from 'dexie-react-hooks';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError, fetchSnapshot, punchSender } from './api.ts';
import { deviceIdOf, localDb, purgeSynced, type KioskEmployee, type QueuedPunch, type Snapshot } from './local.ts';
import { currentStatus, latestPunch, type Status } from './status.ts';
import { syncQueue } from './sync.ts';

interface KioskState {
  loaded: boolean;
  snapshot: Snapshot | null;
  queue: QueuedPunch[];
  online: boolean;
  notKiosk: boolean;
  deviceId: string;
  /** Device time corrected by the server clock, in UTC ms. */
  now(): number;
  refresh(): Promise<void>;
  sync(): Promise<void>;
  punch(emp: KioskEmployee, kind: 'in' | 'out', photo: Blob | null): Promise<QueuedPunch>;
  statusOf(emp: KioskEmployee): Status;
}

const Ctx = createContext<KioskState | null>(null);

export function useKiosk(): KioskState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useKiosk outside KioskProvider');
  return v;
}

const SNAPSHOT = 'snapshot';
const SKEW = 'skewMs';
const LOOP_MS = 30_000;

export function KioskProvider({ children }: { children: ReactNode }) {
  const [loaded, setLoaded] = useState(false);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [notKiosk, setNotKiosk] = useState(false);
  const skew = useRef(0);
  const deviceId = useMemo(() => deviceIdOf(), []);
  const queue = useLiveQuery(() => localDb.queue.toArray(), [], [] as QueuedPunch[]);

  useEffect(() => {
    (async () => {
      setSnapshot((await localDb.get<Snapshot>(SNAPSHOT)) ?? null);
      skew.current = (await localDb.get<number>(SKEW)) ?? 0;
      setLoaded(true);
    })();
  }, []);

  const refresh = useCallback(async () => {
    const t0 = Date.now();
    try {
      const snap = await fetchSnapshot();
      const t1 = Date.now();
      skew.current = Math.round(snap.serverTime - (t0 + t1) / 2);
      snap.fetchedAt = t0; // anything synced before the request started is in it
      await localDb.set(SNAPSHOT, snap);
      await localDb.set(SKEW, skew.current);
      await purgeSynced(localDb, t0);
      setSnapshot(snap);
      setOnline(true);
      setNotKiosk(false);
    } catch (e) {
      if (e instanceof ApiError && e.message === 'not_kiosk') setNotKiosk(true);
      else if (!(e instanceof ApiError) || e.network) setOnline(false);
      else console.error(e);
    }
  }, []);

  const sync = useCallback(async () => {
    const r = await syncQueue(localDb, punchSender, deviceId);
    if (r.offline) setOnline(false);
    if (r.sent > 0 || !r.offline) await refresh();
  }, [deviceId, refresh]);

  useEffect(() => {
    if (!loaded) return;
    void sync();
    const tick = () => {
      if (navigator.onLine) void sync();
      else setOnline(false);
    };
    const id = setInterval(tick, LOOP_MS);
    const onVisible = () => document.visibilityState === 'visible' && tick();
    window.addEventListener('online', tick);
    window.addEventListener('offline', tick);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      window.removeEventListener('online', tick);
      window.removeEventListener('offline', tick);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loaded, sync]);

  const now = useCallback(() => Date.now() + skew.current, []);

  const punch = useCallback(
    async (emp: KioskEmployee, kind: 'in' | 'out', photo: Blob | null) => {
      const q: QueuedPunch = {
        id: crypto.randomUUID(),
        employeeId: emp.id,
        employeeName: emp.name,
        kind,
        at: now(),
        photo,
        createdAt: Date.now(),
        attempts: 0,
        syncedAt: null,
        error: null,
        rejected: false
      };
      await localDb.queue.add(q);
      void sync();
      return q;
    },
    [now, sync]
  );

  const statusOf = useCallback(
    (emp: KioskEmployee) => {
      const local = queue.filter((q) => q.employeeId === emp.id);
      return currentStatus(latestPunch(emp.last, local), now(), snapshot?.settings.max_shift_hours ?? 16);
    },
    [queue, now, snapshot]
  );

  const value: KioskState = { loaded, snapshot, queue, online, notKiosk, deviceId, now, refresh, sync, punch, statusOf };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
