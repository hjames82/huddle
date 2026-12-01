import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useEffect, useState, type ReactNode } from 'react';
import { API_URL } from './lib/api';
import { lazyPage } from './lib/lazyPage';
import { isSitePath } from './lib/sitePaths';
import { AuthProvider, useAuth } from './state/auth';
import { SocketProvider } from './state/socket';
import { WorkspaceHome, WorkspaceLayout } from './pages/WorkspaceLayout';
import { ChannelView } from './pages/ChannelView';
import { DmsPage } from './pages/Dms';
import { TodayPage } from './pages/Today';
import { AppearanceProvider } from './state/appearance';
import { ToastProvider } from './components/ui/Toast';
import { TooltipLayer } from './components/ui/Tooltip';
import { ConfirmProvider } from './components/ui/Confirm';

// polish: heavy, rarely-first routes load on demand so the main bundle stays small.
// wave7: Activity / Browse / Saved (scale's paged lists) and All unreads (chan) too — keeps index < 500 kB.
const ActivityPage = lazyPage(() => import('./pages/Discover'), 'ActivityPage');
const BrowsePage = lazyPage(() => import('./pages/Discover'), 'BrowsePage');
const SavedPage = lazyPage(() => import('./pages/Discover'), 'SavedPage');
const AllUnreadsPage = lazyPage(() => import('./pages/AllUnreads'), 'AllUnreadsPage');
const AdminPage = lazyPage(() => import('./pages/admin/Admin'), 'AdminPage');
const PlatformConsole = lazyPage(() => import('./pages/platform/PlatformConsole'), 'PlatformConsole');
const AppsPage = lazyPage(() => import('./pages/apps/AppsHome'), 'AppsPage');
const AppSettingsPage = lazyPage(() => import('./pages/apps/AppSettings'), 'AppSettingsPage');
const OAuthAuthorizePage = lazyPage(() => import('./pages/apps/OAuthAuthorize'), 'OAuthAuthorizePage');
const DevelopersPage = lazyPage(() => import('./pages/apps/Developers'), 'DevelopersPage');
const McpAuthorizePage = lazyPage(() => import('./pages/apps/McpAuthorize'), 'McpAuthorizePage');
const CanvasPage = lazyPage(() => import('./pages/Collab'), 'CanvasPage');
const CollabLibraryPage = lazyPage(() => import('./pages/Collab'), 'CollabLibraryPage');
const ListPage = lazyPage(() => import('./pages/Collab'), 'ListPage');
const WorkflowsPage = lazyPage(() => import('./pages/workflows/WorkflowsHome'), 'WorkflowsPage');
const WorkflowBuilderPage = lazyPage(() => import('./pages/workflows/WorkflowBuilder'), 'WorkflowBuilderPage');
const SearchPage = lazyPage(() => import('./pages/Search'), 'SearchPage');
const DirectoryPage = lazyPage(() => import('./pages/Directory'), 'DirectoryPage');
const FilesPage = lazyPage(() => import('./pages/Files'), 'FilesPage');
const ThreadsPage = lazyPage(() => import('./pages/Threads'), 'ThreadsPage');
const DraftsPage = lazyPage(() => import('./pages/Later'), 'DraftsPage');
const RemindersPage = lazyPage(() => import('./pages/Later'), 'RemindersPage');
const ActionsPage = lazyPage(() => import('./pages/Actions'), 'ActionsPage');
const UnsubscribePage = lazyPage(() => import('./pages/Unsubscribe'), 'UnsubscribePage');
const AuthPage = lazyPage<any>(() => import('./pages/Auth'), 'AuthPage');
const InvitePage = lazyPage<any>(() => import('./pages/Auth'), 'InvitePage');
const WorkspacesPage = lazyPage<any>(() => import('./pages/Auth'), 'WorkspacesPage');
const ForgotPasswordPage = lazyPage<any>(() => import('./pages/AuthExtras'), 'ForgotPasswordPage');
const ResetPasswordPage = lazyPage<any>(() => import('./pages/AuthExtras'), 'ResetPasswordPage');
const VerifyEmailPage = lazyPage<any>(() => import('./pages/AuthExtras'), 'VerifyEmailPage');
const EmailLinkPage = lazyPage<any>(() => import('./pages/SignInFlow'), 'EmailLinkPage');
const OAuthCallbackPage = lazyPage<any>(() => import('./pages/SignInFlow'), 'OAuthCallbackPage');
const SignInPage = lazyPage<any>(() => import('./pages/SignInFlow'), 'SignInPage');
const AccountPage = lazyPage(() => import('./pages/Account'), 'AccountPage');

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <div className="splash">Loading…</div>;
  if (!user) return <Navigate to={`/signin?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  return <>{children}</>;
}

/**
 * "/" is the public website (deploy/Caddyfile and vite.config.ts serve it there), so the app only renders
 * it after a client-side navigation, or on a server that doesn't rewrite "/". Signed-in people go to their
 * last workspace; everyone else gets the website. /home/index.html is a real file on every setup, so this
 * can never loop back here.
 */
function Home() {
  const { user, loading } = useAuth();
  const signedOut = !loading && !user;
  useEffect(() => {
    if (signedOut) window.location.replace(`/home/index.html${window.location.search}${window.location.hash}`);
  }, [signedOut]);
  if (!user) return <div className="splash">Loading…</div>;
  return <LastWorkspace />;
}

/**
 * A website page (/pricing, /help, /checkout?…) reached inside the app, e.g. as `next` after signing in.
 * Loads the website's real file with the page to show, so it works (and can't loop) whatever the server
 * rewrites; the website puts the clean URL back in the address bar.
 */
function WebsitePage() {
  useEffect(() => {
    const to = window.location.pathname + window.location.search;
    window.location.replace(`/home/index.html?to=${encodeURIComponent(to)}${window.location.hash}`);
  }, []);
  return <div className="splash">Loading…</div>;
}

function Fallback() {
  const loc = useLocation();
  if (isSitePath(loc.pathname)) return <WebsitePage />;
  return (
    <RequireAuth>
      <LastWorkspace />
    </RequireAuth>
  );
}

/**
 * comingsoon: pages the Coming Soon gate leaves open (keep in step with @gated in deploy/Caddyfile). Caddy
 * checks every page load; this repeats the check for moves inside the app, so someone who signs in at
 * /signin (or is sent away from /platform) can't walk into the app without a pass. A closed gate reloads
 * the page, and the server answers with the Coming Soon page.
 */
const GATE_OPEN = /^\/(platform(\/.*)?|signin|auth\/.*|forgot-password|reset-password|verify-email|oauth\/mcp)$/;
let siteOpen = false;

function ComingSoonGuard({ children }: { children: ReactNode }) {
  const loc = useLocation();
  const exempt = GATE_OPEN.test(loc.pathname);
  const [open, setOpen] = useState(siteOpen);
  useEffect(() => {
    if (exempt || siteOpen) return;
    let live = true;
    const pass = () => {
      siteOpen = true;
      if (live) setOpen(true);
    };
    fetch(`${API_URL}/api/site-gate`, { credentials: 'same-origin', cache: 'no-store' }).then(
      (r) => (r.status === 503 ? window.location.replace(window.location.href) : pass()),
      pass, // a server without the gate (or a network blip) doesn't lock people out
    );
    return () => {
      live = false;
    };
  }, [exempt, loc.pathname]);
  if (!exempt && !open) return <div className="splash">Loading…</div>;
  return <>{children}</>;
}

function LastWorkspace() {
  let last: string | null = null;
  try {
    last = localStorage.getItem('huddle.lastWorkspace');
  } catch {
    /* ignore */
  }
  return <Navigate to={last ? `/w/${last}` : '/workspaces'} replace />;
}

export function App() {
  return (
    <AuthProvider>
      <AppearanceProvider>
      <ToastProvider>
      <ConfirmProvider>
      <SocketProvider>
        <BrowserRouter>
          <ComingSoonGuard>
            <Routes>
              <Route path="/signin" element={<SignInPage />} />
              <Route path="/signup" element={<AuthPage mode="signup" />} />
              <Route path="/invite/:token" element={<InvitePage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              <Route path="/reset-password" element={<ResetPasswordPage />} />
              <Route path="/verify-email" element={<VerifyEmailPage />} />
              <Route path="/auth/google" element={<OAuthCallbackPage provider="google" />} />
              <Route path="/auth/apple" element={<OAuthCallbackPage provider="apple" />} />
              <Route path="/auth/sso" element={<OAuthCallbackPage provider="sso" />} />
              <Route path="/auth/email" element={<EmailLinkPage />} />
              <Route path="/unsubscribe" element={<UnsubscribePage />} />
              <Route path="/developers" element={<DevelopersPage />} />
              <Route path="/oauth/authorize" element={<RequireAuth><OAuthAuthorizePage /></RequireAuth>} />
              <Route path="/oauth/mcp" element={<RequireAuth><McpAuthorizePage /></RequireAuth>} />
              <Route path="/workspaces" element={<RequireAuth><WorkspacesPage /></RequireAuth>} />
              <Route path="/account" element={<RequireAuth><AccountPage /></RequireAuth>} />
              <Route path="/platform" element={<RequireAuth><PlatformConsole /></RequireAuth>} />
              <Route path="/platform/:section" element={<RequireAuth><PlatformConsole /></RequireAuth>} />
              <Route path="/w/:wid" element={<RequireAuth><WorkspaceLayout /></RequireAuth>}>
                <Route index element={<WorkspaceHome />} />
                <Route path="c/:cid" element={<ChannelView />} />
                <Route path="c/:cid/m/:mid" element={<ChannelView />} />
                <Route path="today" element={<TodayPage />}>
                  <Route path="c/:cid" element={<ChannelView />} />
                  <Route path="c/:cid/m/:mid" element={<ChannelView />} />
                </Route>
                <Route path="unreads" element={<AllUnreadsPage />}>
                  <Route path="c/:cid" element={<ChannelView />} />
                  <Route path="c/:cid/m/:mid" element={<ChannelView />} />
                </Route>
                <Route path="threads" element={<ThreadsPage />}>
                  <Route path="c/:cid" element={<ChannelView />} />
                  <Route path="c/:cid/m/:mid" element={<ChannelView />} />
                </Route>
                <Route path="dms" element={<DmsPage />} />
                <Route path="actions" element={<ActionsPage />}>
                  <Route path="c/:cid" element={<ChannelView />} />
                  <Route path="c/:cid/m/:mid" element={<ChannelView />} />
                </Route>
                <Route path="activity" element={<ActivityPage />} />
                <Route path="saved" element={<SavedPage />} />
                <Route path="drafts" element={<DraftsPage />} />
                <Route path="reminders" element={<RemindersPage />} />
                <Route path="search" element={<SearchPage />}>
                  <Route path="c/:cid" element={<ChannelView />} />
                  <Route path="c/:cid/m/:mid" element={<ChannelView />} />
                </Route>
                <Route path="people" element={<DirectoryPage />} />
                <Route path="people/:tab" element={<DirectoryPage />} />
                <Route path="files" element={<FilesPage />} />
                <Route path="canvases" element={<CollabLibraryPage />} />
                <Route path="canvas/:id" element={<CanvasPage />} />
                <Route path="list/:id" element={<ListPage />} />
                <Route path="browse" element={<BrowsePage />} />
                <Route path="admin" element={<AdminPage />} />
                <Route path="admin/:tab" element={<AdminPage />} />
                <Route path="apps" element={<AppsPage />} />
                <Route path="apps/:appId" element={<AppSettingsPage />} />
                <Route path="apps/:appId/:section" element={<AppSettingsPage />} />
                <Route path="workflows" element={<WorkflowsPage />} />
                <Route path="workflows/:workflowId" element={<WorkflowBuilderPage />} />
                <Route path="workflows/:workflowId/:tab" element={<WorkflowBuilderPage />} />
              </Route>
              <Route path="/" element={<Home />} />
              <Route path="*" element={<Fallback />} />
            </Routes>
          </ComingSoonGuard>
        </BrowserRouter>
        <TooltipLayer />
      </SocketProvider>
      </ConfirmProvider>
      </ToastProvider>
      </AppearanceProvider>
    </AuthProvider>
  );
}
