import { useState } from 'react';
import { currentPeriod } from '../../supabase/functions/_shared/period.ts';
import { formatDate, isDateString, isValidTimeZone } from '../../supabase/functions/_shared/time.ts';
import { Button, ErrorText, Field, Modal, Toggle } from '../components/ui.tsx';
import { adminApi, client, friendly } from '../lib/api.ts';
import { useKiosk } from '../lib/kiosk.tsx';
import { localDb } from '../lib/local.ts';
import { ACTIVE } from '../lib/project.ts';
import { CompanyForm, SetupLinkBox } from '../screens/Company.tsx';
import { Section, useAdmin } from './Admin.tsx';

const ZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'];

export function SettingsTab() {
  const { overview, token, run, reload } = useAdmin();
  const kiosk = useKiosk();
  const s = overview.settings;
  const [form, setForm] = useState({
    company_name: s.company_name,
    time_zone: s.time_zone,
    period_anchor: s.period_anchor ?? '',
    max_shift_hours: s.max_shift_hours,
    sheet_id: s.sheet_id ?? '',
    client_hours: s.client_hours === true
  });
  const clientHoursReady = s.client_hours !== undefined; // the database update has been run
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => {
    setSaved(false);
    setForm((f) => ({ ...f, [k]: v }));
  };

  const preview = isDateString(form.period_anchor) && isValidTimeZone(form.time_zone) ? currentPeriod(form.period_anchor, Date.now(), form.time_zone) : null;

  const save = async () => {
    setError(null);
    if (!isValidTimeZone(form.time_zone)) return setError('That time zone isn’t recognized. Use a name like America/New_York.');
    if (form.period_anchor && !isDateString(form.period_anchor)) return setError('Pick the pay period start date.');
    setBusy(true);
    try {
      const { client_hours, ...rest } = form;
      await run(adminApi.saveSettings(token, { ...rest, period_anchor: form.period_anchor || null, ...(clientHoursReady ? { client_hours } : {}) }));
      await reload();
      await kiosk.refresh();
      setSaved(true);
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Section title="Settings">
        <div className="space-y-5 rounded-2xl bg-white/5 p-5">
          <Field label="Company name">
            <input className="input" value={form.company_name} onChange={(e) => set('company_name', e.target.value)} />
          </Field>
          <Field label="Time zone" hint="The clock, pay period days and timesheets all use this zone. Times are stored in UTC.">
            <select className="input" value={form.time_zone} onChange={(e) => set('time_zone', e.target.value)}>
              {[...new Set([form.time_zone, ...ZONES])].map((z) => (
                <option key={z} value={z}>
                  {z.replace('_', ' ')}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Pay period start date"
            hint={
              preview
                ? `Pay periods are 2 weeks. The current one is ${formatDate(preview.start)} – ${formatDate(preview.end)}.`
                : 'Pick the first day of any biweekly pay period (for example, the Monday your current period started). Every period is 14 days from there.'
            }
          >
            <input className="input" type="date" value={form.period_anchor} onChange={(e) => set('period_anchor', e.target.value)} />
          </Field>
          <Field label="Forgotten clock-out after" hint="A clock-in open longer than this counts as a forgotten clock-out: it's flagged for review and not counted.">
            <select className="input" value={form.max_shift_hours} onChange={(e) => set('max_shift_hours', Number(e.target.value))}>
              {[10, 12, 14, 16, 18, 20, 24].map((h) => (
                <option key={h} value={h}>
                  {h} hours
                </option>
              ))}
            </select>
          </Field>
          {clientHoursReady ? (
            <Toggle
              checked={form.client_hours}
              onChange={(v) => set('client_hours', v)}
              label="Hours by client"
              hint="Employees write the client and their hours in the note (“Smith 3 hrs, Jones 7-11”). Timesheets then add up each client’s hours."
            />
          ) : (
            <p className="rounded-xl bg-white/5 px-4 py-3 text-sm text-white/60">
              <b className="text-white/80">Hours by client:</b> run <code>supabase/migrations/20261221000000_client_hours.sql</code> in this company’s Supabase SQL Editor to turn this on.
            </p>
          )}
          <Field
            label="Google Sheet (optional)"
            hint="Leave this empty to keep timesheets on the tablet only. To also copy each pay period to a Google Sheet (one tab per period), follow the optional Google Sheet steps in the README and paste the sheet’s link here."
          >
            <input className="input" value={form.sheet_id} onChange={(e) => set('sheet_id', e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…" />
          </Field>
          <ErrorText>{error}</ErrorText>
          <div className="flex items-center gap-4">
            <Button variant="primary" onClick={save} disabled={busy}>
              Save settings
            </Button>
            {saved && <span className="text-emerald-300">Saved.</span>}
          </div>
        </div>
      </Section>
      <Admins />
      <Tablet />
    </>
  );
}

function Admins() {
  const { overview, admin } = useAdmin();
  const [editing, setEditing] = useState<{ id: string; name: string; active: boolean } | 'new' | null>(null);
  return (
    <Section
      title="Admins"
      action={
        <Button onClick={() => setEditing('new')} variant="primary">
          Add admin
        </Button>
      }
    >
      <ul className="divide-y divide-white/10 rounded-2xl bg-white/5">
        {overview.admins.map((a) => (
          <li key={a.id} className="flex items-center justify-between gap-3 px-4 py-3">
            <span>
              <span className="font-semibold">{a.name}</span>
              {a.id === admin.id && <span className="ml-2 text-sm text-white/55">(you)</span>}
              {!a.active && <span className="ml-2 text-sm text-white/55">(deactivated)</span>}
            </span>
            <Button onClick={() => setEditing(a)}>{a.id === admin.id ? 'Change my PIN' : 'Edit'}</Button>
          </li>
        ))}
      </ul>
      {editing && <AdminForm admin={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Section>
  );
}

function AdminForm({ admin, onClose }: { admin: { id: string; name: string; active: boolean } | null; onClose: () => void }) {
  const { token, run, reload } = useAdmin();
  const [name, setName] = useState(admin?.name ?? '');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [active, setActive] = useState(admin?.active ?? true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setError(null);
    if (!name.trim()) return setError('Enter a name.');
    if ((!admin || pin) && !/^\d{4,8}$/.test(pin)) return setError('Admin PINs are 4 to 8 digits. 6 or more is safer.');
    if (pin !== pin2) return setError('The two PINs don’t match.');
    setBusy(true);
    try {
      await run(adminApi.saveAdmin(token, admin?.id ?? null, name.trim(), pin || null, active));
      await reload();
      onClose();
    } catch (e) {
      setError(friendly(e));
      setBusy(false);
    }
  };

  return (
    <Modal title={admin ? `Edit admin ${admin.name}` : 'Add admin'} onClose={onClose}>
      <div className="space-y-4">
        <Field label="Name">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={admin ? 'New admin PIN (leave blank to keep it)' : 'Admin PIN (4–8 digits)'}>
          <input className="input" type="password" inputMode="numeric" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} autoComplete="new-password" />
        </Field>
        <Field label="PIN again">
          <input className="input" type="password" inputMode="numeric" maxLength={8} value={pin2} onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))} autoComplete="new-password" />
        </Field>
        {admin && <Toggle checked={active} onChange={setActive} label="Active" />}
        <ErrorText>{error}</ErrorText>
        <div className="flex gap-3">
          <Button variant="primary" onClick={save} disabled={busy}>
            Save
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function Tablet() {
  const kiosk = useKiosk();
  const { lock } = useAdmin();
  const [confirm, setConfirm] = useState(false);
  const [other, setOther] = useState(false);
  const pending = kiosk.queue.filter((q) => q.syncedAt === null).length;

  const disconnect = async () => {
    lock();
    await client().auth.signOut();
    await localDb.delete();
    localStorage.removeItem('timeclock-device');
    location.reload();
  };

  return (
    <Section title="This tablet">
      <div className="space-y-3 rounded-2xl bg-white/5 p-5 text-white/80">
        <p>
          Tablet name: <span className="font-mono">{kiosk.deviceId}</span>
        </p>
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => setOther(true)}>Switch to a different company…</Button>
          <Button variant="danger" onClick={() => setConfirm(true)}>
            Disconnect this tablet…
          </Button>
        </div>
      </div>
      {ACTIVE.project && (
        <div className="mt-4 space-y-2 rounded-2xl bg-white/5 p-5 text-white/80">
          <h3 className="font-semibold text-white">Set up another tablet for {kiosk.snapshot?.settings.company_name ?? 'this company'}</h3>
          <SetupLinkBox project={ACTIVE.project} />
        </div>
      )}
      {other && (
        <Modal title="Switch to a different company" onClose={() => setOther(false)}>
          <p className="mb-4 text-white/75">
            This device will be signed out of {kiosk.snapshot?.settings.company_name ?? 'this company'} and set up for the other one. Paste that company’s setup link, or enter its Supabase project.
          </p>
          {pending > 0 ? (
            <p className="rounded-lg bg-red-500/15 px-3 py-2 text-red-200">{pending} punches haven’t synced yet. Connect to the internet first.</p>
          ) : (
            <CompanyForm onCancel={() => setOther(false)} />
          )}
        </Modal>
      )}
      {confirm && (
        <Modal title="Disconnect this tablet?" onClose={() => setConfirm(false)}>
          <p className="mb-4">This signs the tablet out of Supabase and erases what it stores. Clocking in stops until it’s connected again.</p>
          {pending > 0 && <p className="mb-4 rounded-lg bg-red-500/15 px-3 py-2 text-red-200">{pending} punches haven’t synced yet and would be lost. Connect to the internet first.</p>}
          <div className="flex gap-3">
            <Button variant="danger" onClick={disconnect} disabled={pending > 0}>
              Disconnect
            </Button>
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
          </div>
        </Modal>
      )}
    </Section>
  );
}
