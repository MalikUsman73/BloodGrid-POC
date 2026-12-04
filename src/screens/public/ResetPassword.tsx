import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { homeFor } from '../../auth/roles';
import { validatePassword } from '../../auth/validation';
import { useApp } from '../../state/AppContext';
import { useSession } from '../../state/Session';
import { Alert, Button, describe, Field, PasswordInput } from '../../ui/kit';
import { AuthLayout } from './AuthLayout';

/** The page a reset link opens. The link signs the person in for this one purpose; they choose a new password here. */
export function ResetPassword() {
  const { auth } = useApp();
  const { profile, loading } = useSession();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [errors, setErrors] = useState<{ password?: string; again?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const next = { password: validatePassword(password) ?? undefined, again: password === again ? undefined : 'The two passwords do not match.' };
    setErrors(next);
    if (next.password || next.again) return;
    setBusy(true);
    try {
      await auth.changePassword(password);
      navigate(profile ? homeFor(profile.role) : '/login', { replace: true });
    } catch (err) {
      setErrors({ form: err instanceof Error ? err.message : 'Could not change the password.' });
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <AuthLayout><p>Checking your link…</p></AuthLayout>;
  if (!profile) {
    return (
      <AuthLayout>
        <h1>This link has expired</h1>
        <Alert tone="warn" title="We could not sign you in from this link">Reset links work once and expire after an hour. Ask for a new one.</Alert>
        <p className="auth-foot"><Link to="/forgot-password">Send a new link</Link></p>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout>
      <h1>Choose a new password</h1>
      <form onSubmit={(e) => void submit(e)} noValidate>
        {errors.form && <div style={{ marginBottom: 18 }}><Alert tone="bad" title="Could not change it">{errors.form}</Alert></div>}
        <Field label="New password" htmlFor="password" error={errors.password} hint="At least 8 characters with a letter and a number.">
          <PasswordInput id="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} {...describe('password', errors.password)} />
        </Field>
        <Field label="Repeat the new password" htmlFor="again" error={errors.again}>
          <PasswordInput id="again" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} {...describe('again', errors.again)} />
        </Field>
        <div className="auth-form-actions">
          <Button type="submit" variant="primary" size="lg" block loading={busy}>Save new password</Button>
        </div>
      </form>
    </AuthLayout>
  );
}
