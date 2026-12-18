// Employee PINs are checked on the tablet (so clocking in works offline)
// against hex sha256(salt + ':' + pin), the same formula the database uses.
// A 4-digit PIN only keeps honest people honest; that's its job here.

export async function sha256Hex(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function pinMatches(pin: string, salt: string, hash: string): Promise<boolean> {
  return (await sha256Hex(`${salt}:${pin}`)) === hash;
}

/** Everyone whose PIN this is (normally one; two only if PINs were reused). */
export async function findByPin<T extends { pin_salt: string; pin_hash: string }>(pin: string, people: T[]): Promise<T[]> {
  const hits = await Promise.all(people.map((p) => pinMatches(pin, p.pin_salt, p.pin_hash)));
  return people.filter((_, i) => hits[i]);
}

/** Slows down guessing: after 5 wrong PINs in a row, wait 30 seconds. */
export class Throttle {
  private fails = 0;
  private until = 0;
  constructor(
    private max = 5,
    private pauseMs = 30_000
  ) {}
  blockedFor(now = Date.now()): number {
    return Math.max(0, this.until - now);
  }
  fail(now = Date.now()) {
    if (++this.fails >= this.max) {
      this.fails = 0;
      this.until = now + this.pauseMs;
    }
  }
  ok() {
    this.fails = 0;
  }
}
