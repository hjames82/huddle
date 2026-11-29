import { useEffect, useState } from 'react';
import { Navigate, NavLink, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import type { WorkspaceSummary } from '@huddle/shared';
import { api } from '../lib/api';
import { WorkspaceProvider, useWorkspace } from '../state/workspace';
import { PeopleProvider } from '../state/people';
import { useSocket } from '../state/socket';
import { Sidebar } from '../components/Sidebar';
import { QuickSwitcher } from '../components/QuickSwitcher';
import { ThreadsProvider } from '../state/threads';
import { CommandsProvider } from '../state/commands';
import { EmojiProvider } from '../state/emoji';
import { VerifyEmailBanner, WorkspaceGate } from '../components/Security';
import { NotifyProvider } from '../state/notify';

export function WorkspaceLayout() {
  const { wid = '' } = useParams();
  const nav = useNavigate();
  return (
    <WorkspaceGate key={wid} wid={wid}>
    <WorkspaceProvider key={wid} wid={wid} fallback={<div className="splash">Loading workspace…</div>} onLost={() => nav('/workspaces', { replace: true })}>
      <EmojiProvider wid={wid}>
        <PeopleProvider>
          <CommandsProvider>
            <NotifyProvider>
              <Shell />
            </NotifyProvider>
          </CommandsProvider>
        </PeopleProvider>
      </EmojiProvider>
    </WorkspaceProvider>
    </WorkspaceGate>
  );
}

function Shell() {
  const { wid, workspace } = useWorkspace();
  return (
    <ThreadsProvider wid={wid} enabled={workspace.settings.features.threads}>
      <ShellInner />
    </ThreadsProvider>
  );
}

function ShellInner() {
  const { wid, channels } = useWorkspace();
  const { connected } = useSocket();
  const [switcher, setSwitcher] = useState(false);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const loc = useLocation();
  // On phones the sidebar is its own screen at /w/:wid; other routes show content.
  const atHome = /^\/w\/[^/]+\/?$/.test(loc.pathname);

  useEffect(() => {
    try {
      localStorage.setItem('huddle.lastWorkspace', wid);
    } catch {
      /* ignore */
    }
    api.listWorkspaces().then((r) => setWorkspaces(r.workspaces)).catch(() => {});
  }, [wid]);

  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSwitcher((s) => !s);
      }
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, []);

  // Document title shows total unread mentions.
  const mentions = channels.reduce((n, c) => n + (c.muted ? 0 : c.mentionCount ?? 0), 0);
  useEffect(() => {
    document.title = mentions ? `(${mentions}) Huddle` : 'Huddle';
  }, [mentions]);

  return (
    <div className={`app ${atHome ? 'at-home' : 'at-content'}`}>
      <aside className="rail" aria-label="Workspaces">
        {workspaces.map((w) => (
          <NavLink key={w.id} to={`/w/${w.id}`} className={() => `rail-ws ${w.id === wid ? 'active' : ''}`} title={w.name}>
            {w.iconUrl ? <img src={w.iconUrl} alt="" /> : w.name.slice(0, 2).toUpperCase()}
          </NavLink>
        ))}
        <NavLink to="/workspaces" className="rail-ws add" title="Add or join a workspace" aria-label="Add or join a workspace">
          ＋
        </NavLink>
      </aside>
      <Sidebar onOpenSwitcher={() => setSwitcher(true)} />
      <main className="content">
        {!connected && <div className="conn-banner">Reconnecting…</div>}
        <VerifyEmailBanner />
        <Outlet />
      </main>
      {switcher && <QuickSwitcher onClose={() => setSwitcher(false)} />}
    </div>
  );
}

/** /w/:wid — on desktop, open #general (or the first channel). */
export function WorkspaceHome() {
  const { wid, channels } = useWorkspace();
  const isPhone = typeof window !== 'undefined' && window.matchMedia('(max-width: 720px)').matches;
  if (isPhone) return null;
  const first = channels.find((c) => c.name === 'general' && c.kind === 'public') ?? channels.find((c) => c.kind === 'public' || c.kind === 'private') ?? channels[0];
  if (first) return <Navigate to={`/w/${wid}/c/${first.id}`} replace />;
  return (
    <div className="pane">
      <div className="empty">
        <div className="empty-icon">💬</div>
        <h3>You're not in any channels yet</h3>
        <p>Browse channels to find conversations, or start a direct message.</p>
        <NavLink className="btn primary" to={`/w/${wid}/browse`}>
          Browse channels
        </NavLink>
      </div>
    </div>
  );
}
