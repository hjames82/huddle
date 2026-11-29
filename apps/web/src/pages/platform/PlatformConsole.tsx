import { useEffect, useState } from 'react';
import { Link, Navigate, NavLink, useParams } from 'react-router-dom';
import type { PlatformSession } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useAuth } from '../../state/auth';
import { BrandMark } from '../../components/Brand';
import { Icon, type IconName } from '../../components/ui/Icon';
import { TwoFactorSetup } from '../../components/Security';
import { PlatformOverview } from './Overview';
import { PlatformWorkspaces } from './Workspaces';
import { PlatformUsers } from './Users';
import { PlatformIntegrations } from './Integrations';
import { PlatformPoliciesPage } from './Policies';
import { PlatformAudit } from './Audit';

const SECTIONS: [string, string, IconName][] = [
  ['overview', 'Overview', 'chart'],
  ['workspaces', 'Workspaces', 'layers'],
  ['users', 'Users', 'users'],
  ['integrations', 'Integrations', 'apps'],
  ['policies', 'Platform policies', 'sliders'],
  ['audit', 'Audit log', 'scroll'],
];

/**
 * /platform: the console for the people who run this Huddle install. Its own frame (no workspace),
 * built from the same design system as workspace Admin. The server answers 404 to everyone else,
 * so this page just sends them home.
 */
export function PlatformConsole() {
  const { section = 'overview' } = useParams();
  const { user } = useAuth();
  const [session, setSession] = useState<PlatformSession | null | undefined>(undefined);
  const [err, setErr] = useState<string | null>(null);
  const check = () =>
    api
      .platformSession()
      .then(setSession)
      .catch((e) => (e?.status === 404 ? setSession(null) : setErr(errMsg(e))));
  useEffect(() => {
    document.title = 'Platform admin · Huddle';
    check();
    return () => {
      document.title = 'Huddle';
    };
  }, []);

  if (session === null) return <Navigate to="/" replace />;
  if (!SECTIONS.some(([k]) => k === section)) return <Navigate to="/platform" replace />;
  const title = SECTIONS.find(([k]) => k === section)![1];

  return (
    <div className="app platform">
      <header className="platform-top">
        <BrandMark size={26} />
        <span className="platform-top-title">Platform admin</span>
        <span className="platform-top-sub">Every workspace on this server</span>
        <div className="grow" />
        <Link to="/" className="btn sm on-frame">
          <Icon name="back" size={14} /> Back to Huddle
        </Link>
      </header>
      <div className="platform-body">
        <div className="panel">
          <div className="platform-panel">
            <div className="admin-layout">
              <nav className="admin-nav" aria-label="Platform sections">
                {SECTIONS.map(([k, l, i]) => (
                  <NavLink key={k} to={`/platform/${k}`} className={() => `admin-nav-item ${section === k ? 'on' : ''}`} aria-current={section === k ? 'page' : undefined}>
                    <Icon name={i} size={16} /> <span>{l}</span>
                  </NavLink>
                ))}
                <div className="platform-nav-foot">
                  Signed in as <b>{user?.email}</b>. Platform admins manage workspaces and accounts, but can’t read anyone’s messages.
                </div>
              </nav>
              <main className="page-body admin-body platform-content" id="main">
                <h2 className="admin-title">{title}</h2>
                {err && <div className="error-box">{err}</div>}
                {session === undefined && !err && <p className="muted">Loading…</p>}
                {session?.blocked && <TwoFactorRequired onDone={check} />}
                {session && !session.blocked && (
                  <>
                    {!session.twoFactorEnabled && (
                      <div className="platform-notice" role="note">
                        <Icon name="shield" size={16} />
                        <div className="grow">
                          <b>Turn on two-factor authentication.</b> Your account controls every workspace on this server. Set it up in Preferences → Security, or require it for
                          all platform admins in Platform policies.
                        </div>
                      </div>
                    )}
                    {section === 'overview' && <PlatformOverview />}
                    {section === 'workspaces' && <PlatformWorkspaces />}
                    {section === 'users' && <PlatformUsers />}
                    {section === 'integrations' && <PlatformIntegrations />}
                    {section === 'policies' && <PlatformPoliciesPage twoFactorEnabled={session.twoFactorEnabled} />}
                    {section === 'audit' && <PlatformAudit />}
                  </>
                )}
              </main>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function TwoFactorRequired({ onDone }: { onDone: () => void }) {
  return (
    <section className="card">
      <div className="integration-head">
        <span className="integration-icon">
          <Icon name="shield" size={18} />
        </span>
        <h3>Two-factor authentication is required</h3>
      </div>
      <p className="muted">This server requires platform admins to use two-factor authentication. Set it up to open the console.</p>
      <TwoFactorSetup onDone={onDone} />
    </section>
  );
}
