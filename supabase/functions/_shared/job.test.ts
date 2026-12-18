import { describe, expect, it } from 'vitest';
import { base64, parseRecipients, sendEmail } from './email.ts';
import { googleAccessToken, parseServiceAccount, signJwt, spreadsheetIdFrom, writeSheetTab } from './google.ts';
import type { Punch } from './hours.ts';
import { mergePriorRuns, runPayReport, type JobDeps, type JobSettings, type RunRecord } from './job.ts';
import { zonedToUtc } from './time.ts';

const TZ = 'America/New_York';
const at = (d: string, t: string) => zonedToUtc(d, t, TZ);

function harness(overrides: Partial<JobSettings> = {}) {
  const runs: RunRecord[] = [];
  const sheets: { id: string; title: string; rows: (string | number)[][] }[] = [];
  const emails: { to: string[]; subject: string; files: string[] }[] = [];
  const state = { now: at('2026-12-28', '06:15'), sheetFails: false, emailFails: false };
  const punches: Punch[] = [
    { id: 'a', employeeId: 'e1', kind: 'in', at: at('2026-12-15', '09:00') },
    { id: 'b', employeeId: 'e1', kind: 'out', at: at('2026-12-15', '17:00') }
  ];
  const settings: JobSettings = {
    companyName: 'Acme',
    timeZone: TZ,
    periodAnchor: '2026-11-30',
    maxShiftHours: 16,
    overtimeAfterHours: 40,
    reportEmail: ['owner@example.com'],
    sheetId: 'sheet123',
    ...overrides
  };
  const deps: JobDeps = {
    now: () => state.now,
    loadSettings: async () => settings,
    loadEmployees: async () => [{ id: 'e1', name: 'Ana', active: true }],
    loadPunches: async (from, to) => punches.filter((p) => p.at >= from && p.at < to),
    priorScheduledRuns: async (start) =>
      mergePriorRuns(runs.filter((r) => r.trigger === 'schedule' && r.periodStart === start).map((r) => ({ sheet_status: r.sheetStatus, email_status: r.emailStatus }))),
    saveRun: async (r) => void runs.push(r),
    writeSheet: async (id, title, rows) => {
      if (state.sheetFails) throw new Error('quota exceeded');
      sheets.push({ id, title, rows });
      return { url: `https://sheet/${title}` };
    },
    sendEmail: async (to, subject, _t, _h, attachments) => {
      if (state.emailFails) throw new Error('bad key');
      emails.push({ to, subject, files: attachments.map((a) => a.filename) });
    }
  };
  return { deps, runs, sheets, emails, state };
}

describe('runPayReport', () => {
  it('on schedule, reports the period that just ended, once', async () => {
    const h = harness();
    const r = await runPayReport(h.deps, { trigger: 'schedule' });
    expect(r.status).toBe('done');
    expect(r.period).toEqual({ start: '2026-12-14', end: '2026-12-27' });
    expect(h.sheets.map((s) => s.title)).toEqual(['2026-12-14 to 2026-12-27']);
    expect(h.emails[0].files).toEqual([
      'hours-2026-12-14-to-2026-12-27-summary.csv',
      'hours-2026-12-14-to-2026-12-27-shifts.csv',
      'hours-2026-12-14-to-2026-12-27-summary.pdf'
    ]);
    expect(r.summary?.total).toBe(800);

    h.state.now = at('2026-12-29', '06:15');
    const again = await runPayReport(h.deps, { trigger: 'schedule' });
    expect(again.status).toBe('skipped');
    expect(h.emails).toHaveLength(1);
  });

  it('does nothing until the pay period start date is set or the first period ends', async () => {
    expect((await runPayReport(harness({ periodAnchor: null }).deps, { trigger: 'schedule' })).status).toBe('skipped');
    const h = harness({ periodAnchor: '2026-12-14' }); // first period ends Dec 27, runs Dec 28
    h.state.now = at('2026-12-20', '06:15');
    expect((await runPayReport(h.deps, { trigger: 'schedule' })).message).toBe('The first pay period has not ended yet.');
    h.state.now = at('2026-12-28', '06:15');
    expect((await runPayReport(h.deps, { trigger: 'schedule' })).status).toBe('done');
  });

  it('retries only the part that failed on the next scheduled run', async () => {
    const h = harness();
    h.state.sheetFails = true;
    const first = await runPayReport(h.deps, { trigger: 'schedule' });
    expect(first.status).toBe('partial');
    expect(first.sheet).toBe('failed: quota exceeded');
    expect(h.emails).toHaveLength(1);

    h.state.sheetFails = false;
    h.state.now = at('2026-12-29', '06:15');
    const second = await runPayReport(h.deps, { trigger: 'schedule' });
    expect(second.status).toBe('done');
    expect(second.email).toBe('skipped (already sent)');
    expect(h.sheets).toHaveLength(1);
    expect(h.emails).toHaveLength(1); // not emailed twice
  });

  it('"Run report now" always runs, for the last or the current period', async () => {
    const h = harness();
    await runPayReport(h.deps, { trigger: 'schedule' });
    const manual = await runPayReport(h.deps, { trigger: 'manual', which: 'last', adminName: 'Maria' });
    expect(manual.status).toBe('done');
    expect(h.emails).toHaveLength(2);
    expect(h.runs[1].adminName).toBe('Maria');
    const current = await runPayReport(h.deps, { trigger: 'manual', which: 'current' });
    expect(current.period).toEqual({ start: '2026-12-28', end: '2027-01-10' });
  });

  it('says what is not set up instead of failing', async () => {
    const h = harness({ sheetId: null, reportEmail: [] });
    const r = await runPayReport(h.deps, { trigger: 'manual', which: 'last' });
    expect(r.status).toBe('done');
    expect(r.sheet).toBe('not set up: add the Google Sheet in Admin › Settings');
    expect(r.email).toBe('not set up: add your email in Admin › Settings');
    const h2 = harness();
    h2.deps.writeSheet = null;
    h2.deps.sendEmail = null;
    const r2 = await runPayReport(h2.deps, { trigger: 'manual', which: 'last' });
    expect(r2.sheet).toContain('GOOGLE_SERVICE_ACCOUNT');
    expect(r2.email).toContain('RESEND_API_KEY');
  });

  it('reports failure when everything fails', async () => {
    const h = harness();
    h.state.sheetFails = true;
    h.state.emailFails = true;
    expect((await runPayReport(h.deps, { trigger: 'schedule' })).status).toBe('failed');
  });
});

