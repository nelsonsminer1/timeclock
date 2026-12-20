// Moving this device to another company's project.

import { supabase } from './api.ts';
import { localDb, type Snapshot } from './local.ts';
import { ACTIVE, BUILT_IN, hasSession, saveProject, type Project } from './project.ts';

/** Punches on this device not yet sent to the current company's database. */
export const unsentCount = () => localDb.queue.filter((q) => q.syncedAt === null && !q.rejected).count();

/** The current company's last downloaded details (name, whether it has an admin). */
export const currentSnapshot = () => localDb.get<Snapshot>('snapshot');

/** True when this device is signed in to the company it uses now. */
export const signedInHere = () => !!ACTIVE.project && hasSession(ACTIVE, localStorage);

/**
 * Sign out of the current company, forget what it stored here, and reload
 * using the new one. Callers check unsentCount() first.
 */
export async function switchProject(p: Project): Promise<never> {
  if (supabase) await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
  localDb.close();
  await localDb.delete().catch(() => {});
  saveProject(p, BUILT_IN, localStorage);
  history.replaceState(null, '', location.pathname + location.search);
  location.reload();
  return new Promise<never>(() => {});
}

/** Drop a #setup=… hash from the address bar without reloading. */
export function clearSetupHash() {
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
}

export type ProjectCheck = { ok: true; databaseReady: boolean } | { ok: false; error: string };

/** Is this a working Supabase project and key? Has the database script been run? */
export async function checkProject(p: Project, fetcher: typeof fetch = fetch): Promise<ProjectCheck> {
  const headers = { apikey: p.key, Authorization: `Bearer ${p.key}`, 'Content-Type': 'application/json' };
  let res: Response;
  try {
    res = await fetcher(`${p.url}/auth/v1/settings`, { headers });
  } catch {
    return { ok: false, error: 'Couldn’t reach that project. Check the Project URL and the internet connection.' };
  }
  if (res.status === 401 || res.status === 403) return { ok: false, error: 'Supabase didn’t accept that key. Copy the publishable key again.' };
  if (!res.ok) return { ok: false, error: `That doesn’t look like a Supabase project (error ${res.status}). Check the Project URL.` };
  // Calling a kiosk function without signing in is always refused. "Not found"
  // means the database script hasn't been run in this project yet.
  try {
    const r = await fetcher(`${p.url}/rest/v1/rpc/is_kiosk`, { method: 'POST', headers, body: '{}' });
    const body = (await r.json().catch(() => ({}))) as { code?: string };
    return { ok: true, databaseReady: body.code !== 'PGRST202' && r.status !== 404 };
  } catch {
    return { ok: true, databaseReady: false };
  }
}
