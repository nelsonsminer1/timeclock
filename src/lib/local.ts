// What the tablet keeps on its own (IndexedDB), so it works with no Wi-Fi:
// the last downloaded snapshot (employees, PIN hashes, latest punches) and
// the queue of punches not yet sent to Supabase.

import Dexie, { type Table } from 'dexie';
import { ACTIVE } from './project.ts';

export interface LastPunch {
  id: string;
  kind: 'in' | 'out';
  at: number; // UTC ms
}

export interface KioskEmployee {
  id: string;
  name: string;
  pin_hash: string;
  pin_salt: string;
  last: LastPunch | null;
}

export interface KioskSettings {
  company_name: string;
  time_zone: string;
  max_shift_hours: number;
  /** True once the database has the work-notes update. */
  notes?: boolean;
  /** Ask for the client and hours in the note. */
  client_hours?: boolean;
}

export interface Snapshot {
  fetchedAt: number; // device clock when it arrived
  serverTime: number;
  hasAdmin: boolean;
  settings: KioskSettings;
  employees: KioskEmployee[];
}

export interface QueuedPunch {
  id: string; // uuid, also the server's primary key, so retries never duplicate
  employeeId: string;
  employeeName: string;
  kind: 'in' | 'out';
  at: number; // UTC ms (device clock corrected by the measured skew)
  note?: string | null; // what they worked on (missing on punches queued before notes existed)
  createdAt: number;
  attempts: number;
  syncedAt: number | null;
  error: string | null;
  rejected: boolean; // the server refused it for good; shown to the admin
}

export class LocalDB extends Dexie {
  kv!: Table<{ key: string; value: unknown }, string>;
  queue!: Table<QueuedPunch, string>;

  constructor(name = 'timeclock') {
    super(name);
    this.version(1).stores({ kv: 'key', queue: 'id, employeeId, at' });
  }

  async get<T>(key: string): Promise<T | undefined> {
    return (await this.kv.get(key))?.value as T | undefined;
  }

  async set(key: string, value: unknown) {
    await this.kv.put({ key, value });
  }
}

export const localDb = new LocalDB(ACTIVE.dbName); // one per company project

/** Synced punches can go once a snapshot fetched after they synced has them. */
export async function purgeSynced(db: LocalDB, snapshotFetchedAt: number) {
  await db.queue.filter((q) => q.syncedAt !== null && q.syncedAt < snapshotFetchedAt).delete();
}

export function deviceIdOf(storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage): string {
  let id = storage.getItem('timeclock-device');
  if (!id) {
    id = 'tablet-' + crypto.randomUUID().slice(0, 8);
    storage.setItem('timeclock-device', id);
  }
  return id;
}
