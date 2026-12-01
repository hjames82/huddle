import { useCallback, useEffect, useState } from 'react';
import { Navigate, Outlet, useNavigate, useParams } from 'react-router-dom';
import { WorkspaceProvider, useWorkspace } from '../state/workspace';
import { PeopleProvider } from '../state/people';
import { useSocket } from '../state/socket';
import { NavPane } from '../components/shell/NavPane';
import { useTrackVisits } from '../components/shell/visits';
import { ShellHotkeys } from '../components/shell/Shortcuts';
import { lazyPage } from '../lib/lazyPage';
import { ShellProvider, useShell } from '../state/shell';
import { ThreadsProvider } from '../state/threads';
import { CommandsProvider } from '../state/commands';
import { EmojiProvider } from '../state/emoji';
import { VerifyEmailBanner, WorkspaceGate } from '../components/Security';
import { NotifyProvider, useNotify } from '../state/notify';
import { QuietHoursNotice } from '../components/actions/QuietHoursNotice';
import { WorkflowFormHost } from '../components/workflows/WorkflowForm';
import { GiphyProvider } from '../state/giphy';
import { InboxProvider } from '../state/inbox';
import { AnnouncementBanner } from '../components/AnnouncementBanner';
import { HuddleProvider } from '../state/huddles';
import { HuddleLayer } from '../components/huddles/HuddleCall';
import { ConnectionBanner } from '../components/polish/ConnectionBanner';
import { IncomingHuddle } from '../components/huddles/HuddleBits';
import { GlobalShortcuts } from '../components/chan/GlobalShortcuts';
import { Splash } from '../components/Brand';

// v2: the palette and the shortcuts list load when first opened (keeps the main bundle small).
const CommandPalette = lazyPage<{ mode: 'jump' | 'search'; onClose: () => void }>(() => import('../components/shell/CommandPalette'), 'CommandPalette');
const ShortcutsModal = lazyPage<{ onClose: () => void }>(() => import('../components/shell/ShortcutsModal'), 'ShortcutsModal');

export function WorkspaceLayout() {
  const { wid = '' } = useParams();
  const nav = useNavigate();
  return (
    <WorkspaceGate key={wid} wid={wid}>
    <WorkspaceProvider key={wid} wid={wid} fallback={<Splash label="Loading workspace…" />} onLost={() => nav('/workspaces', { replace: true })}>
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

  useEffect(() => {
    try {
      localStorage.setItem('huddle.lastWorkspace', wid);
    } catch {
      /* ignore */
    }
  }, [wid]);

  // Document title shows total unread mentions.
  const mentions = channels.reduce((n, c) => n + (c.muted ? 0 : c.mentionCount ?? 0), 0);
  useEffect(() => {
    document.title = mentions ? `(${mentions}) Broken` : 'Broken';
  }, [mentions]);

  return (
    <ShellProvider>
      <ShellFrame connected={connected} />
      <ShellOverlays />
      <GlobalShortcuts />
    </ShellProvider>
  );
}

/** The command palette (Cmd/Ctrl+K), the shortcuts list (Cmd/Ctrl+/) and their hotkeys. */
function ShellOverlays() {
  const { palette, openPalette, closePalette } = useShell();
  const { openPreferences } = useNotify();
  const [help, setHelp] = useState(false);
  const onShortcuts = useCallback(() => setHelp(true), []);
  const onPreferences = useCallback(() => openPreferences('appearance'), [openPreferences]);
  useTrackVisits();
  return (
    <>
      <ShellHotkeys onShortcuts={onShortcuts} onPalette={openPalette} onPreferences={onPreferences} />
      {palette && <CommandPalette key={palette} mode={palette} onClose={closePalette} />}
      {help && <ShortcutsModal onClose={() => setHelp(false)} />}
    </>
  );
}

/**
 * v2 shell: a light navigation pane, then the content. List pages (Today, Actions, Threads,
 * All unreads, Search) split the content into a list pane and the open conversation; a
 * conversation opened from the navigation gets the full width. Phones show one pane at a time.
 */
function ShellFrame({ connected }: { connected: boolean }) {
  const { drawerOpen, setDrawerOpen } = useShell();
  useEffect(() => {
    if (!drawerOpen) return;
    const f = (e: KeyboardEvent) => e.key === 'Escape' && setDrawerOpen(false);
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [drawerOpen, setDrawerOpen]);
  return (
    <div className={`app v2 ${drawerOpen ? 'drawer-open' : ''}`}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className="app-body">
        <NavPane />
        <main className="content" id="main" tabIndex={-1}>
          <ConnectionBanner connected={connected} />
          <AnnouncementBanner />
          <VerifyEmailBanner />
          <QuietHoursNotice />
          <Outlet />
          <WorkflowFormHost />
        </main>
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
