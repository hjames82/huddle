import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { isSignupClosedError, type Workspace, type WorkspaceSummary } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useAuth } from '../state/auth';
import { TwoFactorStep, useProviders } from './AuthExtras';
import { ProviderButtons } from './SignInFlow';
import { Brand } from '../components/Brand';
import { Icon } from '../components/ui/Icon';
import { AnnouncementBanner } from '../components/AnnouncementBanner';


export function AuthPage({ mode }: { mode: 'signin' | 'signup' }) {
  const { user, signIn, signUp } = useAuth();
  const loc = useLocation();
  const next = new URLSearchParams(loc.search).get('next') || '/workspaces';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(new URLSearchParams(loc.search).get('error'));
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [closed, setClosed] = useState(false); // comingsoon: sign-ups are invite-only right now
  const providers = useProviders();
  if (user) return <Navigate to={next} replace />;
  if (pending)
    return (
      <div className="auth-page">
        <TwoFactorStep pendingToken={pending} onCancel={() => (setPending(null), setPassword(''))} />
      </div>
    );

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setClosed(false);
    setBusy(true);
    try {
      if (mode === 'signin') {
        const r = await signIn(email, password);
        if (r) setPending(r.pendingToken);
      } else await signUp(email, password, name, /^\/invite\/([A-Za-z0-9_-]+)/.exec(next)?.[1]);
    } catch (e) {
      setErr(errMsg(e));
      setClosed(isSignupClosedError(e));
    } finally {
      setBusy(false);
    }
  }

  const other = mode === 'signin' ? '/signup' : '/signin';
  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={submit}>
        <Brand />
        <h1>{mode === 'signin' ? 'Welcome back' : 'Create your account'}</h1>
        <p className="muted">{mode === 'signin' ? 'Sign in to pick up where you left off.' : 'Team chat that stays out of your way.'}</p>
        {mode === 'signup' && (
          <label>
            Your name
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoComplete="name" />
          </label>
        )}
        <label>
          Email
          <input type="email" autoFocus={mode === 'signin'} value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </label>
        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={mode === 'signup' ? 8 : undefined}
            autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
          />
          {mode === 'signup' && <span className="hint">At least 8 characters</span>}
          {mode === 'signin' && (
            <Link className="hint forgot-link" to={`/forgot-password${email ? `?email=${encodeURIComponent(email)}` : ''}`}>
              Forgot your password?
            </Link>
          )}
        </label>
        {err && closed ? (
          <div className="hint-box signup-closed" role="alert">
            <Icon name="mail" size={18} />
            <span>
              <b>Invite only for now.</b> {err} Already have an account? <Link to={`/signin${loc.search}`}>Sign in</Link>.
            </span>
          </div>
        ) : (
          err && <div className="error-box">{err}</div>
        )}
        <button type="submit" className="btn primary block" disabled={busy}>
          {busy ? 'One moment…' : mode === 'signin' ? 'Sign in with email' : 'Create account'}
        </button>
        <ProviderButtons providers={providers} next={next} mode={mode} />
        {mode === 'signup' && providers?.emailLink && (
          <p className="hint center">
            Rather not have a password? <Link to={`/signin${loc.search}`}>Sign up with an email link</Link> instead.
          </p>
        )}
        <p className="muted center">
          {mode === 'signin' ? 'New here? ' : 'Already have an account? '}
          <Link to={`${other}${loc.search}`}>{mode === 'signin' ? 'Create an account' : 'Sign in'}</Link>
        </p>
      </form>
    </div>
  );
}

