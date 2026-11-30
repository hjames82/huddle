import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { AuthProvider, useAuth } from './state/auth';
import { SocketProvider } from './state/socket';
import { AuthPage, InvitePage, WorkspacesPage } from './pages/Auth';
import { ForgotPasswordPage, ResetPasswordPage, VerifyEmailPage } from './pages/AuthExtras';
import { EmailLinkPage, OAuthCallbackPage, SignInPage } from './pages/SignInFlow';
import { WorkspaceHome, WorkspaceLayout } from './pages/WorkspaceLayout';
import { ChannelView } from './pages/ChannelView';
import { ActivityPage, BrowsePage, SavedPage } from './pages/Discover';
import { SearchPage } from './pages/Search';
import { DirectoryPage } from './pages/Directory';
import { FilesPage } from './pages/Files';
import { AdminPage } from './pages/admin/Admin';
import { ThreadsPage } from './pages/Threads';
import { DraftsPage, RemindersPage } from './pages/Later';
import { UnsubscribePage } from './pages/Unsubscribe';
import { DmsPage } from './pages/Dms';
import { ActionsPage } from './pages/Actions';
import { TodayPage } from './pages/Today';
import { AllUnreadsPage } from './pages/AllUnreads';
import { AppearanceProvider } from './state/appearance';
import { ToastProvider } from './components/ui/Toast';
import { TooltipLayer } from './components/ui/Tooltip';
import { ConfirmProvider } from './components/ui/Confirm';
import { PlatformConsole } from './pages/platform/PlatformConsole';
import { AppsPage } from './pages/apps/AppsHome';
import { AppSettingsPage } from './pages/apps/AppSettings';
import { OAuthAuthorizePage } from './pages/apps/OAuthAuthorize';
import { DevelopersPage } from './pages/apps/Developers';
import { CanvasPage, CollabLibraryPage, ListPage } from './pages/Collab';
import { McpAuthorizePage } from './pages/apps/McpAuthorize';
import { WorkflowsPage } from './pages/workflows/WorkflowsHome';
import { WorkflowBuilderPage } from './pages/workflows/WorkflowBuilder';

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <div className="splash">Loading…</div>;
  if (!user) return <Navigate to={`/signin?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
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
            <Route path="/platform" element={<RequireAuth><PlatformConsole /></RequireAuth>} />
            <Route path="/platform/:section" element={<RequireAuth><PlatformConsole /></RequireAuth>} />
            <Route path="/w/:wid" element={<RequireAuth><WorkspaceLayout /></RequireAuth>}>
              <Route index element={<WorkspaceHome />} />
              <Route path="c/:cid" element={<ChannelView />} />
              <Route path="c/:cid/m/:mid" element={<ChannelView />} />
              <Route path="today" element={<TodayPage />} />
              <Route path="unreads" element={<AllUnreadsPage />} />
              <Route path="threads" element={<ThreadsPage />} />
              <Route path="dms" element={<DmsPage />} />
              <Route path="actions" element={<ActionsPage />} />
              <Route path="activity" element={<ActivityPage />} />
              <Route path="saved" element={<SavedPage />} />
              <Route path="drafts" element={<DraftsPage />} />
              <Route path="reminders" element={<RemindersPage />} />
              <Route path="search" element={<SearchPage />} />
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
            <Route path="*" element={<RequireAuth><LastWorkspace /></RequireAuth>} />
          </Routes>
        </BrowserRouter>
        <TooltipLayer />
      </SocketProvider>
      </ConfirmProvider>
      </ToastProvider>
      </AppearanceProvider>
    </AuthProvider>
  );
}
