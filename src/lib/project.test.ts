import { describe, expect, it } from 'vitest';
import { cleanProject, parseSetup, PROJECT_KEY, projectRef, resolveProject, saveProject, setupCode, setupLink, type Project } from './project.ts';

const shop: Project = { url: 'https://shopabcd1234.supabase.co', key: 'sb_publishable_SHOPkey_1234567890' };
const other: Project = { url: 'https://otherwxyz9876.supabase.co', key: 'sb_publishable_OTHERkey-0987654321' };

function memory(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m
  };
}

describe('setup links', () => {
  it('round-trips a project through a link, a hash or a bare code', () => {
    const link = setupLink(other, 'https://me.github.io/timeclock/');
    expect(link).toMatch(/^https:\/\/me\.github\.io\/timeclock\/#setup=[A-Za-z0-9_-]+$/);
    expect(parseSetup(link)).toEqual(other);
    expect(parseSetup('#setup=' + setupCode(other))).toEqual(other);
    expect(parseSetup('  ' + setupCode(other) + '\n')).toEqual(other);
    expect(setupLink(other, 'https://me.github.io/timeclock/#setup=old')).toBe(link);
  });

  it('rejects damaged or unsafe links', () => {
    const link = setupLink(other, 'https://x/');
    expect(parseSetup(link.slice(0, -6))).toBeNull();
    expect(parseSetup('#setup=nonsense')).toBeNull();
    const evil = btoa(JSON.stringify({ u: 'javascript:alert(1)', k: other.key }));
    expect(parseSetup(evil)).toBeNull();
    const http = btoa(JSON.stringify({ u: 'http://example.com', k: other.key }));
    expect(parseSetup(http)).toBeNull();
    const badKey = btoa(JSON.stringify({ u: other.url, k: 'sb_secret_abcdefghijkl' }));
    expect(parseSetup(badKey)).toBeNull();
  });

  it('keeps only the origin of a project URL', () => {
    expect(cleanProject({ url: 'https://abc.supabase.co/rest/v1/', key: other.key })?.url).toBe('https://abc.supabase.co');
    expect(projectRef(other)).toBe('otherwxyz9876');
  });
});

describe('which project a device uses', () => {
  it('uses the built-in project, with the original storage names', () => {
    expect(resolveProject(shop, memory())).toEqual({ project: shop, builtIn: true, authKey: 'timeclock-auth', dbName: 'timeclock' });
  });

  it('uses a saved project, with its own sign-in and offline storage', () => {
    const store = memory();
    saveProject(other, shop, store);
    expect(resolveProject(shop, store)).toEqual({ project: other, builtIn: false, authKey: 'timeclock-auth-otherwxyz9876', dbName: 'timeclock-otherwxyz9876' });
  });

  it('switching back to the built-in project forgets the saved one', () => {
    const store = memory();
    saveProject(other, shop, store);
    saveProject(shop, shop, store);
    expect(store.m.has(PROJECT_KEY)).toBe(false);
    expect(resolveProject(shop, store).builtIn).toBe(true);
  });

  it('works with no built-in project, and ignores a corrupted saved one', () => {
    expect(resolveProject(null, memory()).project).toBeNull();
    expect(resolveProject(shop, memory({ [PROJECT_KEY]: '{not json' })).project).toEqual(shop);
  });
});
