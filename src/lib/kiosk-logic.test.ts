import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { LocalDB, purgeSynced, type QueuedPunch } from './local.ts';
import { findByPin, pinMatches, sha256Hex, Throttle } from './pin.ts';
import { currentStatus, latestPunch } from './status.ts';
import { SendError, syncQueue, type PunchSender } from './sync.ts';

const H = 3_600_000;

describe('PINs', () => {
  it('hashes exactly like the database: sha256(salt + ":" + pin) in hex', async () => {
    const expected = createHash('sha256').update('a1b2c3:1234').digest('hex');
    expect(await sha256Hex('a1b2c3:1234')).toBe(expected);
    expect(await pinMatches('1234', 'a1b2c3', expected)).toBe(true);
    expect(await pinMatches('1235', 'a1b2c3', expected)).toBe(false);
  });

  it('finds who a PIN belongs to', async () => {
    const people = await Promise.all(
      [
        ['sam', 's1', '1111'],
        ['ana', 's2', '2222']
      ].map(async ([name, salt, pin]) => ({ name, pin_salt: salt, pin_hash: await sha256Hex(`${salt}:${pin}`) }))
    );
    expect((await findByPin('2222', people)).map((p) => p.name)).toEqual(['ana']);
    expect(await findByPin('3333', people)).toEqual([]);
  });

  it('pauses after 5 wrong tries in a row', () => {
    const t = new Throttle(5, 30_000);
    for (let i = 0; i < 4; i++) t.fail(0);
    expect(t.blockedFor(0)).toBe(0);
    t.fail(0);
    expect(t.blockedFor(1000)).toBe(29_000);
    expect(t.blockedFor(30_000)).toBe(0);
  });
});

const q = (over: Partial<QueuedPunch>): QueuedPunch => ({
  id: crypto.randomUUID(),
  employeeId: 'e1',
  employeeName: 'Sam',
  kind: 'in',
  at: 0,
  photo: null,
  createdAt: 0,
  attempts: 0,
  syncedAt: null,
  error: null,
  rejected: false,
  ...over
});

describe('clock-in status', () => {
  it('uses whichever is newer: the server’s last punch or one on the tablet', () => {
    const server = { id: 's', kind: 'out' as const, at: 10 * H };
    expect(latestPunch(server, [q({ kind: 'in', at: 11 * H })])?.kind).toBe('in');
    expect(latestPunch(server, [q({ kind: 'in', at: 9 * H })])?.kind).toBe('out');
    expect(latestPunch(server, [q({ kind: 'in', at: 11 * H, rejected: true })])?.kind).toBe('out');
    expect(latestPunch(null, [])).toBeNull();
  });

  it('shows Clock Out while clocked in, Clock In otherwise', () => {
    expect(currentStatus(null, 0, 16).state).toBe('out');
    expect(currentStatus({ id: 'a', kind: 'in', at: 0 }, 8 * H, 16)).toEqual({ state: 'in', since: 0, last: { id: 'a', kind: 'in', at: 0 } });
    expect(currentStatus({ id: 'a', kind: 'out', at: 0 }, 1 * H, 16).state).toBe('out');
  });

  it('treats a clock-in older than the max shift as a forgotten clock-out', () => {
    const s = currentStatus({ id: 'a', kind: 'in', at: 0 }, 17 * H, 16);
    expect(s.state).toBe('out');
    expect(s.state === 'out' && s.missedOut?.id).toBe('a');
  });
});

describe('offline punch queue', () => {
  let db: LocalDB;
  let n = 0;
  beforeEach(async () => {
    db = new LocalDB(`test-${++n}`);
    await db.open();
  });

  function fakeServer() {
    const state = { online: true, received: [] as { id: string; photoPath: string | null }[], photos: [] as string[], reject: new Set<string>(), photoBroken: false };
    const sender: PunchSender = {
      async uploadPhoto(path) {
        if (!state.online) throw new SendError('Failed to fetch', false);
        if (state.photoBroken) throw new SendError('Bucket not found', true);
        state.photos.push(path);
      },
      async sendPunch(p) {
        if (!state.online) throw new SendError('Failed to fetch', false);
        if (state.reject.has(p.id)) throw new SendError('unknown_employee', true);
        if (!state.received.some((r) => r.id === p.id)) state.received.push({ id: p.id, photoPath: p.photoPath }); // the server ignores repeats
      }
    };
    return { state, sender };
  }

  it('keeps punches while offline and sends them in order when back', async () => {
    const { state, sender } = fakeServer();
    state.online = false;
    const a = q({ at: 1 });
    const b = q({ at: 2, kind: 'out' });
    await db.queue.bulkAdd([b, a]);
    const off = await syncQueue(db, sender, 'tab');
    expect(off).toMatchObject({ sent: 0, offline: true });
    expect((await db.queue.get(a.id))?.attempts).toBe(1);

    state.online = true;
    const on = await syncQueue(db, sender, 'tab');
    expect(on).toMatchObject({ sent: 2, offline: false });
    expect(state.received.map((r) => r.id)).toEqual([a.id, b.id]);
    expect((await db.queue.toArray()).every((x) => x.syncedAt !== null)).toBe(true);
  });

  it('stops at the first network failure and resumes without duplicates', async () => {
    const { state, sender } = fakeServer();
    const items = [q({ at: 1 }), q({ at: 2 }), q({ at: 3 })];
    await db.queue.bulkAdd(items);
    let calls = 0;
    const flaky: PunchSender = {
      ...sender,
      async sendPunch(p) {
        if (++calls === 2) throw new SendError('Load failed', false);
        return sender.sendPunch(p);
      }
    };
    expect(await syncQueue(db, flaky, 'tab')).toMatchObject({ sent: 1, offline: true });
    expect(await syncQueue(db, flaky, 'tab')).toMatchObject({ sent: 2, offline: false });
    expect(state.received).toHaveLength(3);
  });

  it('sets aside a punch the server refuses, so it can’t block the rest', async () => {
    const { state, sender } = fakeServer();
    const bad = q({ at: 1 });
    const good = q({ at: 2 });
    await db.queue.bulkAdd([bad, good]);
    state.reject.add(bad.id);
    expect(await syncQueue(db, sender, 'tab')).toMatchObject({ sent: 1, rejected: 1 });
    expect(await db.queue.get(bad.id)).toMatchObject({ rejected: true, error: 'unknown_employee' });
    expect(await syncQueue(db, sender, 'tab')).toMatchObject({ sent: 0, rejected: 0 }); // not retried
  });

  it('uploads the photo first, and still records the punch if photos can’t be stored', async () => {
    const { state, sender } = fakeServer();
    const withPhoto = q({ at: 1, photo: new Blob(['jpg']) });
    await db.queue.add(withPhoto);
    await syncQueue(db, sender, 'tab');
    expect(state.received[0]).toEqual({ id: withPhoto.id, photoPath: `e1/${withPhoto.id}.jpg` });
    expect((await db.queue.get(withPhoto.id))?.photo).toBeNull(); // freed after sync

    state.photoBroken = true;
    const second = q({ at: 2, photo: new Blob(['jpg']) });
    await db.queue.add(second);
    await syncQueue(db, sender, 'tab');
    expect(state.received[1]).toEqual({ id: second.id, photoPath: null });
  });

  it('drops synced punches once a newer snapshot includes them', async () => {
    await db.queue.bulkAdd([q({ syncedAt: 100 }), q({ syncedAt: 300 }), q({ syncedAt: null })]);
    await purgeSynced(db, 200);
    expect((await db.queue.toArray()).map((x) => x.syncedAt).sort()).toEqual([300, null]);
  });
});
