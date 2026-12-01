import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { PASSWORD_MIN_LENGTH, SIGN_IN_METHOD_LABELS, type AccessProblem, type AccountSecurity, type SessionInfo, type TwoFactorSetup as Setup } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { relLabel, fullLabel } from '../lib/time';
import { useAuth } from '../state/auth';
import { useSocketEvent } from '../state/socket';
import { Modal } from './Modal';
import type { AccountSecurity as SignInSecurity, SignInMethod } from '@huddle/shared';
import { lazyPage } from '../lib/lazyPage';
import { Brand } from './Brand';
import { Icon } from './ui/Icon';
import { ApiTokensSection } from './apps/ApiTokens';
import { ConnectedAppsSection } from './mcp/ConnectedApps';

// polish: sign-in method UI (and the provider buttons it pulls in) loads on demand.
const SignInMethodsSection = lazyPage<{ s: SignInSecurity; reload: () => void }>(() => import('./SignInMethods'), 'SignInMethodsSection');
const GateSignInOptions = lazyPage<{ methods: SignInMethod[]; wid: string }>(() => import('./SignInMethods'), 'GateSignInOptions');
// App Store 5.1.1(v) / Google Play: account deletion, loaded on demand.
const DeleteAccountSection = lazyPage<object>(() => import('./DeleteAccount'), 'DeleteAccountSection');

// ---------------------------------------------------------------- QR code

