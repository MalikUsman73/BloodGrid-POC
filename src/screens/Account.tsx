import { useState, type FormEvent } from 'react';
import { validatePassword } from '../auth/validation';
import { useApp } from '../state/AppContext';
import { useSession } from '../state/Session';
import { Alert, Button, describe, Field, PageHeader, PasswordInput, TextInput } from '../ui/kit';
import { useToast } from '../ui/Toast';

/** Save a JSON document to the person's device. */
function download(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** Password, a copy of your data, and closing the account. Staff accounts are closed by an administrator, so they only see the first two. */
export function Account() {
  const { auth, repo } = useApp();
  const { profile, signOut } = useSession();
  const toast = useToast();

  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [errors, setErrors] = useState<{ password?: string; again?: string; form?: string }>({});
  const [saving, setSaving] = useState(false);

  const [exporting, setExporting] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);

  const canClose = profile?.role === 'donor' || profile?.role === 'recipient';

  async function savePassword(e: FormEvent) {
    e.preventDefault();
    const next = { password: validatePassword(password) ?? undefined, again: password === again ? undefined : 'The two passwords do not match.' };
    setErrors(next);
    if (next.password || next.again) return;
    setSaving(true);
    try {
      await auth.changePassword(password);
      setPassword('');
      setAgain('');
      toast.success('Password changed.');
    } catch (err) {
      setErrors({ form: err instanceof Error ? err.message : 'Could not change the password.' });
    } finally {
      setSaving(false);
    }
  }

  async function exportData() {
    setExporting(true);
    try {
      download('bloodgrid-my-data.json', await repo.exportMyData());
      toast.success('Your data was downloaded.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not export your data.');
    } finally {
      setExporting(false);
    }
  }

  async function closeAccount() {
    setClosing(true);
    setCloseError(null);
    try {
      await repo.closeMyAccount();
      await signOut();
    } catch (err) {
      setCloseError(err instanceof Error ? err.message : 'Could not close the account.');
      setClosing(false);
    }
  }

  return (
    <>
      <PageHeader title="Account" subtitle={profile ? `${profile.fullName} · ${profile.email}` : undefined} />

      <section className="card" style={{ padding: 24, marginBottom: 20 }}>
        <h2 style={{ marginTop: 0 }}>Change password</h2>
        <form onSubmit={(e) => void savePassword(e)} noValidate style={{ maxWidth: 420 }}>
          {errors.form && <div style={{ marginBottom: 18 }}><Alert tone="bad" title="Could not change it">{errors.form}</Alert></div>}
          <Field label="New password" htmlFor="new-password" error={errors.password} hint="At least 8 characters with a letter and a number.">
            <PasswordInput id="new-password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} {...describe('new-password', errors.password)} />
          </Field>
          <Field label="Repeat the new password" htmlFor="new-password-again" error={errors.again}>
            <PasswordInput id="new-password-again" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} {...describe('new-password-again', errors.again)} />
          </Field>
          <Button type="submit" variant="primary" loading={saving}>Save new password</Button>
        </form>
      </section>

      <section className="card" style={{ padding: 24, marginBottom: 20 }}>
        <h2 style={{ marginTop: 0 }}>Download my data</h2>
        <p>Get a copy of what BloodGrid holds about you: your account, donor details, patients, requests, messages and notifications, as one file.</p>
        <Button onClick={() => void exportData()} loading={exporting}>Download my data</Button>
      </section>

      {canClose && (
        <section className="card" style={{ padding: 24 }}>
          <h2 style={{ marginTop: 0 }}>Close my account</h2>
          <Alert tone="warn" title="This cannot be undone">
            Your open requests are cancelled, a donor profile leaves the pool, your messages and notifications are deleted, and patient names are removed. You are signed out and cannot sign in again.
          </Alert>
          <div style={{ maxWidth: 420, marginTop: 18 }}>
            {closeError && <div style={{ marginBottom: 18 }}><Alert tone="bad" title="Could not close it">{closeError}</Alert></div>}
            <Field label="Type CLOSE to confirm" htmlFor="close-confirm">
              <TextInput id="close-confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
            </Field>
            <Button variant="danger" disabled={confirm !== 'CLOSE'} loading={closing} onClick={() => void closeAccount()}>Close my account</Button>
          </div>
        </section>
      )}
    </>
  );
}
