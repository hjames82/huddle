import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { EMAIL_SIGNIN_TTL_MINUTES, type AuthProviders, type LoginResult, type SsoDiscovery } from '@huddle/shared';
import { api, errMsg, tokenStore } from '../lib/api';
import { useAuth } from '../state/auth';
import { Brand } from '../components/Brand';
import { Button } from '../components/ui/Button';
import { Icon } from '../components/ui/Icon';
import { TwoFactorStep, useProviders } from './AuthExtras';
import { SsoButton } from '../components/sso/SsoButton';

/**
 * signin: the sign-in page (email first, then password or "email me a link"), the provider
 * buttons (Apple, Google), the emailed-link landing page and the OAuth return page.
 */

const sameSite = (n: string | null | undefined, fallback = '/workspaces') => (n && n.startsWith('/') && !n.startsWith('//') && !n.includes('\\') ? n : fallback);
const inviteFrom = (next: string) => /^\/invite\/([A-Za-z0-9_-]+)/.exec(next)?.[1];

// ---------------------------------------------------------------- provider buttons

/** Apple's logo for the Sign in with Apple button (Human Interface Guidelines: logo + title, black or white). */
function AppleLogo() {
  return (
    <svg width="16" height="19" viewBox="0 0 814 1000" aria-hidden fill="currentColor">
      <path d="M788.1 340.9c-5.8 4.5-108.2 62.2-108.2 190.5 0 148.4 130.3 200.9 134.2 202.2-.6 3.2-20.7 71.9-68.7 141.9-42.8 61.6-87.5 123.1-155.5 123.1s-85.5-39.5-164-39.5c-76.5 0-103.7 40.8-165.9 40.8s-105.6-57-155.5-127C46.7 790.7 0 663 0 541.8c0-194.4 126.4-297.5 250.8-297.5 66.1 0 121.2 43.4 162.7 43.4 39.5 0 101.1-46 176.3-46 28.5 0 130.9 2.6 198.3 99.2zm-234-181.5c31.1-36.9 53.1-88.1 53.1-139.3 0-7.1-.6-14.3-1.9-20.1-50.6 1.9-110.8 33.7-147.1 75.8-28.5 32.4-55.1 83.6-55.1 135.5 0 7.8 1.3 15.6 1.9 18.1 3.2.6 8.4 1.3 13.6 1.3 45.4 0 102.5-30.4 135.5-71.3z" />
    </svg>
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

/** "Sign in with Apple" / "Continue with Apple" — black in light mode, white in dark mode (per Apple's HIG). */
export function AppleButton({ href, onClick, label = 'Sign in with Apple' }: { href?: string; onClick?: () => void; label?: string }) {
  const content = (
    <>
      <AppleLogo />
      <span>{label}</span>
    </>
  );
  return href ? (
    <a className="btn block apple-btn" href={href}>
      {content}
    </a>
  ) : (
    <button type="button" className="btn block apple-btn" onClick={onClick}>
      {content}
    </button>
  );
}

export function GoogleSignInButton({ href, onClick, label = 'Continue with Google' }: { href?: string; onClick?: () => void; label?: string }) {
  const content = (
    <>
      <GoogleMark />
      <span>{label}</span>
    </>
  );
  return href ? (
    <a className="btn block google-btn" href={href}>
      {content}
    </a>
  ) : (
    <button type="button" className="btn block google-btn" onClick={onClick}>
      {content}
    </button>
  );
}

/** Divider + Apple and Google buttons, each only when the server offers it. */
export function ProviderButtons({ providers, next, mode = 'signin' }: { providers: AuthProviders | null; next: string; mode?: 'signin' | 'signup' }) {
  if (!providers?.apple && !providers?.google) return null;
  const inviteToken = inviteFrom(next);
  return (
    <>
      <div className="or-line">
        <span>or</span>
      </div>
      <div className="provider-buttons">
        {providers.apple && (
          <AppleButton
            href={api.appleSignInUrl({ platform: 'web', next, inviteToken })}
            label={mode === 'signup' ? 'Continue with Apple' : 'Sign in with Apple'}
          />
        )}
        {providers.google && <GoogleSignInButton href={api.googleSignInUrl({ platform: 'web', next })} label={mode === 'signup' ? 'Continue with Google' : 'Sign in with Google'} />}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- first sign-in: your name

export function NameStep({ onDone }: { onDone: () => void }) {
  const { user, setUser } = useAuth();
  const [name, setName] = useState(user?.displayName ?? '');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (user && !name) setName(user.displayName);
  }, [user]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <form
      className="auth-card"
      onSubmit={async (e) => {
        e.preventDefault();
        setErr(null);
        setBusy(true);
        try {
          const r = await api.updateMe({ displayName: name.trim() });
          setUser(r.user);
          onDone();
        } catch (e2) {
          setErr(errMsg(e2));
          setBusy(false);
        }
      }}
    >
      <Brand />
      <h1>Welcome to Broken</h1>
      <p className="muted">Your account is ready. What should your teammates call you?</p>
      <label>
        Your name
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoComplete="name" placeholder="Ada Lovelace" />
      </label>
      {err && <div className="error-box">{err}</div>}
      <button className="btn primary block" disabled={busy || !name.trim()}>
        {busy ? 'Saving…' : 'Continue'}
      </button>
    </form>
  );
}

/** After a successful sign-in result: 2FA step, name step, or straight on. */
function useFinish(next: string) {
  const { acceptToken } = useAuth();
  const [pending, setPending] = useState<string | null>(null);
  const [askName, setAskName] = useState(false);
  const [done, setDone] = useState(false);
  const finish = async (r: LoginResult) => {
    if (r.twoFactorRequired) return setPending(r.pendingToken);
    if (tokenStore.get()) await api.signOut().catch(() => {});
    await acceptToken(r.token);
    if (r.newAccount) setAskName(true);
    else setDone(true);
  };
  const view = pending ? (
    <div className="auth-page">
      <TwoFactorStep pendingToken={pending} onCancel={() => setPending(null)} onSignedIn={() => (setPending(null), setDone(true))} />
    </div>
  ) : askName ? (
    <div className="auth-page">
      <NameStep onDone={() => (setAskName(false), setDone(true))} />
    </div>
  ) : null;
  return { finish, view, done: done ? <Navigate to={next} replace /> : null };
}

// ---------------------------------------------------------------- the sign-in page

type Step = 'email' | 'choose' | 'sent' | 'sso';

export function SignInPage() {
  const { user, signIn } = useAuth();
  const loc = useLocation();
  const params = new URLSearchParams(loc.search);
  const next = sameSite(params.get('next'));
  const providers = useProviders();
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState(params.get('email') ?? '');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [err, setErr] = useState<string | null>(params.get('error'));
  const [busy, setBusy] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [sso, setSso] = useState<SsoDiscovery | null>(null); // sso: the email's domain signs in with SSO
  const f = useFinish(next);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (step !== 'sent') return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [step]);
  useEffect(() => {
    if (step === 'choose') passwordRef.current?.focus();
  }, [step]);

  if (f.view) return f.view;
  if (f.done) return f.done;
  if (user) return <Navigate to={next} replace />;

  const passwordOn = providers?.password !== false;
  const linkOn = !!providers?.emailLink;

  const run = async (fn: () => Promise<void>) => {
    setErr(null);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const sendLinkNow = async () => {
    await api.requestEmailSignIn({ email: email.trim(), platform: 'web', next, inviteToken: inviteFrom(next) });
    setStep('sent');
    setCode('');
    setResendAt(Date.now() + 30_000);
  };
  const sendLink = () => run(sendLinkNow);

  const onContinue = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    run(async () => {
      // sso: a verified company domain offers (or requires) its identity provider.
      const found = (await api.ssoDiscover(email.trim()).catch(() => null))?.sso ?? null;
      setSso(found);
      if (found && found.enforcement !== 'optional') return setStep('sso');
      if (!found && !passwordOn && linkOn) return void (await sendLinkNow());
      setStep('choose');
    });
  };
  // sso: without an explicit destination, land in the workspace whose SSO this is.
  const ssoHref = api.ssoSignInUrl({ email: email.trim(), platform: 'web', next: params.get('next') || !sso ? next : `/w/${sso.workspaceId}` });

  const onPassword = (e: React.FormEvent) => {
    e.preventDefault();
    run(async () => {
      const r = await signIn(email.trim(), password);
      if (r) await f.finish({ twoFactorRequired: true, pendingToken: r.pendingToken });
    });
  };

  const onCode = (e: React.FormEvent) => {
    e.preventDefault();
    run(async () => f.finish(await api.verifyEmailSignIn({ email: email.trim(), code })));
  };

  const changeEmail = (
    <div className="auth-email-chip">
      <Icon name="mail" size={16} />
      <span className="grow">{email}</span>
      <button type="button" className="link" onClick={() => (setStep('email'), setPassword(''), setErr(null))}>
        Change
      </button>
    </div>
  );

  return (
    <div className="auth-page">
      <div className="auth-card">
        <Brand />
        {step === 'email' && (
          <form className="auth-step" onSubmit={onContinue}>
            <h1>Sign in to Broken</h1>
            <p className="muted">Pick up where your team left off.</p>
            <label>
              Email
              <input type="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" placeholder="you@company.com" />
            </label>
            {err && <div className="error-box" role="alert">{err}</div>}
            <Button type="submit" variant="primary" block disabled={busy || !email.trim()}>
              {busy ? 'One moment…' : 'Continue'}
            </Button>
            <ProviderButtons providers={providers} next={next} />
          </form>
        )}

        {step === 'sso' && sso && (
          <div className="auth-step">
            <h1>Sign in with SSO</h1>
            {changeEmail}
            <div className="auth-sso-note">
              <Icon name="shield" size={16} />
              <span>
                <b>{sso.workspaceName}</b> signs in with your company’s identity provider.
              </span>
            </div>
            {err && <div className="error-box" role="alert">{err}</div>}
            <SsoButton href={ssoHref} />
            {sso.enforcement === 'members' && (
              <button type="button" className="link hint center" onClick={() => (setErr(null), setStep('choose'))}>
                Workspace owner? Sign in another way
              </button>
            )}
          </div>
        )}

        {step === 'choose' && (
          <div className="auth-step">
            <h1>Welcome back</h1>
            {changeEmail}
            {sso && (
              <>
                <SsoButton href={ssoHref} label={`Continue with ${sso.workspaceName} SSO`} />
                {(passwordOn || linkOn) && (
                  <div className="or-line">
                    <span>or</span>
                  </div>
                )}
              </>
            )}
            {passwordOn && (
              <form className="auth-step" onSubmit={onPassword}>
                <label>
                  Password
                  <input ref={passwordRef} type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
                  <Link className="hint forgot-link" to={`/forgot-password?email=${encodeURIComponent(email)}`}>
                    Forgot your password?
                  </Link>
                </label>
                {err && <div className="error-box" role="alert">{err}</div>}
                <Button type="submit" variant="primary" block disabled={busy || !password}>
                  {busy ? 'Signing in…' : 'Sign in'}
                </Button>
              </form>
            )}
            {passwordOn && linkOn && (
              <div className="or-line">
                <span>or</span>
              </div>
            )}
            {linkOn && (
              <>
                <Button block icon="mail" onClick={sendLink} disabled={busy}>
                  Email me a sign-in link
                </Button>
                <p className="hint center">We’ll send a link and a 6-digit code — no password needed.</p>
              </>
            )}
            {!passwordOn && err && <div className="error-box" role="alert">{err}</div>}
          </div>
        )}

        {step === 'sent' && (
          <form className="auth-step" onSubmit={onCode}>
            <div className="auth-sent-icon" aria-hidden>
              <Icon name="mail" size={24} />
            </div>
            <h1>Check your email</h1>
            <p className="muted">
              If <b>{email}</b> can sign in here, we just sent it a sign-in link and a 6-digit code. They work once, for {EMAIL_SIGNIN_TTL_MINUTES} minutes.
            </p>
            <label>
              Sign-in code
              <input
                className="otp-input"
                autoFocus
                value={code}
                onChange={(e) => setCode(e.target.value)}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123 456"
                maxLength={8}
                required
              />
            </label>
            {err && <div className="error-box" role="alert">{err}</div>}
            <Button type="submit" variant="primary" block disabled={busy || code.replace(/\D/g, '').length < 6}>
              {busy ? 'Checking…' : 'Sign in'}
            </Button>
            <p className="muted center small">
              No email? Check spam, or{' '}
              <button type="button" className="link" disabled={busy || now < resendAt} onClick={sendLink}>
                {now < resendAt ? `send again in ${Math.ceil((resendAt - now) / 1000)}s` : 'send a new code'}
              </button>
              {' · '}
              <button type="button" className="link" onClick={() => (setStep('email'), setErr(null))}>
                use a different email
              </button>
            </p>
          </form>
        )}

        <p className="muted center">
          New here? <Link to={`/signup${loc.search}`}>Create an account</Link>
        </p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- /auth/email?token=…

const isPhone = () => /iPhone|iPad|Android/i.test(navigator.userAgent);

/**
 * Landing page for the emailed link. It asks for one click before using the token, so link
 * scanners that open every URL in an email can't spend it.
 */
export function EmailLinkPage() {
  const loc = useLocation();
  const token = new URLSearchParams(loc.search).get('token') ?? '';
  const [err, setErr] = useState<string | null>(token ? null : 'This link is incomplete. Open the link from the email again.');
  const [busy, setBusy] = useState(false);
  const [next, setNext] = useState('/workspaces');
  const f = useFinish(next);
  if (f.view) return f.view;
  if (f.done) return f.done;

  const go = async () => {
    setErr(null);
    setBusy(true);
    try {
      const r = await api.verifyEmailSignIn({ token });
      setNext(sameSite(r.next));
      await f.finish(r);
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-card">
        <Brand />
        <div className="auth-sent-icon" aria-hidden>
          <Icon name="key" size={24} />
        </div>
        <h1>Sign in to Broken</h1>
        <p className="muted">You opened a one-time sign-in link. Continue to sign in on this device.</p>
        {err && <div className="error-box" role="alert">{err}</div>}
        {token && (
          <Button variant="primary" block onClick={go} disabled={busy}>
            {busy ? 'Signing in…' : 'Continue to Broken'}
          </Button>
        )}
        {token && isPhone() && (
          <a className="btn block" href={`huddle://auth/email?token=${encodeURIComponent(token)}`}>
            <Icon name="mobile" size={16} /> Open in the Broken app
          </a>
        )}
        <Link className="btn ghost block" to="/signin">
          Back to sign in
        </Link>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- /auth/google, /auth/apple

/** The server's OAuth callback sends the browser here with a one-time code (or ?linked=…, or ?error=…). */
export function OAuthCallbackPage({ provider }: { provider: 'google' | 'apple' | 'sso' }) {
  const loc = useLocation();
  const nav = useNavigate();
  const { user } = useAuth();
  const params = new URLSearchParams(loc.search);
  const code = params.get('code');
  const linked = params.get('linked');
  const next = sameSite(params.get('next'));
  const [err, setErr] = useState<string | null>(params.get('error'));
  const f = useFinish(next);
  const once = useRef(false);
  const label = provider === 'apple' ? 'Apple' : provider === 'sso' ? 'Single sign-on' : 'Google';

  useEffect(() => {
    if (once.current || !code || err) return;
    once.current = true;
    api
      .exchangeLoginCode({ code })
      .then(f.finish)
      .catch((e) => setErr(errMsg(e)));
  }, [code, err]); // eslint-disable-line react-hooks/exhaustive-deps

  if (f.view) return f.view;
  if (f.done) return f.done;
  return (
    <div className="auth-page">
      <div className="auth-card">
        <Brand />
        {linked && !err ? (
          <>
            <div className="auth-sent-icon ok" aria-hidden>
              <Icon name="checkCircle" size={24} />
            </div>
            <h1>{label} is linked</h1>
            <p className="muted">You can now sign in to Broken with your {label} account too.</p>
            <Button variant="primary" block onClick={() => nav(user ? next : '/signin', { replace: true })}>
              Continue
            </Button>
          </>
        ) : (
          <>
            <h1>{err ? `${label} sign-in didn’t finish` : 'Signing you in…'}</h1>
            {err ? (
              <>
                <div className="error-box" role="alert">{err}</div>
                <Link className="btn block" to={user ? next : '/signin'}>
                  {user ? 'Back to Broken' : 'Back to sign in'}
                </Link>
              </>
            ) : (
              <p className="muted">One moment.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
