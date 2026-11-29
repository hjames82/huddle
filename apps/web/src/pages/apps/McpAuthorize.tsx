import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { McpAuthorizeInfo, McpAuthorizeRequest, Scope } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { Brand } from '../../components/Brand';
import { Button } from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';

/**
 * MCP OAuth consent: /oauth/mcp?client_id=…&redirect_uri=…&response_type=code&code_challenge=…
 * &code_challenge_method=S256&scope=…&state=…&resource=… (sent here by an MCP client such as
 * Claude Desktop or Claude Code). "<Client> wants to access <workspace> as you": pick the
 * workspace, untick permissions you don't want, Allow → back to the client with a one-time code.
 */
export function McpAuthorizePage() {
  const [params] = useSearchParams();
  const req = useMemo<McpAuthorizeRequest>(
    () => ({
      clientId: params.get('client_id') ?? '',
      redirectUri: params.get('redirect_uri') ?? '',
      responseType: params.get('response_type') ?? '',
      codeChallenge: params.get('code_challenge') ?? '',
      codeChallengeMethod: params.get('code_challenge_method') ?? '',
      scope: params.get('scope') ?? undefined,
      state: params.get('state') ?? undefined,
      resource: params.get('resource') ?? undefined,
    }),
    [params],
  );
  const [info, setInfo] = useState<McpAuthorizeInfo | null>(null);
  const [wid, setWid] = useState('');
  const [chosen, setChosen] = useState<Set<Scope>>(new Set());
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .mcpAuthorizeInfo(req)
      .then((r) => {
        setInfo(r);
        setChosen(new Set(r.scopes.map((s) => s.scope)));
        let last: string | null = null;
        try {
          last = localStorage.getItem('huddle.lastWorkspace');
        } catch {
          /* ignore */
        }
        const usable = r.workspaces.filter((w) => w.allowed);
        setWid((usable.find((w) => w.id === last) ?? usable[0])?.id ?? '');
      })
      .catch((e) => setErr(errMsg(e)));
  }, [req]);

  async function decide(decision: 'allow' | 'deny') {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.mcpAuthorize({ ...req, workspaceId: wid || info!.workspaces[0]?.id, decision, scopes: [...chosen] });
      window.location.assign(r.redirect);
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  }

  const ws = info?.workspaces.find((w) => w.id === wid);
  const toggle = (s: Scope) =>
    setChosen((cur) => {
      const n = new Set(cur);
      if (n.has(s)) n.delete(s);
      else n.add(s);
      return n;
    });
  const reads = info?.scopes.filter((s) => !s.write) ?? [];
  const writes = info?.scopes.filter((s) => s.write) ?? [];

  return (
    <div className="auth-page">
      <div className="auth-card wide oauth-card mcp-consent">
        <Brand />
        {!info ? (
          err ? (
            <div className="stack">
              <h1>Can’t connect this app</h1>
              <div className="error-box">{err}</div>
              <p className="muted small">Start the connection again from the app.</p>
            </div>
          ) : (
            <p className="muted">Loading…</p>
          )
        ) : (
          <div className="stack">
            <div className="oauth-head">
              <span className="app-tile big" aria-hidden>
                <Icon name="bot" size={22} />
              </span>
              <div>
                <h1>
                  {info.client.name} wants to access {ws?.name ?? 'your workspace'} as you
                </h1>
                <p className="muted small">
                  An MCP app{info.client.clientUri ? ` from ${hostOf(info.client.clientUri)}` : ''}. After you allow it, you’ll go back to <b>{info.client.redirectHost}</b>.
                </p>
              </div>
            </div>
            {err && <div className="error-box">{err}</div>}
            {info.workspaces.length === 0 ? (
              <div className="inline-notice">You’re not in a workspace yet.</div>
            ) : (
              <label className="field">
                <span className="field-label">Workspace</span>
                <span className="select">
                  <select value={wid} onChange={(e) => setWid(e.target.value)}>
                    {info.workspaces.map((w) => (
                      <option key={w.id} value={w.id} disabled={!w.allowed}>
                        {w.name}
                        {w.reason ? ` — ${w.reason}` : ''}
                      </option>
                    ))}
                  </select>
                </span>
              </label>
            )}
            <ScopeList title="It will be able to see" items={reads} chosen={chosen} toggle={toggle} />
            {writes.length > 0 && <ScopeList title="And act as you" items={writes} chosen={chosen} toggle={toggle} />}
            <p className="muted small">
              It can only see conversations you can see. You can disconnect it at any time in Account &amp; security → Connected apps.
            </p>
            <div className="form-actions">
              <Button variant="ghost" disabled={busy} onClick={() => decide('deny')}>
                Cancel
              </Button>
              <Button variant="primary" disabled={busy || !wid || !ws?.allowed || chosen.size === 0} onClick={() => decide('allow')}>
                Allow
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ScopeList({ title, items, chosen, toggle }: { title: string; items: McpAuthorizeInfo['scopes']; chosen: Set<Scope>; toggle: (s: Scope) => void }) {
  if (!items.length) return null;
  return (
    <fieldset className="mcp-scopes">
      <legend>
        <b>{title}</b>
      </legend>
      {items.map((s) => (
        <label key={s.scope} className="mcp-scope">
          <input type="checkbox" checked={chosen.has(s.scope)} onChange={() => toggle(s.scope)} />
          <span>{s.description}</span>
          <code className="muted small">{s.scope}</code>
        </label>
      ))}
    </fieldset>
  );
}

function hostOf(u: string) {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
}