async function testServiceAccount() {
  const kp = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify']
  )) as CryptoKeyPair;
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey));
  const pem = `-----BEGIN PRIVATE KEY-----\n${base64(der).match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`;
  return { kp, json: JSON.stringify({ client_email: 'clock@proj.iam.gserviceaccount.com', private_key: pem }) };
}

describe('Google Sheets', () => {
  it('signs a service-account JWT that verifies', async () => {
    const { kp, json } = await testServiceAccount();
    const jwt = await signJwt(parseServiceAccount(json), 'scope-x', 1000);
    const [h, c, s] = jwt.split('.');
    const claims = JSON.parse(atob(c.replace(/-/g, '+').replace(/_/g, '/')));
    expect(claims).toMatchObject({ iss: 'clock@proj.iam.gserviceaccount.com', scope: 'scope-x', iat: 1000, exp: 4600 });
    const sig = Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', kp.publicKey, sig, new TextEncoder().encode(`${h}.${c}`));
    expect(ok).toBe(true);
  });

  it('exchanges the JWT for a token', async () => {
    const { json } = await testServiceAccount();
    const fake = (async (url: string, init: RequestInit) => {
      expect(url).toBe('https://oauth2.googleapis.com/token');
      expect(String(init.body)).toContain('grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer');
      return new Response(JSON.stringify({ access_token: 'tok' }));
    }) as typeof fetch;
    expect(await googleAccessToken(parseServiceAccount(json), fake)).toBe('tok');
  });

  it('creates a new tab, or clears and rewrites an existing one', async () => {
    const calls: string[] = [];
    const makeFetch = (existing: boolean) =>
      (async (url: string, init: RequestInit) => {
        calls.push(`${init.method} ${decodeURIComponent(url.replace('https://sheets.googleapis.com/v4/spreadsheets/', ''))}`);
        if (init.method === 'GET') return new Response(JSON.stringify({ sheets: existing ? [{ properties: { sheetId: 7, title: 'T' } }] : [] }));
        if (url.endsWith(':batchUpdate') && String(init.body).includes('addSheet'))
          return new Response(JSON.stringify({ replies: [{ addSheet: { properties: { sheetId: 9, title: 'T' } } }] }));
        return new Response('{}');
      }) as typeof fetch;

    const created = await writeSheetTab('tok', 'abc', 'T', [['a', 1]], [0], makeFetch(false));
    expect(created.url).toBe('https://docs.google.com/spreadsheets/d/abc/edit#gid=9');
    expect(calls).toEqual(['GET abc?fields=sheets.properties', 'POST abc:batchUpdate', "PUT abc/values/'T'!A1?valueInputOption=RAW", 'POST abc:batchUpdate']);

    calls.length = 0;
    await writeSheetTab('tok', 'abc', 'T', [['a', 1]], [0], makeFetch(true));
    expect(calls[1]).toBe("POST abc/values/'T':clear");
  });

  it('explains a sheet that is not shared with the service account', async () => {
    const fake = (async () => new Response(JSON.stringify({ error: { message: 'The caller does not have permission' } }), { status: 403 })) as unknown as typeof fetch;
    await expect(writeSheetTab('tok', 'abc', 'T', [], [], fake)).rejects.toThrow(/shared with the service account/);
  });

  it('accepts a sheet URL or ID', () => {
    expect(spreadsheetIdFrom('https://docs.google.com/spreadsheets/d/1AbC-d_E/edit#gid=0')).toBe('1AbC-d_E');
    expect(spreadsheetIdFrom(' 1AbC-d_E ')).toBe('1AbC-d_E');
  });
});

describe('email', () => {
  it('sends attachments as base64 through Resend', async () => {
    let sent: Record<string, unknown> = {};
    const fake = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ id: 'em_1' }));
    }) as typeof fetch;
    const id = await sendEmail(
      'key',
      { from: 'Time Clock <onboarding@resend.dev>', to: ['a@b.co'], subject: 'S', text: 't', html: 'h', attachments: [{ filename: 'x.csv', bytes: new TextEncoder().encode('a,b') }] },
      fake
    );
    expect(id).toBe('em_1');
    expect(sent.attachments).toEqual([{ filename: 'x.csv', content: 'YSxi' }]);
  });

  it('explains the Resend testing-mode limit', async () => {
    const fake = (async () =>
      new Response(JSON.stringify({ message: 'You can only send testing emails to your own email address' }), { status: 403 })) as unknown as typeof fetch;
    await expect(
      sendEmail('key', { from: 'f', to: ['x@y.co'], subject: '', text: '', html: '', attachments: [] }, fake)
    ).rejects.toThrow(/verify a domain/);
  });

  it('parses one or more recipients', () => {
    expect(parseRecipients('me@x.com, you@y.org; bad')).toEqual(['me@x.com', 'you@y.org']);
  });
});
