import { useEffect, useState } from 'react';
import { Navigate, Outlet, useNavigate, useParams } from 'react-router-dom';
import type { WorkspaceSummary } from '@huddle/shared';
import { api } from '../lib/api';
import { WorkspaceProvider, useWorkspace } from '../state/workspace';
import { PeopleProvider } from '../state/people';
import { useSocket } from '../state/socket';
import { Sidebar } from '../components/Sidebar';
import { Rail } from '../components/shell/Rail';
import { TopBar } from '../components/shell/TopBar';
import { ShellProvider, useShell } from '../state/shell';
import { Icon } from '../components/ui/Icon';
import { QuickSwitcher } from '../components/QuickSwitcher';
import { ThreadsProvider } from '../state/threads';
import { CommandsProvider } from '../state/commands';
import { EmojiProvider } from '../state/emoji';
import { VerifyEmailBanner, WorkspaceGate } from '../components/Security';
import { NotifyProvider } from '../state/notify';
import { QuietHoursNotice } from '../components/actions/QuietHoursNotice';
import { WorkflowFormHost } from '../components/workflows/WorkflowForm';
import { GiphyProvider } from '../state/giphy';
import { InboxProvider } from '../state/inbox';
import { AnnouncementBanner } from '../components/AnnouncementBanner';
import { HuddleProvider } from '../state/huddles';
import { HuddleLayer } from '../components/huddles/HuddleCall';
import { IncomingHuddle } from '../components/huddles/HuddleBits';
import { GlobalShortcuts } from '../components/chan/GlobalShortcuts';

export function WorkspaceLayout() {
  const { wid = '' } = useParams();
  const nav = useNavigate();
  return (
    <WorkspaceGate key={wid} wid={wid}>
    <WorkspaceProvider key={wid} wid={wid} fallback={<div className="splash">Loading workspace…</div>} onLost={() => nav('/workspaces', { replace: true })}>
      <EmojiProvider wid={wid}>
        <GiphyProvider wid={wid}>
        <PeopleProvider>
          <CommandsProvider>
            <NotifyProvider>
              <Shell />
            </NotifyProvider>
          </CommandsProvider>
        </PeopleProvider>
        </GiphyProvider>
      </EmojiProvider>
    </WorkspaceProvider>
    </WorkspaceGate>
  );
}

function Shell() {
  const { wid, workspace } = useWorkspace();
  return (
    <ThreadsProvider wid={wid} enabled={workspace.settings.features.threads}>
      <InboxProvider>
        <HuddleProvider>
          <ShellInner />
        </HuddleProvider>
      </InboxProvider>
    </ThreadsProvider>
  );
}

function ShellInner() {
  const { wid, channels } = useWorkspace();
  const { connected } = useSocket();
  const [switcher, setSwitcher] = useState(false);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);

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
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'k') {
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
    <ShellProvider>
      <ShellFrame workspaces={workspaces} connected={connected} />
      {switcher && <QuickSwitcher onClose={() => setSwitcher(false)} />}
      <GlobalShortcuts />
    </ShellProvider>
  );
}

function ShellFrame({ workspaces, connected }: { workspaces: WorkspaceSummary[]; connected: boolean }) {
  const { drawerOpen, setDrawerOpen } = useShell();
  useEffect(() => {
    if (!drawerOpen) return;
    const f = (e: KeyboardEvent) => e.key === 'Escape' && setDrawerOpen(false);
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [drawerOpen, setDrawerOpen]);
  return (
    <div className={`app ${drawerOpen ? 'drawer-open' : ''}`}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <TopBar />
      <div className="app-body">
        <div className="drawer-scrim" aria-hidden onClick={() => setDrawerOpen(false)} />
        <div className="nav-cluster">
          <Rail workspaces={workspaces} />
          <Sidebar />
        </div>
        <div className="panel">
          <main className="content" id="main" tabIndex={-1}>
            {!connected && (
              <div className="conn-banner" role="status">
                <Icon name="refresh" size={14} /> Reconnecting…
              </div>
            )}
            <AnnouncementBanner />
            <VerifyEmailBanner />
            <QuietHoursNotice />
            <Outlet />
            <WorkflowFormHost />
          </main>
        </div>
      </div>
      <HuddleLayer />
      <IncomingHuddle />
    </div>
  );
}

/** /w/:wid — open Today (everything waiting for you). */
export function WorkspaceHome() {
  const { wid } = useWorkspace();
  return <Navigate to={`/w/${wid}/today`} replace />;
}
