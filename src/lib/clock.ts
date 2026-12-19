// Guards against a device clock that is wrong after a restart. A Raspberry
// Pi has no battery-backed clock: after a power cut it starts from the last
// time it saved, which can be hours behind, until it reaches the internet.
// Offline punches stamped with that time would be wrong, so the kiosk stops
// taking punches until the server confirms the time.

/** Where the latest trusted time this device reached is kept. */
export const LAST_SEEN_KEY = 'timeclock-last-seen';

/** Small backward steps (clock corrections, rounding) are fine. */
export const BACKWARD_TOLERANCE_MS = 2 * 60_000;

/** True when the clock reads earlier than a time this device already reached. */
export function clockWentBack(nowMs: number, lastSeenMs: number | null): boolean {
  return lastSeenMs !== null && Number.isFinite(lastSeenMs) && nowMs < lastSeenMs - BACKWARD_TOLERANCE_MS;
}

/**
 * True when the wall clock moved differently from the monotonic clock
 * (performance.now) since the last check: the system time was changed, or
 * the device slept. Either way, re-check against the server.
 */
export function wallClockJumped(prevWall: number, prevMono: number, wall: number, mono: number, toleranceMs = 5_000): boolean {
  return Math.abs(wall - prevWall - (mono - prevMono)) > toleranceMs;
}

export function readLastSeen(storage: Pick<Storage, 'getItem'> = localStorage): number | null {
  const v = Number(storage.getItem(LAST_SEEN_KEY));
  return v > 0 ? v : null;
}

/** Remember the furthest trusted time reached; never moves backwards. */
export function noteLastSeen(nowMs: number, storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage): void {
  const prev = readLastSeen(storage);
  if (prev === null || nowMs > prev) storage.setItem(LAST_SEEN_KEY, String(Math.round(nowMs)));
}

/** After the server confirms the time, start counting from there. */
export function resetLastSeen(nowMs: number, storage: Pick<Storage, 'setItem'> = localStorage): void {
  storage.setItem(LAST_SEEN_KEY, String(Math.round(nowMs)));
}
