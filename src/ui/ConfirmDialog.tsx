import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Button } from './kit';

interface Props {
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

/** A yes/no question in the app's own dialog, in place of the browser's plain pop-up. Escape or a click outside closes it. */
export function ConfirmDialog({ title, children, confirmLabel, cancelLabel = 'Keep it', danger, onConfirm, onClose }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Try again.');
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="modal card" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <div className="card-head"><h2 id="confirm-title">{title}</h2></div>
        <div className="card-body stack">
          {children && <div className="hint" style={{ margin: 0 }}>{children}</div>}
          {error && <Alert tone="bad">{error}</Alert>}
          <div className="modal-actions">
            <Button onClick={onClose} disabled={busy} autoFocus>{cancelLabel}</Button>
            <Button variant={danger ? 'danger' : 'primary'} onClick={() => void confirm()} loading={busy}>{confirmLabel}</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
