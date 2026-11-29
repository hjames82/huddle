import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { PASSWORD_MIN_LENGTH, type AuthProviders } from '@huddle/shared';
import { api, errMsg, tokenStore } from '../lib/api';
import { useAuth } from '../state/auth';

/** Sign-in extras: Google button, the 2FA step, password reset, email confirmation, OAuth return. */

function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark">◆</span> Huddle
    </div>
  );
}

let providersCache: Promise<AuthProviders> | null = null;
export function useProviders(): AuthProviders | null {
  const [p, setP] = useState<AuthProviders | null>(null);
  useEffect(() => {
    providersCache ??= api.authProviders().catch(() => ({ password: true, google: false }));
    let live = true;
    providersCache.then((r) => live && setP(r));
    return () => {
      live = false;
    };
  }, []);
  return p;
}

/** "Continue with Google" — only rendered when the server has Google configured. */
export function GoogleButton({ next, label = 'Continue with Google' }: { next?: string; label?: string }) {
  const providers = useProviders();
  if (!providers?.google) return null;
  return (
    <>
      <a className="btn block google-btn" href={api.googleSignInUrl({ platform: 'web', next })}>
        <GoogleMark /> {label}
      </a>
      <div className="or-line">
        <span>or</span>
      </div>
    </>
  );
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.3l7.9 6.1C12.4 13.7 17.7 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.8c4.3-4 6.9-9.9 6.9-17.2z" />
      <path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.6 10.7l7.9-6.1z" />
      <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.8c-2.1 1.4-4.8 2.3-8.5 2.3-6.3 0-11.6-4.2-13.5-10l-7.9 6.1C6.6 42.6 14.6 48 24 48z" />
    </svg>
  );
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
        {recovery ? 'Enter one of the recovery codes you saved when you turned on two-factor authentication.' : 'Open your authenticator app and enter the 6-digit code for Huddle.'}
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
            {user ? 'Continue to Huddle' : 'Sign in'}
          </Link>
        )}
      </div>
    </div>
  );
}

/** Google redirects back here (via the server) with a one-time code to trade for a session. */
export function GoogleCallbackPage() {
  const loc = useLocation();
  const nav = useNavigate();
  const { user, acceptToken } = useAuth();
  const params = new URLSearchParams(loc.search);
  const code = params.get('code');
  const nextRaw = params.get('next');
  const next = nextRaw && nextRaw.startsWith('/') && !nextRaw.startsWith('//') ? nextRaw : '/workspaces';
  const [err, setErr] = useState<string | null>(params.get('error'));
  const [pending, setPending] = useState<string | null>(null);
  const [done, setDone] = useState(!code);
  const once = useRef(false);

  useEffect(() => {
    if (once.current || !code || err) return;
    once.current = true;
    api
      .exchangeLoginCode({ code })
      .then(async (r) => {
        if (r.twoFactorRequired) return setPending(r.pendingToken);
        // Switching accounts or sign-in method: end the previous session on this browser.
        if (tokenStore.get()) await api.signOut().catch(() => {});
        await acceptToken(r.token);
        setDone(true);
      })
      .catch((e) => setErr(errMsg(e)));
  }, [code, err, acceptToken]);

  if (user && done && !err) return <Navigate to={next} replace />;
  if (pending)
    return (
      <div className="auth-page">
        <TwoFactorStep pendingToken={pending} onCancel={() => nav('/signin', { replace: true })} onSignedIn={() => setDone(true)} />
      </div>
    );
  return (
    <div className="auth-page">
      <div className="auth-card">
        <Brand />
        <h1>Signing you in…</h1>
        {err ? (
          <>
            <div className="error-box">{err}</div>
            <Link className="btn block" to="/signin">
              Back to sign in
            </Link>
          </>
        ) : (
          <p className="muted">One moment.</p>
        )}
      </div>
    </div>
  );
}
