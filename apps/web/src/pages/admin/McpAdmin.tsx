import { useCallback, useEffect, useState } from 'react';
import {
  assistantAllowed,
  assistantPerHour,
  MAX_ASSISTANT_PER_HOUR,
  MCP_ACCESS_OPTIONS,
  mcpAccessOf,
  maskedSecret,
  REMOTE_MCP_NAME_RE,
  type McpAccess,
  type McpConnection,
  type RemoteMcpServer,
} from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { relLabel } from '../../lib/time';
import { useWorkspace } from '../../state/workspace';
import { Button } from '../../components/ui/Button';
import { SettingRow, Switch, TextField } from '../../components/ui/Field';
import { Tag } from '../../components/ui/Badge';
import { Icon } from '../../components/ui/Icon';
import { useConfirm } from '../../components/ui/Confirm';
import { useToast } from '../../components/ui/Toast';
import { CopyButton, ScopeChips } from '../../components/apps/bits';

/**
 * Admin → AI, below the key and summaries: "Ask Huddle AI" (on/off, hourly limit), Connected tools
 * (remote MCP servers the assistant may use; tokens are write-only) and Huddle's own MCP server
 * (who may connect MCP clients, and everyone's connections).
 */
export function McpAdmin({ configured }: { configured: boolean }) {
  const { wid, workspace, refreshWorkspace } = useWorkspace();
  const toast = useToast();
  const [err, setErr] = useState<string | null>(null);
  const [limit, setLimit] = useState(String(assistantPerHour(workspace.settings)));
  const s = workspace.settings;

  const save = async (patch: { aiAssistant?: boolean; aiAssistantPerHour?: number; mcpAccess?: McpAccess }) => {
    setErr(null);
    try {
      await api.updateWorkspace(wid, { settings: patch });
      await refreshWorkspace();
      toast('Saved', 'success');
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  const n = Number(limit);
  const limitOk = Number.isInteger(n) && n >= 1 && n <= MAX_ASSISTANT_PER_HOUR;

  return (
    <>
      {err && <div className="error-box">{err}</div>}
      <section className="card policy-group">
        <div className="integration-head">
          <span className="integration-icon" aria-hidden>
            <Icon name="bot" size={18} />
          </span>
          <h3 className="grow">Ask Huddle AI</h3>
          {configured && assistantAllowed(s) ? <Tag tone="accent">On</Tag> : <Tag>Off</Tag>}
        </div>
        <p className="muted small">
          <code>/ask</code> and the Ask AI panel answer questions using conversations the person asking can see, plus the connected tools below. Answers are private until they share them.
        </p>
        <SettingRow title="Ask Huddle AI" description={configured ? 'Available to everyone in this workspace.' : 'Add an API key first.'}>
          <Switch label="Ask Huddle AI" on={assistantAllowed(s)} disabled={!configured} onChange={(v) => save({ aiAssistant: v })} />
        </SettingRow>
        <SettingRow title="Questions per person per hour">
          <form
            className="wide-control"
            onSubmit={(e) => {
              e.preventDefault();
              if (limitOk) save({ aiAssistantPerHour: n });
            }}
          >
            <input type="number" className="num" min={1} max={MAX_ASSISTANT_PER_HOUR} aria-label="Questions per person per hour" value={limit} onChange={(e) => setLimit(e.target.value)} />
            <Button size="sm" variant="primary" type="submit" disabled={!limitOk || n === assistantPerHour(s)}>
              Save
            </Button>
          </form>
        </SettingRow>
      </section>

      <ConnectedTools />

      <McpServerCard access={mcpAccessOf(s)} onAccess={(v) => save({ mcpAccess: v })} />
    </>
  );
}

// ---------------------------------------------------------------- Connected tools (remote MCP servers)

interface Draft {
  name: string;
  url: string;
  description: string;
  token: string;
  tools: string;
}
const EMPTY: Draft = { name: '', url: '', description: '', token: '', tools: '' };
const toolsOf = (v: string) => {
  const l = v.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  return l.length ? l : null;
};

function ConnectedTools() {
  const { wid } = useWorkspace();
  const ask = useConfirm();
  const toast = useToast();
  const [servers, setServers] = useState<RemoteMcpServer[] | null>(null);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [d, setD] = useState<Draft>(EMPTY);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.remoteMcpServers(wid).then((r) => setServers(r.servers)), [wid]);
  useEffect(() => {
    load().catch((e) => setErr(errMsg(e)));
  }, [load]);

  const start = (srv?: RemoteMcpServer) => {
    setErr(null);
    setEditing(srv?.id ?? 'new');
    setD(srv ? { name: srv.name, url: srv.url, description: srv.description, token: '', tools: (srv.allowedTools ?? []).join(', ') } : EMPTY);
  };
  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const body = { name: d.name.trim(), url: d.url.trim(), description: d.description.trim(), allowedTools: toolsOf(d.tools), ...(d.token.trim() ? { token: d.token.trim() } : {}) };
      if (editing === 'new') await api.addRemoteMcpServer(wid, body);
      else if (editing) await api.updateRemoteMcpServer(wid, editing, body);
      setEditing(null);
      await load();
      toast('Saved', 'success');
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  const nameOk = REMOTE_MCP_NAME_RE.test(d.name.trim().toLowerCase());

  return (
    <section className="card policy-group" aria-labelledby="connected-tools">
      <div className="integration-head">
        <span className="integration-icon" aria-hidden>
          <Icon name="layers" size={18} />
        </span>
        <h3 className="grow" id="connected-tools">
          Connected tools
        </h3>
        {editing === null && (
          <Button size="sm" icon="plus" onClick={() => start()}>
            Add MCP server
          </Button>
        )}
      </div>
      <p className="muted small">
        Remote MCP servers (https) that Huddle AI may use when answering members’ questions — for example your issue tracker or docs. Claude connects to them directly; limit them to read-only tools where you can. Guests never get these tools.
      </p>
      {err && <div className="error-box">{err}</div>}
      {editing !== null && (
        <form
          className="form mcp-server-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (nameOk && d.url.trim()) submit();
          }}
        >
          <div className="mcp-form-grid">
            <TextField label="Name" hint="What Claude calls it: lowercase letters, numbers, - and _" placeholder="linear" value={d.name} maxLength={32} onChange={(e) => setD({ ...d, name: e.target.value })} error={d.name && !nameOk ? 'Use lowercase letters, numbers, - and _' : undefined} autoFocus />
            <TextField label="Server URL" placeholder="https://mcp.example.com/mcp" value={d.url} maxLength={2000} onChange={(e) => setD({ ...d, url: e.target.value })} />
          </div>
          <TextField label="What it’s for" hint="Helps Claude pick the right tool" placeholder="Engineering issues and projects" value={d.description} maxLength={300} onChange={(e) => setD({ ...d, description: e.target.value })} />
          <TextField
            label="Bearer token (optional)"
            type="password"
            autoComplete="off"
            hint={editing !== 'new' ? 'Leave empty to keep the saved token.' : 'Stored encrypted; never shown again.'}
            value={d.token}
            onChange={(e) => setD({ ...d, token: e.target.value })}
          />
          <TextField label="Allowed tools" hint="Comma-separated tool names. Leave empty to allow every tool the server offers." placeholder="list_issues, get_issue" value={d.tools} onChange={(e) => setD({ ...d, tools: e.target.value })} />
          <div className="form-actions">
            <Button variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={busy || !nameOk || !d.url.trim()}>
              {editing === 'new' ? 'Add server' : 'Save'}
            </Button>
          </div>
        </form>
      )}
      {servers && servers.length === 0 && editing === null && <p className="muted small">No tool servers connected.</p>}
      {servers && servers.length > 0 && (
        <ul className="session-list mcp-servers">
          {servers.map((srv) => (
            <li key={srv.id}>
              <div className="grow">
                <b>{srv.name}</b> {!srv.enabled && <Tag>Off</Tag>}
                <div className="hint mcp-url">{srv.url}</div>
                {srv.description && <div className="hint">{srv.description}</div>}
                <div className="hint">
                  Tools: {srv.allowedTools ? srv.allowedTools.join(', ') || 'none' : 'all'} · Token: {srv.token.set ? maskedSecret(srv.token) : 'none'}
                </div>
              </div>
              <Switch label={`Use ${srv.name}`} on={srv.enabled} onChange={(v) => api.updateRemoteMcpServer(wid, srv.id, { enabled: v }).then(load).catch((e) => setErr(errMsg(e)))} />
              <Button size="sm" onClick={() => start(srv)}>
                Edit
              </Button>
              <Button
                size="sm"
                variant="danger-ghost"
                onClick={async () => {
                  if (await ask({ title: `Remove ${srv.name}?`, body: 'Huddle AI stops using its tools, and its saved token is deleted.', confirmLabel: 'Remove', danger: true }))
                    api.deleteRemoteMcpServer(wid, srv.id).then(load).catch((e) => setErr(errMsg(e)));
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- Huddle's MCP server

function McpServerCard({ access, onAccess }: { access: McpAccess; onAccess: (v: McpAccess) => void }) {
  const { wid } = useWorkspace();
  const ask = useConfirm();
  const [url, setUrl] = useState('');
  const [list, setList] = useState<(McpConnection & { userName: string })[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    const [i, c] = await Promise.all([api.mcpInfo(wid), api.adminMcpConnections(wid)]);
    setUrl(i.url);
    setList(c.connections);
  }, [wid]);
  useEffect(() => {
    load().catch((e) => setErr(errMsg(e)));
  }, [load]);

  return (
    <section className="card policy-group">
      <div className="integration-head">
        <span className="integration-icon" aria-hidden>
          <Icon name="link" size={18} />
        </span>
        <h3 className="grow">Huddle MCP server</h3>
        {access === 'off' ? <Tag>Off</Tag> : <Tag tone="accent">On</Tag>}
      </div>
      <p className="muted small">Lets people use Huddle from Claude Desktop, Claude Code and other MCP apps. Each connection acts as that person, with the permissions they allowed.</p>
      {err && <div className="error-box">{err}</div>}
      <SettingRow title="Who can connect MCP apps">
        <span className="select">
          <select aria-label="Who can connect MCP apps" value={access} onChange={(e) => onAccess(e.target.value as McpAccess)}>
            {MCP_ACCESS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </span>
      </SettingRow>
      {url && (
        <SettingRow title="Server URL" description="People add this URL in their MCP app.">
          <div className="secret-field">
            <code className="mcp-code">{url}</code>
            <CopyButton value={url} />
          </div>
        </SettingRow>
      )}
      <h4 className="mcp-subhead">Connections</h4>
      {list && list.length === 0 && <p className="muted small">Nobody has connected an MCP app yet.</p>}
      {list && list.length > 0 && (
        <ul className="session-list">
          {list.map((c) => (
            <li key={c.id}>
              <div className="grow">
                <b>{c.clientName}</b> <span className="muted small">· {c.userName}</span>
                <div className="hint">{c.lastUsedAt ? `Last used ${relLabel(c.lastUsedAt)}` : `Connected ${relLabel(c.createdAt)}`}</div>
                <ScopeChips scopes={c.scopes} />
              </div>
              <Button
                size="sm"
                variant="danger-ghost"
                onClick={async () => {
                  if (await ask({ title: `Disconnect ${c.clientName} for ${c.userName}?`, body: 'Its tokens stop working right away.', confirmLabel: 'Disconnect', danger: true }))
                    api.disconnectMcp(wid, c.id).then(load).catch((e) => setErr(errMsg(e)));
                }}
              >
                Disconnect
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
