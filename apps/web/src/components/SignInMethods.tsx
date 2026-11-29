import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { linkedMethods, SIGN_IN_METHOD_LABELS, type AccountSecurity, type LinkableProvider, type SignInMethod } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useAuth } from '../state/auth';
import { useProviders } from '../pages/AuthExtras';
import { AppleButton, GoogleSignInButton } from '../pages/SignInFlow';
import { Section, useAction } from './Security';
import { Icon, type IconName } from './ui/Icon';
import { useConfirm } from './ui/Confirm';
import { SsoButton } from './sso/SsoButton';

/** signin: Account & security → "Ways to sign in" (password, email link, Google, Apple), with link/unlink. */

const ICONS: Record<SignInMethod, IconName> = { password: 'key', email_link: 'mail', google: 'google', apple: 'lock', sso: 'shield' };

export function SignInMethodsSection({ s, reload }: { s: AccountSecurity; reload: () => void }) {
  const a = useAction();
  const ask = useConfirm();
  const [pending, setPending] = useState<{ action: 'link' | 'unlink'; provider: LinkableProvider } | null>(null);
  const [password, setPassword] = useState('');
  const rows = linkedMethods(s).filter((m) => m.available || m.linked);
  const pw = () => (s.hasPassword ? password : undefined);

  const link = (p: LinkableProvider) =>
    a.run(async () => {
      const r = await api.startLinkProvider(p, { platform: 'web', next: window.location.pathname + window.location.search, password: pw() });
      window.location.assign(r.url);
    });

  const unlink = async (p: LinkableProvider) => {
    const label = SIGN_IN_METHOD_LABELS[p];
    if (!s.hasPassword && !(await ask({ title: `Unlink ${label}?`, body: `You won’t be able to sign in with ${label} until you link it again. Devices signed in with it are signed out.`, confirmLabel: 'Unlink', danger: true })))
      return;
    const ok = await a.run(async () => (await api.unlinkProvider(p, { password: pw() }), reload()), `${label} unlinked. Devices signed in with it were signed out.`);
    if (ok) (setPending(null), setPassword(''));
  };

  const choose = (action: 'link' | 'unlink', provider: LinkableProvider) => {
    // With a password on the account, confirm it first (adding or removing a way in is sensitive).
    if (s.hasPassword) return setPending({ action, provider });
    return action === 'link' ? link(provider) : unlink(provider);
  };

  return (
    <Section title="Ways to sign in">
      <ul className="method-list">
        {rows.map((m) => {
          const provider = m.method === 'google' || m.method === 'apple' ? (m.method as LinkableProvider) : null;
          return (
            <li key={m.method}>
              <span className="session-icon" aria-hidden>
                {m.method === 'apple' ? <AppleGlyph /> : <Icon name={ICONS[m.method]} size={18} />}
              </span>
              <div className="grow">
                <b>{m.method === 'password' ? 'Password' : SIGN_IN_METHOD_LABELS[m.method]}</b>{' '}
                {m.linked ? <span className="tag accent">{m.method === 'email_link' ? 'On' : m.method === 'password' ? 'Set' : 'Linked'}</span> : <span className="tag">Not set up</span>}
                <div className="hint">
                  {m.method === 'password' && (m.linked ? 'Sign in with your email and password.' : 'Set a password above to use it.')}
                  {m.method === 'email_link' && `We email ${s.email} a one-time link and code.`}
                  {provider && (m.linked ? (m.detail ?? `Sign in with your ${SIGN_IN_METHOD_LABELS[provider]} account.`) : `Link your ${SIGN_IN_METHOD_LABELS[provider]} account to sign in with it.`)}
                  {!m.available && ' Not offered on this server right now.'}
                </div>
              </div>
              {provider && m.available && !m.linked && (
                <button className="btn sm" disabled={a.busy} onClick={() => choose('link', provider)}>
                  Link
                </button>
              )}
              {provider && m.linked && (
                <button className="btn sm danger-ghost" disabled={a.busy} onClick={() => choose('unlink', provider)}>
                  Unlink
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {pending && (
        <form
          className="form inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (pending.action === 'link') link(pending.provider);
            else unlink(pending.provider);
          }}
        >
          <label>
            Current password
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus required />
            <span className="hint">
              {pending.action === 'link'
                ? `Confirm it’s you, then sign in to ${SIGN_IN_METHOD_LABELS[pending.provider]} to link it.`
                : `Devices signed in with ${SIGN_IN_METHOD_LABELS[pending.provider]} will be signed out.`}
            </span>
          </label>
          <div className="row-actions">
            <button type="button" className="btn sm" onClick={() => (setPending(null), setPassword(''))}>
              Cancel
            </button>
            <button className={`btn sm ${pending.action === 'unlink' ? 'danger' : 'primary'}`} disabled={a.busy || !password}>
              {pending.action === 'link' ? `Continue to ${SIGN_IN_METHOD_LABELS[pending.provider]}` : `Unlink ${SIGN_IN_METHOD_LABELS[pending.provider]}`}
            </button>
          </div>
        </form>
      )}
      {a.msg}
    </Section>
  );
}

function AppleGlyph() {
  return (
    <svg width="15" height="18" viewBox="0 0 814 1000" aria-hidden fill="currentColor">
      <path d="M788.1 340.9c-5.8 4.5-108.2 62.2-108.2 190.5 0 148.4 130.3 200.9 134.2 202.2-.6 3.2-20.7 71.9-68.7 141.9-42.8 61.6-87.5 123.1-155.5 123.1s-85.5-39.5-164-39.5c-76.5 0-103.7 40.8-165.9 40.8s-105.6-57-155.5-127C46.7 790.7 0 663 0 541.8c0-194.4 126.4-297.5 250.8-297.5 66.1 0 121.2 43.4 162.7 43.4 39.5 0 101.1-46 176.3-46 28.5 0 130.9 2.6 198.3 99.2zm-234-181.5c31.1-36.9 53.1-88.1 53.1-139.3 0-7.1-.6-14.3-1.9-20.1-50.6 1.9-110.8 33.7-147.1 75.8-28.5 32.4-55.1 83.6-55.1 135.5 0 7.8 1.3 15.6 1.9 18.1 3.2.6 8.4 1.3 13.6 1.3 45.4 0 102.5-30.4 135.5-71.3z" />
    </svg>
  );
}

/** Workspace gate "Sign in another way": the methods this workspace accepts that the server offers. */
export function GateSignInOptions({ methods, wid }: { methods: SignInMethod[]; wid: string }) {
  const providers = useProviders();
  const { user, signOut } = useAuth();
  const nav = useNavigate();
  const [err, setErr] = useState<string | null>(null);
  const next = `/w/${wid}`;
  const viaEmail = methods.includes('password') || (methods.includes('email_link') && providers?.emailLink);
  return (
    <div className="provider-buttons">
      {methods.includes('sso') && <SsoButton href={api.ssoSignInUrl({ email: user?.email, workspaceId: wid, platform: 'web', next })} label="Sign in with SSO" />}
      {methods.includes('apple') && providers?.apple && <AppleButton href={api.appleSignInUrl({ platform: 'web', next })} />}
      {methods.includes('google') && providers?.google && <GoogleSignInButton href={api.googleSignInUrl({ platform: 'web', next })} label="Sign in with Google" />}
      {viaEmail && (
        <button
          className="btn block"
          onClick={() => {
            try {
              const email = user?.email ?? '';
              signOut();
              nav(`/signin?next=${encodeURIComponent(next)}&email=${encodeURIComponent(email)}`);
            } catch (e) {
              setErr(errMsg(e));
            }
          }}
        >
          <Icon name="mail" size={16} /> Sign in with {methods.includes('password') ? 'your email' : 'an email link'}
        </button>
      )}
      {err && <div className="error-box">{err}</div>}
    </div>
  );
}