export function InvitePage() {
  const { token = '' } = useParams();
  const { user } = useAuth();
  const nav = useNavigate();
  const [info, setInfo] = useState<{ workspace: Pick<Workspace, 'id' | 'name' | 'iconUrl'>; role: string; email: string | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .previewInvite(token)
      .then(setInfo)
      .catch((e) => setErr(errMsg(e)));
  }, [token]);

  async function accept() {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.acceptInvite(token);
      nav(`/w/${r.workspace.id}`);
    } catch (e: any) {
      if (e?.code === 'already_member' && info) nav(`/w/${info.workspace.id}`);
      else setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const next = encodeURIComponent(`/invite/${token}`);
  return (
    <div className="auth-page">
      <div className="auth-card">
        <Brand />
        {!info && !err && <p className="muted">Checking your invite…</p>}
        {info && (
          <>
            <div className="ws-tile big">{info.workspace.name.slice(0, 2).toUpperCase()}</div>
            <h1>Join {info.workspace.name}</h1>
            <p className="muted">
              You've been invited as {info.role === 'guest' ? 'a guest' : `a${info.role === 'admin' ? 'n' : ''} ${info.role}`}
              {info.email ? ` (${info.email})` : ''}.
            </p>
            {user ? (
              <>
                <p className="small">
                  Signed in as <b>{user.email}</b>
                </p>
                <button className="btn primary block" onClick={accept} disabled={busy}>
                  Accept invite
                </button>
              </>
            ) : (
              <div className="stack">
                <Link className="btn primary block" to={`/signup?next=${next}`}>
                  Create an account to join
                </Link>
                <Link className="btn block" to={`/signin?next=${next}`}>
                  I already have an account
                </Link>
              </div>
            )}
          </>
        )}
        {err && <div className="error-box">{err}</div>}
        {err && (
          <Link className="btn block" to="/">
            Go home
          </Link>
        )}
      </div>
    </div>
  );
}

export function WorkspacesPage() {
  const { user, signOut } = useAuth();
  const nav = useNavigate();
  const [mine, setMine] = useState<WorkspaceSummary[] | null>(null);
  const [joinable, setJoinable] = useState<Workspace[]>([]);
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [canCreate, setCanCreate] = useState(true); // platform: "who can create workspaces"

  useEffect(() => {
    api.platformInfo().then((r) => setCanCreate(r.canCreateWorkspaces)).catch(() => {});
    api.listWorkspaces().then((r) => setMine(r.workspaces)).catch((e) => setErr(errMsg(e)));
    api.joinableWorkspaces().then((r) => setJoinable(r.workspaces)).catch(() => {});
  }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    try {
      const r = await api.createWorkspace({ name });
      nav(`/w/${r.workspace.id}`);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-announcement">
        <AnnouncementBanner />
      </div>
      <div className="auth-card wide">
        <Brand />
        <h1>Your workspaces</h1>
        <p className="muted">
          Signed in as {user?.email} ·{' '}
          <button className="link" onClick={signOut}>
            Sign out
          </button>
        </p>
        {mine === null ? (
          <p className="muted">Loading…</p>
        ) : (
          <ul className="ws-list">
            {mine.map((w) => (
              <li key={w.id}>
                <Link to={`/w/${w.id}`}>
                  <span className="ws-tile">{w.name.slice(0, 2).toUpperCase()}</span>
                  <span className="grow">
                    <b>{w.name}</b>
                    <span className="muted small"> · {w.role}</span>
                  </span>
                  {w.suspended && <span className="tag warn">Suspended</span>}
                  <Icon name="chevronRight" />
                </Link>
              </li>
            ))}
            {joinable.map((w) => (
              <li key={w.id}>
                <button
                  onClick={async () => {
                    try {
                      const r = await api.joinWorkspace(w.id);
                      nav(`/w/${r.workspace.id}`);
                    } catch (e) {
                      setErr(errMsg(e));
                    }
                  }}
                >
                  <span className="ws-tile">{w.name.slice(0, 2).toUpperCase()}</span>
                  <span className="grow">
                    <b>{w.name}</b>
                    <span className="muted small"> · your email domain can join</span>
                  </span>
                  <span className="btn sm primary">Join</span>
                </button>
              </li>
            ))}
            {mine.length === 0 && joinable.length === 0 && <li className="muted pad">You're not in any workspaces yet. Create one below, or ask a teammate for an invite link.</li>}
          </ul>
        )}
        {!canCreate ? (
          <p className="hint">Only the people who run this server can create new workspaces. Ask one of them, or a teammate for an invite link.</p>
        ) : creating || mine?.length === 0 ? (
          <form className="form" onSubmit={create}>
            <label>
              Workspace name
              <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Acme Inc" required maxLength={80} />
            </label>
            <p className="hint">We'll set up #general and #random for you. You can change everything later.</p>
            <button className="btn primary block" disabled={!name.trim()}>
              Create workspace
            </button>
          </form>
        ) : (
          <button className="btn block" onClick={() => setCreating(true)}>
            <Icon name="plus" /> Create a new workspace
          </button>
        )}
        {err && <div className="error-box">{err}</div>}
        {user?.isPlatformAdmin && (
          <Link className="btn ghost block" to="/platform">
            <Icon name="shield" size={16} /> Platform admin
          </Link>
        )}
      </div>
    </div>
  );
}
