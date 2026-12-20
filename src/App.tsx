import { useEffect, useState } from 'react';
import { Button, ErrorText, Field } from './components/ui.tsx';
import { friendly, isKiosk, supabase } from './lib/api.ts';
import { KioskProvider, useKiosk } from './lib/kiosk.tsx';
import { ACTIVE, parseSetup, sameProject, type Project } from './lib/project.ts';
import { clearSetupHash, signedInHere, switchProject, unsentCount } from './lib/switch.ts';
import { CompanyForm, SwitchFromLink } from './screens/Company.tsx';
import { Kiosk } from './screens/Kiosk.tsx';

type Setup = { project: Project } | { bad: true } | null;

function readSetupHash(): Setup {
  if (!location.hash.startsWith('#setup=')) return null;
  const project = parseSetup(location.hash);
  return project ? { project } : { bad: true };
}

export function App() {
  const [setup, setSetup] = useState<Setup>(readSetupHash);
  useEffect(() => {
    const onHash = () => setSetup(readSetupHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  if (setup) return <SetupLink setup={setup} onDone={() => setSetup(null)} />;
  if (!supabase) return <NotConfigured />;
  return <Connected />;
}

/** A setup link was opened: use that company's project on this device. */
function SetupLink({ setup, onDone }: { setup: NonNullable<Setup>; onDone: () => void }) {
  const [ask, setAsk] = useState(false);
  const [unsent, setUnsent] = useState(0);
  useEffect(() => {
    if ('bad' in setup) return;
    if (sameProject(setup.project, ACTIVE.project)) {
      clearSetupHash(); // already set up for this company (a Pi opens its link at every start)
      onDone();
    } else if (signedInHere()) {
      setAsk(true);
    } else {
      void unsentCount().then((n) => (n > 0 ? setUnsent(n) : switchProject(setup.project)));
    }
  }, [setup, onDone]);

  const keep = () => {
    clearSetupHash();
    onDone();
  };
  if ('bad' in setup) {
    return (
      <Page title="That setup link didn’t work">
        <p className="mb-6 text-lg text-white/75">Part of the link is missing. Copy the whole link again from Admin → Settings on a device that’s already set up.</p>
        <Button onClick={keep}>Continue</Button>
      </Page>
    );
  }
  if (unsent > 0) {
    return (
      <Page title="Not switched yet">
        <p className="mb-6 text-lg text-white/75">{unsent} punches on this device haven’t been sent yet. Connect it to the internet first, then open the setup link again.</p>
        <Button onClick={keep}>Continue</Button>
      </Page>
    );
  }
  return ask ? <SwitchFromLink project={setup.project} onCancel={onDone} /> : null;
}

function Connected() {
  const [state, setState] = useState<'loading' | 'signed-out' | 'signed-in'>('loading');
  useEffect(() => {
    supabase!.auth.getSession().then(({ data }) => setState(data.session ? 'signed-in' : 'signed-out'));
    const { data } = supabase!.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') setState('signed-out');
      else if (session) setState('signed-in');
    });
    return () => data.subscription.unsubscribe();
  }, []);

  if (state === 'loading') return null;
  if (state === 'signed-out') return <ConnectTablet onDone={() => setState('signed-in')} />;
  return (
    <KioskProvider>
      <KioskOrSetup />
    </KioskProvider>
  );
}

function KioskOrSetup() {
  const k = useKiosk();
  if (!k.loaded) return null;
  if (k.notKiosk) return <NotRegistered />;
  return <Kiosk />;
}

function Page({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center px-safe py-10">
      <div className="w-full max-w-lg">
        <h1 className="mb-4 text-3xl font-bold">{title}</h1>
        {children}
      </div>
    </div>
  );
}

function NotConfigured() {
  return (
    <Page title="Almost there">
      <p className="mb-6 text-lg text-white/75">
        This device doesn’t know which company’s database to use yet. Open your company’s setup link, or enter its Supabase project below. (Or set{' '}
        <code className="rounded bg-white/10 px-1">VITE_SUPABASE_URL</code> and <code className="rounded bg-white/10 px-1">VITE_SUPABASE_ANON_KEY</code> and build again, README step
        4.)
      </p>
      <CompanyForm />
    </Page>
  );
}

function ConnectTablet({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [otherCompany, setOtherCompany] = useState(false);

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error: authError } = await supabase!.auth.signInWithPassword({ email: email.trim(), password });
    if (authError) {
      setError(/fetch|network/i.test(authError.message) ? 'No internet connection.' : 'That email and password didn’t work. Use the kiosk user from README step 3.');
      setBusy(false);
      return;
    }
    try {
      await isKiosk();
    } catch (err) {
      setError(friendly(err));
    }
    onDone();
  };

  if (otherCompany) {
    return (
      <Page title="Set up a different company">
        <p className="mb-6 text-lg text-white/75">Paste the company’s setup link, or enter its Supabase project.</p>
        <CompanyForm onCancel={() => setOtherCompany(false)} />
      </Page>
    );
  }

  return (
    <Page title="Connect this tablet">
      <p className="mb-6 text-lg text-white/75">Sign in once with the tablet’s kiosk account (README step 3). It stays signed in, even through Wi-Fi outages.</p>
      <form className="space-y-4" onSubmit={connect}>
        <Field label="Kiosk email">
          <input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </Field>
        <Field label="Kiosk password">
          <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <ErrorText>{error}</ErrorText>
        <Button variant="primary" type="submit" disabled={busy} className="w-full">
          {busy ? 'Connecting…' : 'Connect'}
        </Button>
      </form>
      <Button variant="ghost" className="mt-6 w-full" onClick={() => setOtherCompany(true)}>
        Set up a different company
      </Button>
    </Page>
  );
}

function NotRegistered() {
  const k = useKiosk();
  const [email, setEmail] = useState('');
  useEffect(() => {
    supabase!.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? 'kiosk@yourcompany.com'));
  }, []);
  return (
    <Page title="Register this kiosk account">
      <p className="mb-4 text-lg text-white/75">
        The tablet signed in, but its account isn’t on the kiosk list yet. In Supabase, open <b>SQL Editor</b>, run this, then tap “Check again”:
      </p>
      <pre className="mb-6 overflow-x-auto rounded-xl bg-black/40 p-4 text-sm select-all">
        {`insert into public.kiosk_users (user_id)\nselect id from auth.users where email = '${email}'\non conflict do nothing;`}
      </pre>
      <div className="flex gap-3">
        <Button variant="primary" onClick={() => k.refresh()}>
          Check again
        </Button>
        <Button variant="ghost" onClick={() => supabase!.auth.signOut()}>
          Use a different account
        </Button>
      </div>
    </Page>
  );
}
