import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { homeFor, ROLE_LABEL } from '../../auth/roles';
import { AuthError, type Role } from '../../auth/types';
import { validateEmail } from '../../auth/validation';
import { DEMO_ADMIN, DEMO_BANK, DEMO_REVIEWER } from '../../auth/localAuth';
import { useApp } from '../../state/AppContext';
import { useSession } from '../../state/Session';
import { Alert, Button, describe, Field, PasswordInput, TextInput } from '../../ui/kit';
import { AuthLayout } from './AuthLayout';

const ROLES: Role[] = ['donor', 'recipient', 'reviewer', 'admin', 'blood_bank'];

export function Login() {
  const { profile, loading, signIn, signOut } = useSession();
  const { mode } = useApp();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const role: Role = ROLES.includes(params.get('role') as Role) ? (params.get('role') as Role) : 'donor';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!loading && profile && !busy) return <Navigate to={homeFor(profile.role)} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    const next = { email: validateEmail(email) ?? undefined, password: password ? undefined : 'Enter your password.' };
    setErrors(next);
    setFormError(null);
    if (next.email || next.password) return;
    setBusy(true);
    try {
      const p = await signIn(email, password);
      if (p.role !== role) {
        await signOut();
        throw new AuthError(
          'wrong-role',
          `This is a ${ROLE_LABEL[p.role].toLowerCase()} account. Use the ${ROLE_LABEL[p.role]} tab to sign in.`,
        );
      }
      setBusy(false);
      navigate(homeFor(p.role), { replace: true });
    } catch (err) {
      setBusy(false);
      setFormError(err instanceof Error ? err.message : 'Could not sign in.');
    }
  }

  return (
    <AuthLayout>
      <h1>Sign in</h1>
      <p className="lead">Choose how you use BloodGrid, then enter your details.</p>

      <div className="auth-tabs" role="tablist" aria-label="Account type">
        {ROLES.map((r) => (
          <button
            key={r}
            role="tab"
            type="button"
            aria-selected={role === r}
            onClick={() => {
              setParams({ role: r }, { replace: true });
              setFormError(null);
            }}
          >
            {ROLE_LABEL[r]}
          </button>
        ))}
      </div>

      {(
        <form onSubmit={(e) => void submit(e)} noValidate>
          {formError && (
            <div style={{ marginBottom: 18 }}>
              <Alert tone="bad" title="Could not sign in">{formError}</Alert>
            </div>
          )}
          <Field label="Email" htmlFor="email" error={errors.email}>
            <TextInput
              id="email" type="email" autoComplete="email" inputMode="email" value={email} autoFocus
              onChange={(e) => setEmail(e.target.value)} {...describe('email', errors.email)}
            />
          </Field>
          <Field label="Password" htmlFor="password" error={errors.password}>
            <PasswordInput
              id="password" autoComplete="current-password" value={password}
              onChange={(e) => setPassword(e.target.value)} {...describe('password', errors.password)}
            />
          </Field>
          {role === 'blood_bank' && (
            <div style={{ marginBottom: 18 }}>
              <Alert tone="info" title="Blood bank accounts are set up by an administrator">
                {mode === 'local'
                  ? `Demo blood bank: ${DEMO_BANK.email} with password ${DEMO_BANK.password}.`
                  : 'Ask your BloodGrid administrator to assign your account to your blood bank, then sign in here.'}
              </Alert>
            </div>
          )}
          {role === 'reviewer' && (
            <Alert tone="info" title="Reviewers review held requests">
              {mode === 'local'
                ? `Demo reviewer: ${DEMO_REVIEWER.email} with password ${DEMO_REVIEWER.password}.`
                : 'Reviewer accounts are set up by the project owner. Ask for one to be added.'}
            </Alert>
          )}
          {role === 'admin' && (
            <Alert tone="info" title="Administrators run BloodGrid">
              {mode === 'local'
                ? `Demo admin: ${DEMO_ADMIN.email} with password ${DEMO_ADMIN.password}.`
                : 'Admin accounts are set up by the project owner in the database. Ask for one to be added.'}
            </Alert>
          )}
          <div className="auth-form-actions">
            <Button type="submit" variant="primary" size="lg" block loading={busy}>Sign in as {ROLE_LABEL[role].toLowerCase()}</Button>
          </div>
        </form>
      )}

      <p className="auth-foot">
        <Link to="/forgot-password">Forgot your password?</Link>
        <br />
        New to BloodGrid? <Link to={`/signup?role=${role === 'blood_bank' || role === 'reviewer' || role === 'admin' ? 'donor' : role}`}>Create an account</Link>
      </p>
    </AuthLayout>
  );
}
