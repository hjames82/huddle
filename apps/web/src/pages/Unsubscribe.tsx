import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errMsg } from '../lib/api';
import { Brand } from '../components/Brand';
import { Icon } from '../components/ui/Icon';

/** /unsubscribe?token=… — the link in notification emails. Works without signing in. */
export function UnsubscribePage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [info, setInfo] = useState<{ workspaceName: string; email: string; frequency: string } | null>(null);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return setErr('This link is incomplete.');
    api.emailUnsubscribeInfo(token).then(setInfo).catch((e) => setErr(errMsg(e)));
  }, [token]);

  async function confirm() {
    setBusy(true);
    try {
      await api.emailUnsubscribe(token);
      setDone(true);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
    <div className="unsubscribe-card">
      <Brand />
      <span className="empty-icon" aria-hidden>
        <Icon name="mail" size={28} strokeWidth={1.75} />
      </span>
      <h2>Email notifications</h2>
      {err ? (
        <div className="error-box">{err}</div>
      ) : !info ? (
        <p className="muted">Loading…</p>
      ) : done || info.frequency === 'off' ? (
        <p>
          You won't get missed-message emails from <b>{info.workspaceName}</b> at {info.email} any more. You can turn them back on any time in Notification
          preferences.
        </p>
      ) : (
        <>
          <p>
            Stop emailing <b>{info.email}</b> about unread messages in <b>{info.workspaceName}</b>?
          </p>
          <button className="btn primary" onClick={confirm} disabled={busy}>
            Turn off these emails
          </button>
        </>
      )}
      <p className="small">
        <Link to="/">Open Broken</Link>
      </p>
    </div>
    </div>
  );
}
