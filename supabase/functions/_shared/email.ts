// Email through Resend's HTTP API (free tier: 3,000 emails a month).
// https://resend.com/docs/api-reference/emails/send-email

type Fetch = typeof fetch;

export interface Attachment {
  filename: string;
  bytes: Uint8Array;
}

export interface EmailMessage {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
  attachments: Attachment[];
}

export function base64(bytes: Uint8Array): string {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(s);
}

export function parseRecipients(input: string): string[] {
  return input
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s));
}

export async function sendEmail(apiKey: string, msg: EmailMessage, fetchFn: Fetch = fetch): Promise<string> {
  const res = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: msg.from,
      to: msg.to,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
      attachments: msg.attachments.map((a) => ({ filename: a.filename, content: base64(a.bytes) }))
    })
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    let hint = '';
    if (res.status === 403 && /testing emails|verify a domain/i.test(body.message ?? '')) {
      hint = ' Until you verify a domain in Resend, you can only send to the email address you signed up to Resend with.';
    }
    throw new Error(`Email failed (${res.status}): ${body.message ?? res.statusText}.${hint}`);
  }
  return body.id as string;
}
