import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import type { McpConnection } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { relLabel } from '../../lib/time';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { useConfirm } from '../ui/Confirm';
import { Section } from '../Security';
import { CopyButton, ScopeChips } from '../apps/bits';

/**
 * Account & security → Connected apps: MCP clients (Claude Desktop, Claude Code, …) you connected to
 * this workspace with OAuth, and how to connect one. Disconnect revokes its tokens at once.
 */
export function ConnectedAppsSection() {
  const { wid } = useParams();
  const ask = useConfirm();
  const [info, setInfo] = useState<{ url: string; allowed: boolean; access: string } | null>(null);
  const [list, setList] = useState<McpConnection[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const load = useCallback(async () => {
    if (!wid) return;
    const [i, c] = await Promise.all([api.mcpInfo(wid), api.mcpConnections(wid)]);
    setInfo(i);
    setList(c.connections);
  }, [wid]);
  useEffect(() => {
    load().catch((e) => setErr(errMsg(e)));
  }, [load]);
  if (!wid) return null;

  const cli = info ? `claude mcp add --transport http huddle ${info.url}` : '';
  return (
    <Section
      title="Connected apps"
      aside={
        info?.allowed && (
          <Button size="sm" icon="plus" onClick={() => setHelp((v) => !v)} aria-expanded={help}>
            Connect an app
          </Button>
        )
      }
    >
      <p className="hint">AI apps that use Huddle through MCP (Model Context Protocol) act as you in this workspace, with the permissions you allowed.</p>
      {err && <div className="error-box">{err}</div>}
      {info && !info.allowed && (
        <div className="inline-notice">{info.access === 'off' ? 'An admin turned off MCP connections in this workspace.' : 'Guests can’t connect MCP apps in this workspace.'}</div>
      )}
      {help && info?.allowed && (
        <div className="mcp-connect">
          <div className="mcp-connect-row">
            <span className="field-label">Server URL</span>
            <code className="mcp-code">{info.url}</code>
            <CopyButton value={info.url} />
          </div>
          <div className="mcp-connect-row">
            <span className="field-label">Claude Code</span>
            <code className="mcp-code">{cli}</code>
            <CopyButton value={cli} />
          </div>
          <p className="hint">
            In Claude Desktop or claude.ai: Settings → Connectors → Add custom connector, and paste the server URL. You’ll be asked to sign in to Huddle and pick this workspace.
          </p>
        </div>
      )}
      {list && list.length === 0 && !help && <p className="muted small">No apps connected yet.</p>}
      {list && list.length > 0 && (
        <ul className="session-list">
          {list.map((c) => (
            <li key={c.id}>
              <span className="app-tile" aria-hidden>
                <Icon name="bot" size={16} />
              </span>
              <div className="grow">
                <b>{c.clientName}</b>
                <div className="hint">
                  Connected {relLabel(c.createdAt)} · {c.lastUsedAt ? `last used ${relLabel(c.lastUsedAt)}` : 'not used yet'}
                </div>
                <ScopeChips scopes={c.scopes} />
              </div>
              <Button
                size="sm"
                variant="danger-ghost"
                onClick={async () => {
                  if (await ask({ title: `Disconnect ${c.clientName}?`, body: 'It loses access to this workspace right away. You can connect it again later.', confirmLabel: 'Disconnect', danger: true }))
                    api.disconnectMcp(wid, c.id).then(load).catch((e) => setErr(errMsg(e)));
                }}
              >
                Disconnect
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
