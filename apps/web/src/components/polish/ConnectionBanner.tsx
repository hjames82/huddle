import { useEffect, useState } from 'react';
import { useOutboxAutoRetry, useOutboxCount } from '../../state/outbox';
import { Icon } from '../ui/Icon';

function useOnline() {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

/**
 * polish: one banner for connection trouble — the browser is offline, or the realtime connection
 * dropped (shown after a short grace period so a quick reconnect doesn't flash). Also retries
 * messages that failed because of the network once the browser is back online.
 */
export function ConnectionBanner({ connected }: { connected: boolean }) {
  useOutboxAutoRetry();
  const online = useOnline();
  const { failed } = useOutboxCount();
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (connected) return setLate(false);
    const t = window.setTimeout(() => setLate(true), 2500);
    return () => window.clearTimeout(t);
  }, [connected]);

  if (!online)
    return (
      <div className="conn-banner offline" role="status" aria-live="polite">
        <Icon name="warning" size={14} />
        <span>
          <b>You’re offline.</b> Messages you send are kept and sent when you’re back online.
        </span>
      </div>
    );
  if (!connected && late)
    return (
      <div className="conn-banner" role="status" aria-live="polite">
        <Icon name="refresh" size={14} /> Reconnecting…
      </div>
    );
  if (failed > 0)
    return (
      <div className="conn-banner failed" role="status" aria-live="polite">
        <Icon name="warning" size={14} /> {failed === 1 ? '1 message wasn’t sent.' : `${failed} messages weren’t sent.`} Look for “Not sent” to retry.
      </div>
    );
  return null;
}
