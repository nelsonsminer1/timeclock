// Which company's Supabase project this device talks to.
//
// The app is built with one project (the VITE_ variables). A device can be
// pointed at another company's project with a setup link
//   https://<site>/#setup=<code>
// where <code> carries that project's URL and publishable key. Both are
// public by design (the database only lets a registered kiosk account in), so
// putting them in a link is fine. The choice is kept on the device.
//
// Each project gets its own sign-in and its own offline storage on the device,
// so two companies' punches can never mix. The built-in project keeps the
// original names, so devices set up before setup links existed carry on.

export interface Project {
  url: string;
  key: string;
}

export const PROJECT_KEY = 'timeclock-project';
const SETUP_PREFIX = '#setup=';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** A Supabase project URL: https, and nothing after the host. */
export function normalizeUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1'))) return null;
  return u.origin;
}

/** Publishable keys (sb_publishable_…) and legacy anon keys (a JWT). */
export function isKeyShaped(key: string): boolean {
  return /^sb_publishable_[A-Za-z0-9_-]{10,}$/.test(key) || /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key);
}

export function cleanProject(p: { url?: unknown; key?: unknown } | null | undefined): Project | null {
  if (!p || typeof p.url !== 'string' || typeof p.key !== 'string') return null;
  const url = normalizeUrl(p.url);
  const key = p.key.trim();
  return url && isKeyShaped(key) ? { url, key } : null;
}

export const sameProject = (a: Project | null, b: Project | null) => !!a && !!b && a.url === b.url && a.key === b.key;

/** The short id in the project URL (https://<ref>.supabase.co), for names. */
export function projectRef(p: Project): string {
  const host = new URL(p.url).host;
  return (host.endsWith('.supabase.co') ? host.split('.')[0] : host).replace(/[^A-Za-z0-9-]/g, '-');
}

const b64url = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s: string) => atob(s.replace(/-/g, '+').replace(/_/g, '/'));

export function setupCode(p: Project): string {
  return b64url(JSON.stringify({ u: p.url, k: p.key }));
}

/** The link that points a device at this project. */
export function setupLink(p: Project, base: string): string {
  return base.replace(/#.*$/, '') + SETUP_PREFIX + setupCode(p);
}

/** Reads a setup code, a #setup=… hash or a whole setup link. */
export function parseSetup(text: string): Project | null {
  const t = text.trim();
  const i = t.indexOf(SETUP_PREFIX);
  const code = i >= 0 ? t.slice(i + SETUP_PREFIX.length) : t;
  try {
    const o = JSON.parse(unb64url(code.split(/[&\s]/)[0])) as { u?: unknown; k?: unknown };
    return cleanProject({ url: o.u, key: o.k });
  } catch {
    return null;
  }
}

/** The project the app was built with, if any. */
export function builtInProject(env: { VITE_SUPABASE_URL?: string; VITE_SUPABASE_ANON_KEY?: string; VITE_SUPABASE_PUBLISHABLE_KEY?: string }): Project | null {
  return cleanProject({ url: env.VITE_SUPABASE_URL, key: env.VITE_SUPABASE_ANON_KEY ?? env.VITE_SUPABASE_PUBLISHABLE_KEY });
}

function readSaved(store: Pick<Storage, 'getItem'>): Project | null {
  try {
    return cleanProject(JSON.parse(store.getItem(PROJECT_KEY) ?? 'null'));
  } catch {
    return null;
  }
}

export interface Resolved {
  project: Project | null;
  builtIn: boolean;
  /** Where this project's sign-in is kept. */
  authKey: string;
  /** This project's offline database (IndexedDB) name. */
  dbName: string;
}

export function resolveProject(builtIn: Project | null, store: Pick<Storage, 'getItem'>): Resolved {
  const saved = readSaved(store);
  const project = saved ?? builtIn;
  const isBuiltIn = !saved || sameProject(saved, builtIn);
  if (!project || isBuiltIn) return { project, builtIn: true, authKey: 'timeclock-auth', dbName: 'timeclock' };
  const ref = projectRef(project);
  return { project, builtIn: false, authKey: `timeclock-auth-${ref}`, dbName: `timeclock-${ref}` };
}

/** Point this device at a project. The page must reload afterwards. */
export function saveProject(p: Project, builtIn: Project | null, store: Store): void {
  if (sameProject(p, builtIn)) store.removeItem(PROJECT_KEY);
  else store.setItem(PROJECT_KEY, JSON.stringify(p));
}

/** Is someone signed in to this project on this device? */
export function hasSession(r: Resolved, store: Pick<Storage, 'getItem'>): boolean {
  return !!store.getItem(r.authKey);
}

// What this device uses, decided once at start-up.
export const BUILT_IN = builtInProject(import.meta.env as Record<string, string | undefined>);
export const ACTIVE: Resolved = resolveProject(BUILT_IN, typeof localStorage === 'undefined' ? { getItem: () => null } : localStorage);
