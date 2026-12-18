// Is this person clocked in? Works from the server's last known punch plus
// any punches on this tablet that haven't synced (or synced since the last
// snapshot), so it's right even with no Wi-Fi.

import { MS_HOUR } from '../../supabase/functions/_shared/time.ts';
import type { LastPunch, QueuedPunch } from './local.ts';

export type Status =
  | { state: 'in'; since: number; last: LastPunch }
  | { state: 'out'; last: LastPunch | null; missedOut: LastPunch | null };

export function latestPunch(server: LastPunch | null, local: QueuedPunch[]): LastPunch | null {
  let best = server;
  for (const q of local) {
    if (q.rejected) continue;
    if (!best || q.at >= best.at) best = { id: q.id, kind: q.kind, at: q.at };
  }
  return best;
}

/**
 * A clock-in older than the max shift length is treated as a forgotten
 * clock-out: the person is shown as clocked out (so the button says Clock In)
 * and told a manager will fix it. The report flags that shift; nothing is
 * guessed.
 */
export function currentStatus(last: LastPunch | null, nowMs: number, maxShiftHours: number): Status {
  if (!last || last.kind === 'out') return { state: 'out', last, missedOut: null };
  if (nowMs - last.at > maxShiftHours * MS_HOUR) return { state: 'out', last, missedOut: last };
  return { state: 'in', since: last.at, last };
}
