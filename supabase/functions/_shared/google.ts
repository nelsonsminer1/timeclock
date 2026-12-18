// Google Sheets through a service account: sign a JWT with Web Crypto,
// exchange it for an access token, then call the Sheets REST API.
// Works in Deno and Node 20+ (both have fetch and crypto.subtle).

export interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

type Fetch = typeof fetch;

export function parseServiceAccount(json: string): ServiceAccount {
  let sa: Partial<ServiceAccount>;
  try {
    sa = JSON.parse(json);
  } catch {
    throw new Error('GOOGLE_SERVICE_ACCOUNT is not valid JSON. Paste the whole key file.');
  }
  if (!sa.client_email || !sa.private_key) throw new Error('GOOGLE_SERVICE_ACCOUNT is missing client_email or private_key.');
  return sa as ServiceAccount;
}

/** Accepts a sheet ID or a full Google Sheets URL. */
export function spreadsheetIdFrom(input: string): string {
  const m = input.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  return (m ? m[1] : input).trim();
}

const b64url = (bytes: Uint8Array) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const b64urlJson = (v: unknown) => b64url(new TextEncoder().encode(JSON.stringify(v)));

function pemToDer(pem: string): Uint8Array {
  const body = pem.replace(/-----[^-]+-----/g, '').replace(/\\n/g, '').replace(/\s+/g, '');
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function signJwt(sa: ServiceAccount, scope: string, nowSec: number): Promise<string> {
  const header = { alg: 'RS256', typ: 'JWT' };
  const claims = {
    iss: sa.client_email,
    scope,
    aud: sa.token_uri ?? 'https://oauth2.googleapis.com/token',
    iat: nowSec,
    exp: nowSec + 3600
  };
  const unsigned = `${b64urlJson(header)}.${b64urlJson(claims)}`;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDer(sa.private_key) as BufferSource,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  return `${unsigned}.${b64url(sig)}`;
}

export async function googleAccessToken(sa: ServiceAccount, fetchFn: Fetch = fetch, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  const assertion = await signJwt(sa, 'https://www.googleapis.com/auth/spreadsheets', nowSec);
  const res = await fetchFn(sa.token_uri ?? 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString()
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    throw new Error(`Google sign-in failed (${res.status}): ${body.error_description ?? body.error ?? 'no token'}`);
  }
  return body.access_token as string;
}

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';

async function call(fetchFn: Fetch, token: string, url: string, method: string, body?: unknown) {
  const res = await fetchFn(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = json?.error?.message ?? res.statusText;
    if (res.status === 403 || res.status === 404) {
      throw new Error(`Google Sheets said "${msg}". Check the sheet ID and that the sheet is shared with the service account as Editor.`);
    }
    throw new Error(`Google Sheets error (${res.status}): ${msg}`);
  }
  return json;
}

/**
 * Write `rows` to the tab `title`, creating it (or clearing it if it already
 * exists, so a re-run replaces the old numbers). Header rows are made bold.
 */
export async function writeSheetTab(
  token: string,
  spreadsheetId: string,
  title: string,
  rows: (string | number)[][],
  boldRows: number[] = [],
  fetchFn: Fetch = fetch
): Promise<{ sheetId: number; url: string }> {
  const id = encodeURIComponent(spreadsheetId);
  const meta = await call(fetchFn, token, `${SHEETS}/${id}?fields=sheets.properties`, 'GET');
  let sheet = (meta.sheets ?? []).map((s: { properties: { sheetId: number; title: string } }) => s.properties).find((p: { title: string }) => p.title === title);
  if (sheet) {
    await call(fetchFn, token, `${SHEETS}/${id}/values/${encodeURIComponent(`'${title}'`)}:clear`, 'POST', {});
  } else {
    const added = await call(fetchFn, token, `${SHEETS}/${id}:batchUpdate`, 'POST', {
      requests: [{ addSheet: { properties: { title, index: 0 } } }]
    });
    sheet = added.replies[0].addSheet.properties;
  }
  // RAW: text is stored as typed, so nothing in a name can become a formula.
  const width = Math.max(1, ...rows.map((r) => r.length));
  const padded = rows.map((r) => [...r, ...Array(width - r.length).fill('')]);
  await call(fetchFn, token, `${SHEETS}/${id}/values/${encodeURIComponent(`'${title}'!A1`)}?valueInputOption=RAW`, 'PUT', {
    values: padded
  });
  const requests: unknown[] = [
    {
      repeatCell: {
        range: { sheetId: sheet.sheetId },
        cell: { userEnteredFormat: { textFormat: { bold: false } } },
        fields: 'userEnteredFormat.textFormat.bold'
      }
    },
    ...boldRows.map((r) => ({
      repeatCell: {
        range: { sheetId: sheet.sheetId, startRowIndex: r, endRowIndex: r + 1 },
        cell: { userEnteredFormat: { textFormat: { bold: true } } },
        fields: 'userEnteredFormat.textFormat.bold'
      }
    })),
    { autoResizeDimensions: { dimensions: { sheetId: sheet.sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: width } } }
  ];
  await call(fetchFn, token, `${SHEETS}/${id}:batchUpdate`, 'POST', { requests });
  return { sheetId: sheet.sheetId, url: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit#gid=${sheet.sheetId}` };
}
