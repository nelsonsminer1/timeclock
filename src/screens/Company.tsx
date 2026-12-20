// Setting a device up for a company: the setup link, the form that makes the
// first link for a new company, and the check before switching companies.

import { useEffect, useState } from 'react';
import { PinPad } from '../components/PinPad.tsx';
import { Button, ErrorText, Field } from '../components/ui.tsx';
import { adminApi, friendly } from '../lib/api.ts';
import type { Snapshot } from '../lib/local.ts';
import { cleanProject, parseSetup, projectRef, setupLink, type Project } from '../lib/project.ts';
import { checkProject, clearSetupHash, currentSnapshot, switchProject, unsentCount } from '../lib/switch.ts';

const siteBase = () => location.origin + location.pathname;

const unsentMessage = (n: number) =>
  `${n} ${n === 1 ? 'punch on this device hasn’t' : 'punches on this device haven’t'} been sent yet. Connect to the internet and wait until the top bar says Online, then try again.`;

/** The link to open once on each of this company's devices, with a Copy button. */
export function SetupLinkBox({ project }: { project: Project }) {
  const link = setupLink(project, siteBase());
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      (document.getElementById('setup-link') as HTMLInputElement | null)?.select();
    }
  };
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input id="setup-link" className="input min-w-0 flex-1 font-mono text-sm" readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Setup link" />
        <Button onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>
      </div>
      <p className="text-sm text-white/55">
        Open this link once on each of this company’s tablets, laptops or Raspberry Pis, then sign in with the company’s kiosk account. For a Raspberry Pi, use it as the address in the setup command.
      </p>
    </div>
  );
}

/**
 * Enter a company's Supabase project (or paste its setup link), check it, and
 * use it on this device. Only shown where switching is already allowed.
 */
export function CompanyForm({ onCancel }: { onCancel?: () => void }) {
  const [first, setFirst] = useState('');
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<{ project: Project; databaseReady: boolean } | null>(null);
  const fromLink = parseSetup(first);

  const check = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const project = fromLink ?? cleanProject({ url: first, key });
    if (!project) {
      if (!fromLink && first.includes('#setup=')) return setError('That setup link is incomplete. Copy the whole link again.');
      return setError(cleanProject({ url: first, key: 'sb_publishable_xxxxxxxxxx' }) ? 'That key doesn’t look right. It starts with sb_publishable_.' : 'Enter the Project URL, like https://abcd1234.supabase.co.');
    }
    setBusy(true);
    const r = await checkProject(project);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setChecked({ project, databaseReady: r.databaseReady });
  };

  const use = async () => {
    setBusy(true);
    const n = await unsentCount();
    if (n > 0) {
      setBusy(false);
      return setError(unsentMessage(n));
    }
    await switchProject(checked!.project);
  };

  if (checked) {
    return (
      <div className="space-y-4">
        <p className="text-lg">
          Found the project <span className="font-mono">{projectRef(checked.project)}</span>.
        </p>
        {!checked.databaseReady && (
          <p className="rounded-lg bg-amber-400/15 px-3 py-2 text-amber-100">
            Its database isn’t set up yet. In that project’s Supabase, run the files in <code>supabase/migrations</code> (README step 2) before signing in.
          </p>
        )}
        <SetupLinkBox project={checked.project} />
        <ErrorText>{error}</ErrorText>
        <div className="flex flex-wrap gap-3">
          <Button variant="primary" onClick={use} disabled={busy}>
            Use this company on this device
          </Button>
          <Button variant="ghost" onClick={() => setChecked(null)}>
            Back
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form className="space-y-4" onSubmit={check}>
      <Field label="Project URL, or a setup link" hint="In that company’s Supabase: Project Settings → Data API (Project URL), and Project Settings → API Keys (publishable key).">
        <input className="input" value={first} onChange={(e) => setFirst(e.target.value)} placeholder="https://abcd1234.supabase.co" autoComplete="off" autoCapitalize="off" spellCheck={false} required />
      </Field>
      {!fromLink && (
        <Field label="Publishable key">
          <input className="input font-mono text-sm" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sb_publishable_…" autoComplete="off" autoCapitalize="off" spellCheck={false} required />
        </Field>
      )}
      <ErrorText>{error}</ErrorText>
      <div className="flex flex-wrap gap-3">
        <Button variant="primary" type="submit" disabled={busy}>
          {busy ? 'Checking…' : 'Check'}
        </Button>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

/**
 * A setup link for another company was opened on a device that's signed in
 * to a company already. Switching needs that company's admin PIN, and no
 * punches may be waiting to be sent.
 */
export function SwitchFromLink({ project, onCancel }: { project: Project; onCancel: () => void }) {
  const [snap, setSnap] = useState<Snapshot | null | undefined>(undefined);
  const [unsent, setUnsent] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [reset, setReset] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void Promise.all([currentSnapshot(), unsentCount()]).then(([s, n]) => {
      setSnap(s ?? null);
      setUnsent(n);
    });
  }, []);

  const cancel = () => {
    clearSetupHash();
    onCancel();
  };

  const go = async (pin?: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if ((await unsentCount()) > 0) {
        setUnsent(await unsentCount());
        return;
      }
      if (pin !== undefined) {
        const r = await adminApi.login(pin);
        if (!r.ok) {
          setReset((n) => n + 1);
          setError(r.error === 'locked' ? 'Too many wrong PINs. Try again in 10 minutes.' : 'Wrong admin PIN.');
          return;
        }
        await adminApi.logout(r.token).catch(() => {});
      }
      await switchProject(project);
    } catch (e) {
      setReset((n) => n + 1);
      setError(friendly(e));
    } finally {
      setBusy(false);
    }
  };

  if (snap === undefined) return null;
  const company = snap?.settings.company_name ?? 'another company';
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-6 px-safe py-8 text-center">
      <div className="max-w-xl">
        <h1 className="text-3xl font-bold">Switch to a different company?</h1>
        <p className="mt-3 text-lg text-white/75">
          This device is set up for <b>{company}</b>. The link you opened sets it up for another company (project <span className="font-mono">{projectRef(project)}</span>). It will be signed out of {company}.
        </p>
      </div>
      {unsent > 0 ? (
        <p className="max-w-xl rounded-xl bg-red-500/15 px-4 py-3 text-lg text-red-100">{unsentMessage(unsent)}</p>
      ) : snap?.hasAdmin ? (
        <PinPad length={{ min: 4, max: 8 }} label={`${company} admin PIN`} onSubmit={(pin) => go(pin)} error={error} resetKey={reset} disabled={busy} size="md" />
      ) : (
        <>
          <ErrorText>{error}</ErrorText>
          <Button variant="primary" className="min-h-14 px-8 text-lg" onClick={() => go()} disabled={busy}>
            Switch
          </Button>
        </>
      )}
      <Button variant="ghost" onClick={cancel}>
        Cancel and keep {company}
      </Button>
    </div>
  );
}
