import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { AuthorizeInfo } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { Brand } from '../../components/Brand';
import { Button } from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { AppIcon } from '../../components/apps/Blocks';

/**
 * OAuth consent screen: /oauth/authorize?clientId=…&scope=…&redirectUri=…&state=…
 * (client_id / redirect_uri spellings work too). Lists what the app asks for, lets the person pick a
 * workspace, then sends the browser back to the app with a single-use code (or access_denied).
 */
export function OAuthAuthorizePage() {
  const [params] = useSearchParams();
  const req = useMemo(
    () => ({
      clientId: params.get('clientId') ?? params.get('client_id') ?? '',
      scope: params.get('scope') ?? '',
      redirectUri: params.get('redirectUri') ?? params.get('redirect_uri') ?? undefined,
      state: params.get('state') ?? '',
    }),
    [params],
  );
  const [info, setInfo] = useState<AuthorizeInfo | null>(null);
  const [wid, setWid] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    api
      .oauthAuthorizeInfo(req)
      .then((r) => {
        setInfo(r);
        let last: string | null = null;
        try {
          last = localStorage.getItem('huddle.lastWorkspace');
        } catch {
          /* ignore */
        }
        const usable = r.workspaces.filter((w) => w.right !== 'no');
        setWid((usable.find((w) => w.id === last) ?? usable[0])?.id ?? '');
      })
      .catch((e) => setErr(errMsg(e)));
  }, [req]);

  async function decide(decision: 'allow' | 'deny') {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.oauthAuthorize({ ...req, workspaceId: wid || info!.workspaces[0]?.id, decision });
      if (r.pending) setPending(true);
      else if (r.redirect) window.location.assign(r.redirect);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const chosen = info?.workspaces.find((w) => w.id === wid);
  return (
    <div className="auth-page">
      <div className="auth-card wide oauth-card">
        <Brand />
        {!info ? (
          err ? (
            <div className="error-box">{err}</div>
          ) : (
            <p className="muted">Loading…</p>
          )
        ) : pending ? (
          <div className="stack">
            <h1>Request sent</h1>
            <p>An admin of {chosen?.name ?? 'the workspace'} needs to approve {info.app.name}. Once they do, open the app’s install link again.</p>
          </div>
        ) : (
          <div className="stack">
            <div className="oauth-head">
              <AppIcon emoji={info.app.iconEmoji} color={info.app.iconColor} size={48} />
              <div>
                <h1>{info.app.name} wants to access your Huddle workspace</h1>
                <p className="muted small">Built in {info.app.workspaceName}. {info.app.description}</p>
              </div>
            </div>
            {err && <div className="error-box">{err}</div>}
            {info.workspaces.length === 0 ? (
              <div className="inline-notice">You’re not in a workspace that can install this app.</div>
            ) : (
              <label className="field">
                <span className="field-label">Workspace</span>
                <span className="select">
                  <select value={wid} onChange={(e) => setWid(e.target.value)}>
                    {info.workspaces.map((w) => (
                      <option key={w.id} value={w.id} disabled={w.right === 'no'}>
                        {w.name}
                        {w.installed ? ' (installed)' : ''}
                        {w.reason ? ` — ${w.reason}` : w.right === 'request' ? ' — needs admin approval' : ''}
                      </option>
                    ))}
                  </select>
                </span>
              </label>
            )}
            <div>
              <b>It will be able to:</b>
              <ul className="oauth-scopes">
                {info.scopes.map((s) => (
                  <li key={s.scope}>
                    <Icon name="check" size={14} /> {s.description} <code className="muted small">{s.scope}</code>
                  </li>
                ))}
              </ul>
              <p className="muted small">Its bot only sees conversations people add it to. Admins can turn it off or remove it at any time in Admin → Apps.</p>
            </div>
            <div className="form-actions">
              <Button variant="ghost" disabled={busy} onClick={() => decide('deny')}>
                Cancel
              </Button>
              <Button variant="primary" disabled={busy || !wid || chosen?.right === 'no'} onClick={() => decide('allow')}>
                {chosen?.right === 'request' ? 'Ask an admin' : 'Allow'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
