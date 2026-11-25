import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useApp } from '../../state/AppContext';
import { Alert, Button, Field } from '../../ui/kit';
import { ErrorState, Loading } from '../../ui/States';

/** Loads something from the repository once it is ready, and again on demand. */
export function useLoad<T>(load: () => Promise<T>) {
  const { ready } = useApp();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setError(null);
    try {
      setData(await load());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load this page.');
    }
    // `load` is a fresh closure on every render; the caller re-runs it with reload().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (ready) void reload();
  }, [ready, reload]);

  return { data, error, reload };
}

/** What a page shows while loading or when the load failed. Null once there is data to show. */
export function LoadState({ error, data, reload }: { error: string | null; data: unknown; reload: () => void }): ReactNode {
  if (error) return <ErrorState message={error} onRetry={() => void reload()} />;
  if (data === null) return <section className="card"><Loading rows={6} /></section>;
  return null;
}

interface NoteDialogProps {
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  /** Extra controls above the note, such as a role picker. */
  children?: ReactNode;
  onConfirm: (note: string) => Promise<void>;
  onClose: () => void;
}

/** Every admin write asks for a short note, which goes into the action log. */
export function NoteDialog({ title, description, confirmLabel, danger, children, onConfirm, onClose }: NoteDialogProps) {
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    const text = note.trim();
    if (text.length < 5 || text.length > 300) {
      setError('Write a note of 5 to 300 characters. It goes into the action log.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onConfirm(text);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That could not be saved.');
      setBusy(false);
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="modal card" role="dialog" aria-modal="true" aria-labelledby="note-title">
        <div className="card-head"><h2 id="note-title">{title}</h2></div>
        <div className="card-body stack">
          {description && <p className="hint" style={{ margin: 0 }}>{description}</p>}
          {children}
          <Field label="Note for the action log" htmlFor="admin-note" error={error ?? undefined}>
            <textarea
              id="admin-note" className="input" rows={3} maxLength={300} value={note} autoFocus
              onChange={(e) => setNote(e.target.value)} aria-invalid={error ? true : undefined}
            />
          </Field>
          {error && <Alert tone="bad">{error}</Alert>}
          <div className="modal-actions">
            <Button onClick={onClose} disabled={busy}>Cancel</Button>
            <Button variant={danger ? 'danger' : 'primary'} onClick={() => void submit()} loading={busy}>{confirmLabel}</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Case-insensitive match on any of the given fields. */
export const matches = (query: string, ...fields: (string | null | undefined)[]) => {
  const q = query.trim().toLowerCase();
  return q === '' || fields.some((f) => (f ?? '').toLowerCase().includes(q));
};
