import { describe, expect, it } from 'vitest';
import { BACKWARD_TOLERANCE_MS, clockWentBack, noteLastSeen, readLastSeen, resetLastSeen, wallClockJumped } from './clock.ts';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

const H = 3_600_000;

describe('clock guard', () => {
  it('trusts a fresh device and a clock that moved forward', () => {
    expect(clockWentBack(1_000 * H, null)).toBe(false);
    expect(clockWentBack(1_000 * H, 999 * H)).toBe(false);
  });

  it('allows small corrections but catches a clock reset to an earlier time', () => {
    expect(clockWentBack(1_000 * H - BACKWARD_TOLERANCE_MS + 1, 1_000 * H)).toBe(false);
    // A Pi restarted after a power cut, back at the time it last saved, 3 hours ago
    expect(clockWentBack(997 * H, 1_000 * H)).toBe(true);
  });

  it('remembers only the furthest time reached, until the server resets it', () => {
    const s = memory();
    expect(readLastSeen(s)).toBeNull();
    noteLastSeen(10 * H, s);
    noteLastSeen(9 * H, s); // ignored: never moves back
    expect(readLastSeen(s)).toBe(10 * H);
    resetLastSeen(8 * H, s); // the server says it's earlier: believe the server
    expect(readLastSeen(s)).toBe(8 * H);
  });

  it('notices when the system time jumps relative to the steady clock', () => {
    expect(wallClockJumped(0, 0, 5_000, 5_000)).toBe(false);
    expect(wallClockJumped(0, 0, 5_000 + 3 * H, 5_000)).toBe(true); // NTP set the time forward
    expect(wallClockJumped(0, 0, 5_000 - 3 * H, 5_000)).toBe(true); // set back
  });
});
