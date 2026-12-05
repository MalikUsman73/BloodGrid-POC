import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { validateEmail } from '../../auth/validation';
import { useApp } from '../../state/AppContext';
import { Alert, Button, describe, Field, TextInput } from '../../ui/kit';
import { AuthLayout } from './AuthLayout';

/** Asks for the account's email and sends a reset link. The answer is the same whether or not the address has an account. */
export function ForgotPassword() {
  const { auth, mode } = useApp();
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problem = validateEmail(email);
    setError(problem ?? undefined);
    if (problem) return;
    setBusy(true);
    try {
      await auth.requestPasswordReset(email);
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send the link. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout>
      <h1>Reset your password</h1>
      {sent ? (
        <>
          <Alert tone="ok" title="Check your email">
            If an account exists for {email.trim()}, a link to choose a new password is on its way. It can take a few minutes. Check the spam folder too.
          </Alert>
          <p className="auth-foot"><Link to="/login">Back to sign in</Link></p>
        </>
      ) : (
        <form onSubmit={(e) => void submit(e)} noValidate>
          <p className="lead">Enter the email you signed up with and we will send a link.</p>
          {mode === 'local' && (
            <div style={{ marginBottom: 18 }}>
              <Alert tone="info" title="Demo mode">Demo accounts live only in this browser and have no email. Sign in and use Account, Change password, or create a new account.</Alert>
            </div>
          )}
          <Field label="Email" htmlFor="email" error={error}>
            <TextInput id="email" type="email" autoComplete="email" inputMode="email" value={email} autoFocus onChange={(e) => setEmail(e.target.value)} {...describe('email', error)} />
          </Field>
          <div className="auth-form-actions">
            <Button type="submit" variant="primary" size="lg" block loading={busy}>Send reset link</Button>
          </div>
          <p className="auth-foot"><Link to="/login">Back to sign in</Link></p>
        </form>
      )}
    </AuthLayout>
  );
}
