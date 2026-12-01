import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { PASSWORD_MIN_LENGTH, type AuthProviders } from '@huddle/shared';
import { api, errMsg, tokenStore } from '../lib/api';
import { useAuth } from '../state/auth';
import { Brand } from '../components/Brand';

/** Sign-in extras: providers, the 2FA step, password reset, email confirmation. (signin: provider buttons and the OAuth return page live in SignInFlow.tsx.) */


let providersCache: Promise<AuthProviders> | null = null;
export function useProviders(): AuthProviders | null {
  const [p, setP] = useState<AuthProviders | null>(null);
  useEffect(() => {
    providersCache ??= api.authProviders().catch(() => ({ password: true, google: false, emailLink: true }));
    let live = true;
    providersCache.then((r) => live && setP(r));
    return () => {
      live = false;
    };
  }, []);
  return p;
}

/** Step two of sign-in: a code from the authenticator app, or a recovery code. */
export function TwoFactorStep({ pendingToken, onCancel, onSignedIn }: { pendingToken: string; onCancel: () => void; onSignedIn?: () => void }) {
  const { acceptToken } = useAuth();
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const r = await api.verifyTwoFactor({ pendingToken, code });
      if (tokenStore.get()) await api.signOut().catch(() => {});
      await acceptToken(r.token);
      onSignedIn?.();
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  }

  return (
    <form className="auth-card" onSubmit={submit}>
      <Brand />
      <h1>Two-factor authentication</h1>
      <p className="muted">
        {recovery ? 'Enter one of the recovery codes you saved when you turned on two-factor authentication.' : 'Open your authenticator app and enter the 6-digit code for Broken.'}
      </p>
      <label>
        {recovery ? 'Recovery code' : 'Code'}
        <input
          key={recovery ? 'r' : 'c'}
          autoFocus
          value={code}
          onChange={(e) => setCode(e.target.value)}
          inputMode={recovery ? 'text' : 'numeric'}
          autoComplete="one-time-code"
          placeholder={recovery ? 'xxxxx-xxxxx' : '123 456'}
          maxLength={recovery ? 20 : 8}
          required
          className="otp-input"
        />
      </label>
      {err && <div className="error-box">{err}</div>}
      <button className="btn primary block" disabled={busy || !code.trim()}>
        {busy ? 'Checking…' : 'Verify'}
      </button>
      <p className="muted center small">
        <button type="button" className="link" onClick={() => (setRecovery(!recovery), setCode(''), setErr(null))}>
          {recovery ? 'Use your authenticator app instead' : 'Lost your phone? Use a recovery code'}
        </button>
        {' · '}
        <button type="button" className="link" onClick={onCancel}>
          Start over
        </button>
      </p>
    </form>
  );
}

export function ForgotPasswordPage() {
  const loc = useLocation();
  const [email, setEmail] = useState(new URLSearchParams(loc.search).get('email') ?? '');
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      await api.requestPasswordReset({ email });
      setSent(true);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={submit}>
        <Brand />
        <h1>Reset your password</h1>
        {sent ? (
          <>
            <div className="ok-box">If an account exists for {email}, we’ve emailed it a link to choose a new password. The link works for 1 hour.</div>
            <p className="muted small">No email? Check your spam folder, or try again in a few minutes.</p>
          </>
        ) : (
          <>
            <p className="muted">Enter the email you sign in with and we’ll send you a link to choose a new password.</p>
            <label>
              Email
              <input type="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
            </label>
            {err && <div className="error-box">{err}</div>}
            <button className="btn primary block" disabled={busy}>
              {busy ? 'Sending…' : 'Send reset link'}
            </button>
          </>
        )}
        <p className="muted center">
          <Link to="/signin">Back to sign in</Link>
        </p>
      </form>
    </div>
  );
}

export function ResetPasswordPage() {
  const loc = useLocation();
  const token = new URLSearchParams(loc.search).get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (password !== confirm) return setErr('The two passwords don’t match');
    setBusy(true);
    try {
      await api.resetPassword({ token, password });
      setDone(true);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={submit}>
        <Brand />
        <h1>Choose a new password</h1>
        {done ? (
          <>
            <div className="ok-box">Your password was changed, and you were signed out everywhere. Sign in with your new password.</div>
            <Link className="btn primary block" to="/signin">
              Sign in
            </Link>
          </>
        ) : !token ? (
          <div className="error-box">This link is incomplete. Open the link from the email again, or ask for a new one.</div>
        ) : (
          <>
            <label>
              New password
              <input type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} required minLength={PASSWORD_MIN_LENGTH} autoComplete="new-password" />
              <span className="hint">At least {PASSWORD_MIN_LENGTH} characters</span>
            </label>
            <label>
              Confirm new password
              <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" />
            </label>
            {err && <div className="error-box">{err}</div>}
            <button className="btn primary block" disabled={busy}>
              {busy ? 'Saving…' : 'Set new password'}
            </button>
          </>
        )}
        {!done && (
          <p className="muted center">
            <Link to="/forgot-password">Ask for a new link</Link>
          </p>
        )}
      </form>
    </div>
  );
}

export function VerifyEmailPage() {
  const loc = useLocation();
  const { user, setUser } = useAuth();
  const token = new URLSearchParams(loc.search).get('token') ?? '';
  const [state, setState] = useState<{ ok: boolean; text: string } | null>(null);
  const once = useRef(false);

  useEffect(() => {
    if (once.current) return;
    once.current = true;
    if (!token) return setState({ ok: false, text: 'This link is incomplete. Open the link from the email again.' });
    api
      .verifyEmail({ token })
      .then((r) => {
        setState({ ok: true, text: `Thanks — ${r.email} is confirmed.` });
        if (user) api.me().then((m) => setUser(m.user)).catch(() => {});
      })
      .catch((e) => setState({ ok: false, text: errMsg(e) }));
  }, [token, user, setUser]);

  return (
    <div className="auth-page">
      <div className="auth-card">
        <Brand />
        <h1>Confirm your email</h1>
        {!state && <p className="muted">Confirming…</p>}
        {state && <div className={state.ok ? 'ok-box' : 'error-box'}>{state.text}</div>}
        {state && (
          <Link className="btn primary block" to={user ? '/' : '/signin'}>
            {user ? 'Continue to Broken' : 'Sign in'}
          </Link>
        )}
      </div>
    </div>
  );
}
