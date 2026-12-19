// Sends queued punches to the server, oldest first. A network failure stops
// the run and leaves the rest queued for next time; a punch the server
// refuses for good is set aside (rejected) so it can't block the others.

import type { LocalDB } from './local.ts';

export class SendError extends Error {
  constructor(
    message: string,
    readonly permanent: boolean
  ) {
    super(message);
  }
}

export interface PunchSender {
  sendPunch(p: { id: string; employeeId: string; kind: 'in' | 'out'; at: number; deviceId: string; note: string | null }): Promise<void>;
}

export interface SyncResult {
  sent: number;
  rejected: number;
  offline: boolean;
  error: string | null;
}

let running: Promise<SyncResult> | null = null;

/** One sync at a time; a second call while one runs gets the same result. */
export function syncQueue(db: LocalDB, sender: PunchSender, deviceId: string, now = () => Date.now()): Promise<SyncResult> {
  running ??= runSync(db, sender, deviceId, now).finally(() => {
    running = null;
  });
  return running;
}

async function runSync(db: LocalDB, sender: PunchSender, deviceId: string, now: () => number): Promise<SyncResult> {
  const result: SyncResult = { sent: 0, rejected: 0, offline: false, error: null };
  const pending = (await db.queue.orderBy('at').toArray()).filter((q) => q.syncedAt === null && !q.rejected);

  for (const q of pending) {
    try {
      await sender.sendPunch({ id: q.id, employeeId: q.employeeId, kind: q.kind, at: q.at, deviceId, note: q.note ?? null });
      await db.queue.update(q.id, { syncedAt: now(), error: null, attempts: q.attempts + 1 });
      result.sent++;
    } catch (e) {
      if (e instanceof SendError && e.permanent) {
        await db.queue.update(q.id, { rejected: true, error: errText(e), attempts: q.attempts + 1 });
        result.rejected++;
        result.error = errText(e);
      } else {
        await db.queue.update(q.id, { attempts: q.attempts + 1, error: errText(e) });
        return { ...result, offline: true, error: errText(e) };
      }
    }
  }
  return result;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