/** QR code drawn as SVG squares (no HTML injection). */
export function QrCode({ text, size = 176 }: { text: string; size?: number }) {
  // polish: the QR encoder loads on demand (only 2FA setup needs it).
  const [qr, setQr] = useState<{ n: number; path: string } | null>(null);
  useEffect(() => {
    let live = true;
    import('qrcode-generator').then(({ default: qrcode }) => {
      const q = qrcode(0, 'M');
      q.addData(text);
      q.make();
      const n = q.getModuleCount();
      let d = '';
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + 2} ${r + 2}h1v1h-1z`;
      if (live) setQr({ n, path: d });
    });
    return () => {
      live = false;
    };
  }, [text]);
  const n = qr?.n ?? 21;
  return (
    <svg className="qr" width={size} height={size} viewBox={`0 0 ${n + 4} ${n + 4}`} role="img" aria-label="QR code for your authenticator app" shapeRendering="crispEdges">
      <rect width={n + 4} height={n + 4} fill="#fff" />
      {qr ? <path d={qr.path} fill="#000" /> : null}
    </svg>
  );
}

// ---------------------------------------------------------------- account security state

export function useAccountSecurity() {
  const [security, setSecurity] = useState<AccountSecurity | null>(null);
  const reload = useCallback(() => api.accountSecurity().then((r) => setSecurity(r.security)).catch(() => {}), []);
  useEffect(() => {
    reload();
  }, [reload]);
  return { security, reload };
}

// ---------------------------------------------------------------- 2FA setup

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const text = codes.join('\n');
  const download = () => {
    const url = URL.createObjectURL(new Blob([`Broken recovery codes\nEach code works once.\n\n${text}\n`], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'huddle-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="stack">
      <div className="ok-box">Save these recovery codes somewhere safe. Each one signs you in once if you lose your phone.</div>
      <ul className="recovery-codes">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="row-actions">
        <button type="button" className="btn sm" onClick={() => navigator.clipboard?.writeText(text).then(() => setCopied(true))}>
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button type="button" className="btn sm" onClick={download}>
          Download
        </button>
        <div className="grow" />
        <button type="button" className="btn primary sm" onClick={onDone}>
          I’ve saved them
        </button>
      </div>
    </div>
  );
}

/** Turn on 2FA: scan, confirm a code, save recovery codes. */
export function TwoFactorSetup({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.startTwoFactorSetup().then(setSetup).catch((e) => setErr(errMsg(e)));
  }, []);

  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      setCodes((await api.enableTwoFactor({ code })).recoveryCodes);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  if (codes) return <RecoveryCodes codes={codes} onDone={onDone} />;
  return (
    <form className="tfa-setup" onSubmit={confirm}>
      <ol className="steps">
        <li>Install an authenticator app, like Google Authenticator, 1Password or Authy.</li>
        <li>Scan this QR code with it.</li>
      </ol>
      <div className="qr-wrap">
        {setup ? <QrCode text={setup.otpauthUrl} /> : <div className="qr placeholder" />}
        <div className="small">
          <button type="button" className="link" onClick={() => setShowKey(!showKey)}>
            Can’t scan it?
          </button>
          {showKey && setup && (
            <p className="muted">
              Enter this key in the app instead:
              <br />
              <code className="secret-key">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
            </p>
          )}
        </div>
      </div>
      <label>
        3. Enter the 6-digit code from the app
        <input className="otp-input" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" placeholder="123 456" maxLength={8} required />
      </label>
      {err && <div className="error-box">{err}</div>}
      <div className="row-actions">
        {onCancel && (
          <button type="button" className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
        <div className="grow" />
        <button className="btn primary" disabled={busy || !setup || !code.trim()}>
          {busy ? 'Checking…' : 'Turn on'}
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- the "Account & security" modal

export function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="sec-section">
      <div className="sec-head">
        <h3>{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function useAction() {
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, success?: string) => {
    setErr(null);
    setOk(null);
    setBusy(true);
    try {
      await fn();
      if (success) setOk(success);
      return true;
    } catch (e) {
      setErr(errMsg(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const msg = (
    <>
      {err && <div className="error-box">{err}</div>}
      {ok && <div className="ok-box">{ok}</div>}
    </>
  );
  return { run, busy, msg };
}

function EmailSection({ s, reload }: { s: AccountSecurity; reload: () => void }) {
  const [editing, setEditing] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const a = useAction();
  return (
    <Section title="Email address">
      <div className="setting-row">
        <div>
          <b>{s.email}</b> {s.emailVerified ? <span className="tag ok">Confirmed</span> : <span className="tag warn">Not confirmed</span>}
          {s.pendingEmail && <div className="hint">Waiting for you to confirm {s.pendingEmail} — check that inbox.</div>}
        </div>
        <div className="row-actions">
          {!s.emailVerified && (
            <button className="btn sm" disabled={a.busy} onClick={() => a.run(() => api.sendVerificationEmail(), `We sent a confirmation link to ${s.email}.`)}>
              Resend link
            </button>
          )}
          {!editing && (
            <button className="btn sm" onClick={() => setEditing(true)}>
              Change
            </button>
          )}
        </div>
      </div>
      {editing && (
        <form
          className="form inline-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await a.run(() => api.changeEmail({ email, password: s.hasPassword ? password : undefined }), `Check ${email} for a link to confirm the change. Until then you keep using ${s.email}.`)) {
              setEditing(false);
              setPassword('');
              reload();
            }
          }}
        >
          <label>
            New email
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" autoFocus />
          </label>
          {s.hasPassword && (
            <label>
              Current password
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
            </label>
          )}
          <div className="row-actions">
            <button type="button" className="btn ghost" onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button className="btn primary" disabled={a.busy}>
              Send confirmation
            </button>
          </div>
        </form>
      )}
      {a.msg}
    </Section>
  );
}

function PasswordSection({ s, reload }: { s: AccountSecurity; reload: () => void }) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const a = useAction();
  return (
    <Section title="Password">
      <div className="setting-row">
        <div>
          {s.hasPassword ? 'Changing your password signs you out on your other devices.' : 'You sign in without a password. Set one to sign in with your email and password too.'}
        </div>
        {!open && (
          <button className="btn sm" onClick={() => setOpen(true)}>
            {s.hasPassword ? 'Change password' : 'Set a password'}
          </button>
        )}
      </div>
      {open && (
        <form
          className="form inline-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await a.run(() => api.changePassword({ currentPassword: s.hasPassword ? current : undefined, newPassword: next }), 'Password saved. Your other devices were signed out.')) {
              setOpen(false);
              setCurrent('');
              setNext('');
              reload();
            }
          }}
        >
          {s.hasPassword && (
            <label>
              Current password
              <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} required autoComplete="current-password" autoFocus />
            </label>
          )}
          <label>
            New password
            <input type="password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={PASSWORD_MIN_LENGTH} autoComplete="new-password" />
            <span className="hint">At least {PASSWORD_MIN_LENGTH} characters</span>
          </label>
          <div className="row-actions">
            <button type="button" className="btn ghost" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button className="btn primary" disabled={a.busy}>
              Save password
            </button>
          </div>
        </form>
      )}
      {a.msg}
    </Section>
  );
}

function TwoFactorSection({ s, reload }: { s: AccountSecurity; reload: () => void }) {
  const [mode, setMode] = useState<'idle' | 'setup' | 'disable' | 'codes'>('idle');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const a = useAction();
  const reset = () => (setMode('idle'), setPassword(''), setCode(''));
  return (
    <Section title="Two-factor authentication" aside={s.twoFactorEnabled ? <span className="tag ok">On</span> : <span className="tag">Off</span>}>
      {codes ? (
        <RecoveryCodes codes={codes} onDone={() => (setCodes(null), reload())} />
      ) : mode === 'setup' ? (
        <TwoFactorSetup onDone={() => (reset(), reload())} onCancel={reset} />
      ) : mode === 'idle' ? (
        <div className="setting-row">
          <div>
            {s.twoFactorEnabled
              ? `Signing in asks for a code from your authenticator app. ${s.recoveryCodesLeft} recovery code${s.recoveryCodesLeft === 1 ? '' : 's'} left.`
              : 'Ask for a code from an authenticator app when you sign in, so a stolen password isn’t enough.'}
          </div>
          <div className="row-actions">
            {s.twoFactorEnabled ? (
              <>
                <button className="btn sm" onClick={() => setMode('codes')}>
                  New recovery codes
                </button>
                <button className="btn sm danger-ghost" onClick={() => setMode('disable')}>
                  Turn off
                </button>
              </>
            ) : (
              <button className="btn primary sm" onClick={() => setMode('setup')}>
                Set up
              </button>
            )}
          </div>
        </div>
      ) : (
        <form
          className="form inline-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (mode === 'disable') {
              if (await a.run(() => api.disableTwoFactor({ password: s.hasPassword ? password : undefined, code }), 'Two-factor authentication is off.')) (reset(), reload());
            } else {
              await a.run(async () => {
                setCodes((await api.regenerateRecoveryCodes({ code })).recoveryCodes);
                reset();
              });
            }
          }}
        >
          <p className="muted small">{mode === 'disable' ? 'Confirm it’s you to turn off two-factor authentication.' : 'Your old recovery codes stop working once you get new ones.'}</p>
          {mode === 'disable' && s.hasPassword && (
            <label>
              Password
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" autoFocus />
            </label>
          )}
          <label>
            Code from your authenticator app (or a recovery code)
            <input className="otp-input" value={code} onChange={(e) => setCode(e.target.value)} required autoComplete="one-time-code" maxLength={20} />
          </label>
          <div className="row-actions">
            <button type="button" className="btn ghost" onClick={reset}>
              Cancel
            </button>
            <button className={`btn ${mode === 'disable' ? 'danger' : 'primary'}`} disabled={a.busy}>
              {mode === 'disable' ? 'Turn off' : 'Get new codes'}
            </button>
          </div>
        </form>
      )}
      {a.msg}
    </Section>
  );
}

export function SessionsList() {
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const { signOut } = useAuth();
  const a = useAction();
  const load = useCallback(() => api.listSessions().then((r) => setSessions(r.sessions)).catch(() => {}), []);
  useEffect(() => {
    load();
  }, [load]);
  const others = sessions?.filter((s) => !s.current).length ?? 0;
  return (
    <Section
      title="Where you’re signed in"
      aside={
        others > 0 && (
          <button className="btn sm danger-ghost" disabled={a.busy} onClick={() => a.run(async () => (await api.revokeOtherSessions(), load()), 'Signed out of your other devices.')}>
            Sign out all other devices
          </button>
        )
      }
    >
      {!sessions ? (
        <p className="muted">Loading…</p>
      ) : (
        <ul className="session-list">
          {sessions.map((s) => (
            <li key={s.id}>
              <span className="session-icon" aria-hidden>
                <Icon name={/iOS|Android|app/i.test(s.label) ? 'mobile' : 'monitor'} size={20} />
              </span>
              <div className="grow">
                <b>{s.label}</b> {s.current && <span className="tag accent">This device</span>}
                <div className="hint" title={`Signed in ${fullLabel(s.createdAt)}`}>
                  {SIGN_IN_METHOD_LABELS[s.method]} · {s.ip || 'unknown IP'} · {s.current ? 'active now' : `last active ${relLabel(s.lastUsedAt)}`}
                </div>
              </div>
              {s.current ? (
                <button className="btn sm" onClick={() => signOut()}>
                  Sign out
                </button>
              ) : (
                <button className="btn sm" disabled={a.busy} onClick={() => a.run(async () => (await api.revokeSession(s.id), load()))}>
                  Sign out
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {a.msg}
    </Section>
  );
}

/** Email, password, ways to sign in, 2FA and sessions; in its own dialog and in Preferences. */
export function SecurityPanel() {
  const { security, reload } = useAccountSecurity();
  if (!security) return <p className="muted">Loading…</p>;
  return (
    <div className="security">
      <EmailSection s={security} reload={reload} />
      <PasswordSection s={security} reload={reload} />
      <SignInMethodsSection s={security} reload={reload} />
      <TwoFactorSection s={security} reload={reload} />
      <SessionsList />
      <ApiTokensSection />
      <ConnectedAppsSection />
      <DeleteAccountSection />
    </div>
  );
}

export function SecurityModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Account & security" onClose={onClose} wide>
      <SecurityPanel />
    </Modal>
  );
}

// ---------------------------------------------------------------- banner + workspace gate

/** "Confirm your email" reminder with a resend button. */
export function VerifyEmailBanner() {
  const { user } = useAuth();
  const [s, setS] = useState<AccountSecurity | null>(null);
  const [sent, setSent] = useState(false);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    api.accountSecurity().then((r) => setS(r.security)).catch(() => {});
  }, [user?.email]);
  if (!s || s.emailVerified || hidden) return null;
  return (
    <div className="verify-banner" role="status">
      <span>
        {sent ? `Sent! Check ${s.email} for the link.` : `Please confirm your email address (${s.email}).`}
      </span>
      {!sent && (
        <button className="btn sm" onClick={() => api.sendVerificationEmail().then(() => setSent(true)).catch(() => setSent(true))}>
          Resend link
        </button>
      )}
      <button className="icon-btn sm" aria-label="Dismiss" onClick={() => setHidden(true)}>
        <Icon name="close" />
      </button>
    </div>
  );
}

/**
 * Checks the workspace's security policies before loading it: members without 2FA set it up
 * here when it's required, and people signed in the wrong way are asked to switch.
 */
export function WorkspaceGate({ wid, children }: { wid: string; children: ReactNode }) {
  const { signOut } = useAuth();
  const [problem, setProblem] = useState<AccessProblem | null | undefined>(undefined);
  const check = useCallback(() => {
    api
      .workspaceAccess(wid)
      .then((r) => setProblem(r.problem))
      .catch(() => setProblem(null)); // let the workspace itself handle not-found etc.
  }, [wid]);
  useEffect(() => {
    setProblem(undefined);
    check();
  }, [check]);

  // platform: a workspace suspended while you're in it switches to the suspended screen at once.
  useSocketEvent('workspace.suspended', (p) => p.workspaceId === wid && check());
  // harden: an admin signed you out of this workspace (only this one).
  useSocketEvent('workspace.access_changed', (p) => p.workspaceId === wid && check());

  if (problem === undefined) return <div className="splash">Loading workspace…</div>;
  if (!problem) return <>{children}</>;
  if (problem.code === 'workspace_suspended') return <SuspendedWorkspace onRetry={check} />;
  return (
    <div className="auth-page">
      <div className="auth-card wide">
        <Brand />
        {problem.code === 'two_factor_setup_required' ? (
          <>
            <h1>Turn on two-factor authentication</h1>
            <p className="muted">{problem.message}</p>
            <TwoFactorSetup onDone={check} />
          </>
        ) : (
          <>
            <h1>{problem.code === 'session_ended' ? 'Sign in again' : 'Sign in another way'}</h1>
            <p className="muted">{problem.code === 'session_ended' ? problem.message : `${problem.message}.`}</p>
            <GateSignInOptions methods={problem.methods ?? []} wid={wid} />
            <button className="btn block" onClick={() => signOut()}>
              Sign out
            </button>
          </>
        )}
        <a className="btn ghost block" href="/workspaces">
          Back to your workspaces
        </a>
      </div>
    </div>
  );
}

/** platform: shown instead of a workspace a platform admin has suspended. */
function SuspendedWorkspace({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="auth-page">
      <div className="auth-card wide center">
        <Brand />
        <div className="suspended-icon" aria-hidden>
          <Icon name="lock" size={26} />
        </div>
        <h1>This workspace is suspended</h1>
        <p className="muted">The people who run this Broken server have paused it. Nothing has been deleted. Ask your workspace owner or the server’s administrators for details.</p>
        <button className="btn block" onClick={onRetry}>
          <Icon name="refresh" size={16} /> Check again
        </button>
        <a className="btn ghost block" href="/workspaces">
          Back to your workspaces
        </a>
      </div>
    </div>
  );
}
