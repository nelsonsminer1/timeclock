import { useState } from 'react';
import { Button, ErrorText, Field, Modal } from '../components/ui.tsx';
import { adminApi, friendly } from '../lib/api.ts';
import { useAdmin } from './Admin.tsx';

export interface NoteTarget {
  title: string; // e.g. "Ben Ortiz, Tue, Dec 15"
  problem?: string;
  inPunchId: string | null;
  outPunchId: string | null;
  inNote: string | null;
  outNote: string | null;
}

/** Fix the clock-in and clock-out notes of one shift. Each change goes in the edit log. */
export function NoteEditor({ target, onClose, onSaved }: { target: NoteTarget; onClose: () => void; onSaved: () => void }) {
  const { token, run } = useAdmin();
  const [inNote, setIn] = useState(target.inNote ?? '');
  const [outNote, setOut] = useState(target.outNote ?? '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setError(null);
    if (!reason.trim()) return setError('Say why the note is being changed.');
    const changes: [string, string][] = [];
    if (target.inPunchId && inNote.trim() !== (target.inNote ?? '').trim()) changes.push([target.inPunchId, inNote]);
    if (target.outPunchId && outNote.trim() !== (target.outNote ?? '').trim()) changes.push([target.outPunchId, outNote]);
    if (!changes.length) return onClose();
    setBusy(true);
    try {
      for (const [id, note] of changes) await run(adminApi.editNote(token, id, note, reason.trim()));
      onSaved();
      onClose();
    } catch (e) {
      setError(friendly(e));
      setBusy(false);
    }
  };

  return (
    <Modal title="Edit note" onClose={onClose}>
      <p className="mb-1 font-semibold">{target.title}</p>
      {target.problem && <p className="mb-4 text-sm text-amber-200">{target.problem}</p>}
      <p className="mb-4 text-sm text-white/60">Write the client and the hours, like “Smith 3 hrs, Jones 5 hrs” or “Smith 7-11, Jones 11:30-4”.</p>
      <div className="space-y-4">
        {target.inPunchId && (
          <Field label="Clock-in note">
            <textarea className="input min-h-20" value={inNote} maxLength={500} onChange={(e) => setIn(e.target.value)} />
          </Field>
        )}
        {target.outPunchId && (
          <Field label="Clock-out note">
            <textarea className="input min-h-20" value={outNote} maxLength={500} onChange={(e) => setOut(e.target.value)} />
          </Field>
        )}
        <Field label="Reason for the change">
          <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Client name misspelled" />
        </Field>
        <ErrorText>{error}</ErrorText>
        <div className="flex gap-3">
          <Button variant="primary" onClick={save} disabled={busy}>
            Save note
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </Modal>
  );
}
