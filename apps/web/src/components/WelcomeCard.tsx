import { useState } from 'react';
import { useWorkspace } from '../state/workspace';

/** First-run card with the admin's welcome message. Dismissal is remembered per workspace. */
export function WelcomeCard() {
  const { wid, workspace, me } = useWorkspace();
  const key = `huddle.welcome.${wid}`;
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  });
  const msg = workspace.settings.welcomeMessage.trim();
  if (hidden || !msg) return null;
  return (
    <div className="welcome-card">
      <div>
        <b>👋 Welcome to {workspace.name}, {me.displayName.split(' ')[0]}!</b>
        <p>{msg}</p>
      </div>
      <button
        className="btn sm"
        onClick={() => {
          try {
            localStorage.setItem(key, '1');
          } catch {
            /* ignore */
          }
          setHidden(true);
        }}
      >
        Got it
      </button>
    </div>
  );
}
