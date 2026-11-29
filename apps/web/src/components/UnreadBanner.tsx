import { useEffect, useState } from 'react';
import { dayKey, timeLabel } from '../lib/time';

/**
 * "12 new messages since 9:41 AM · Jump · Mark as read". Shown while the "New" line is
 * scrolled out of view above; disappears for good once you've seen the line.
 */
export function UnreadBanner({
  count,
  since,
  onJump,
  onMarkRead,
}: {
  count: number;
  since: string;
  onJump: () => void;
  onMarkRead: () => void;
}) {
  const [seen, setSeen] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setSeen(false);
    setReady(false);
    // Give the history a moment to render so the banner doesn't flash when everything new fits on screen.
    const show = window.setTimeout(() => setReady(true), 600);
    const check = () => {
      const list = document.querySelector('.channel .msg-list');
      const line = document.getElementById('new-divider');
      if (!list || !line) return;
      const a = line.getBoundingClientRect();
      const b = list.getBoundingClientRect();
      if (a.bottom >= b.top && a.top <= b.bottom) setSeen(true);
    };
    const timer = window.setInterval(check, 300);
    check();
    return () => {
      window.clearTimeout(show);
      window.clearInterval(timer);
    };
  }, [since]);

  if (seen || !ready || count <= 0) return null;
  const today = dayKey(since) === dayKey(new Date().toISOString());
  const when = today ? timeLabel(since) : new Date(since).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <div className="unread-banner" role="status">
      <span>
        {count} new {count === 1 ? 'message' : 'messages'} since {when}
      </span>
      <span className="grow" />
      <button className="btn sm" onClick={onJump}>
        Jump to unread
      </button>
      <button className="btn ghost sm" onClick={onMarkRead} title="Mark as read (Esc)">
        Mark as read
      </button>
    </div>
  );
}
