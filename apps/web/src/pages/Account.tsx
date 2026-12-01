import { Link } from 'react-router-dom';
import { useAuth } from '../state/auth';
import { Brand } from '../components/Brand';
import { SecurityPanel } from '../components/Security';

/**
 * /account: Account & security on its own page, so the website (/delete-account) and emails can link
 * straight to it. /account?delete=1 opens the Delete account dialog.
 */
export function AccountPage() {
  const { user, signOut } = useAuth();
  return (
    <div className="auth-page">
      <div className="auth-card wide account-page">
        <Brand />
        <h1>Account & security</h1>
        <p className="muted">
          Signed in as {user?.email} · <Link to="/workspaces">Your workspaces</Link> ·{' '}
          <button className="link" onClick={signOut}>
            Sign out
          </button>
        </p>
        <SecurityPanel />
      </div>
    </div>
  );
}
