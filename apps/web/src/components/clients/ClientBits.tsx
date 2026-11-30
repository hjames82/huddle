import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CLIENT_EXPIRY_PRESETS,
  canManageClientChannel,
  clientBadge,
  clientExpiryFromPreset,
  groupClientsByCompany,
  isAdmin,
  isClientMember,
  normalizeChannelName,
  type Channel,
  type ClientInviteResult,
  type ClientViewPreview,
  type Member,
} from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { Modal } from '../Modal';
import { Avatar } from '../Avatar';
import { Body } from '../Body';
import { Icon } from '../ui/Icon';
import { Switch } from '../ui/Field';
import { useToast } from '../ui/Toast';

/**
 * clients: web UI for client guests and client channels. Everything here only drives the UI;
 * the server enforces who sees what (apps/server/src/lib/clients). Styling uses the shared
 * form/tag/btn classes so the v2 redesign can re-skin it in one place (`.client-*` hooks).
 */

/** "Client · Globex" tag next to a name. */
export function ClientTag({ member }: { member: Member | undefined | null }) {
  const label = clientBadge(member);
  if (!label) return null;
  return (
    <span className="tag accent client-tag" title="Client: sees only staff and their own company">
      {label}
    </span>
  );
}

/** "Client channel" tag for channel headers and lists. */
export function ClientChannelTag({ channel }: { channel: Pick<Channel, 'clientChannel'> }) {
  if (!channel.clientChannel) return null;
  return (
    <span className="tag client-channel-tag" title="Clients can be in this channel. Each client sees only staff and their own company.">
      <Icon name="briefcase" size={12} /> Client channel
    </span>
  );
}

function emailsOf(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))];
}

function InviteResult({ result }: { result: ClientInviteResult }) {
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <div className="ok-box client-invite-result">
      {result.invites.length > 0 && <span>Invites sent. You can also share these links:</span>}
      {result.invites.map((i) => (
        <div key={i.inviteId} className="invite-link">
          <span className="small">{i.email}</span>
          <code>{i.url}</code>
          <button className="btn sm" onClick={() => (navigator.clipboard?.writeText(i.url), setCopied(i.inviteId))}>
            <Icon name={copied === i.inviteId ? 'check' : 'copy'} size={14} /> {copied === i.inviteId ? 'Copied' : 'Copy'}
          </button>
        </div>
      ))}
      {result.skipped.map((s) => (
        <div key={s.email} className="hint">
          {s.email}: {s.reason}
        </div>
      ))}
    </div>
  );
}

/** "Invite a client": emails, the client's company, client channels and how long access lasts. */
export function InviteClientModal({ onClose, channelId }: { onClose: () => void; channelId?: string }) {
  const { wid, me, channels } = useWorkspace();
  const choices = useMemo(
    () => channels.filter((c) => c.clientChannel && !c.isArchived && canManageClientChannel(me.role, me.userId, c)),
    [channels, me.role, me.userId],
  );
  const [emails, setEmails] = useState('');
  const [company, setCompany] = useState('');
  const [picked, setPicked] = useState<string[]>(channelId ? [channelId] : choices.length === 1 ? [choices[0].id] : []);
  const [preset, setPreset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<ClientInviteResult | null>(null);
  const list = emailsOf(emails);

  async function send() {
    setBusy(true);
    setErr(null);
    try {
      setResult(await api.inviteClients(wid, { emails: list, company: company.trim(), channelIds: picked, guestExpiresAt: clientExpiryFromPreset(CLIENT_EXPIRY_PRESETS[preset].days) }));
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Invite a client" onClose={onClose}>
      <div className="form client-invite">
        <p className="hint">Clients only see the client channels you pick, and only messages from your team and their own company. They can’t browse channels or message other clients.</p>
        <label>
          Email addresses
          <textarea value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="jane@client.com, sam@client.com" rows={2} />
        </label>
        <label>
          Client company <span className="hint">(shown as “Client · Company”)</span>
          <input value={company} onChange={(e) => setCompany(e.target.value)} maxLength={80} placeholder="e.g. Globex" />
        </label>
        <fieldset className="check-group">
          <legend>Client channels</legend>
          {choices.length === 0 && <p className="hint">No client channels yet. Create one with “New client channel”, or turn on “Client channel” in a channel’s settings.</p>}
          {choices.map((c) => (
            <label key={c.id} className="check">
              <input type="checkbox" checked={picked.includes(c.id)} onChange={(e) => setPicked((l) => (e.target.checked ? [...l, c.id] : l.filter((x) => x !== c.id)))} />
              {c.kind === 'private' ? 'Private: ' : '#'}
              {c.name}
            </label>
          ))}
        </fieldset>
        <label>
          Access ends
          <select value={preset} onChange={(e) => setPreset(Number(e.target.value))}>
            {CLIENT_EXPIRY_PRESETS.map((p, i) => (
              <option key={p.label} value={i}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        {err && <div className="error-box">{err}</div>}
        {result && <InviteResult result={result} />}
        <div className="form-actions">
          <button className="btn ghost" onClick={onClose}>
            {result ? 'Done' : 'Cancel'}
          </button>
          <button className="btn primary" disabled={busy || !list.length || !picked.length} onClick={send}>
            Invite {list.length > 1 ? `${list.length} clients` : 'client'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** "New client channel": a private client channel, and optionally invite the client in the same step. */
export function NewClientChannelModal({ onClose }: { onClose: () => void }) {
  const { wid, upsertChannel } = useWorkspace();
  const nav = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [emails, setEmails] = useState('');
  const [company, setCompany] = useState('');
  const [preset, setPreset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<{ channel: Channel; invited: ClientInviteResult | null } | null>(null);
  const normalized = normalizeChannelName(name);
  const list = emailsOf(emails);

  async function create() {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.createClientChannel(wid, {
        name,
        description,
        invite: list.length ? { emails: list, company: company.trim(), guestExpiresAt: clientExpiryFromPreset(CLIENT_EXPIRY_PRESETS[preset].days) } : null,
      });
      upsertChannel(r.channel);
      if (!r.invited) {
        onClose();
        nav(`/w/${wid}/c/${r.channel.id}`);
      } else setResult(r);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="New client channel" onClose={onClose}>
      <div className="form client-channel-new">
        <p className="hint">A private channel for working with a client. Each client sees only your team’s messages and their own company’s — never other clients.</p>
        <label>
          Name
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. globex-launch" maxLength={80} disabled={!!result} />
          {name && normalized !== name && <span className="hint">Will be created as #{normalized}</span>}
        </label>
        <label>
          Description <span className="hint">(optional)</span>
          <input value={description} onChange={(e) => setDescription(e.target.value)} disabled={!!result} />
        </label>
        <label>
          Invite clients <span className="hint">(optional — email addresses)</span>
          <textarea value={emails} onChange={(e) => setEmails(e.target.value)} rows={2} placeholder="jane@client.com" disabled={!!result} />
        </label>
        {list.length > 0 && (
          <>
            <label>
              Client company
              <input value={company} onChange={(e) => setCompany(e.target.value)} maxLength={80} placeholder="e.g. Globex" disabled={!!result} />
            </label>
            <label>
              Access ends
              <select value={preset} onChange={(e) => setPreset(Number(e.target.value))} disabled={!!result}>
                {CLIENT_EXPIRY_PRESETS.map((p, i) => (
                  <option key={p.label} value={i}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {err && <div className="error-box">{err}</div>}
        {result?.invited && <InviteResult result={result.invited} />}
        <div className="form-actions">
          {result ? (
            <button className="btn primary" onClick={() => (onClose(), nav(`/w/${wid}/c/${result.channel.id}`))}>
              Open #{result.channel.name}
            </button>
          ) : (
            <>
              <button className="btn ghost" onClick={onClose}>
                Cancel
              </button>
              <button className="btn primary" disabled={!normalized || busy} onClick={create}>
                {list.length ? 'Create and invite' : 'Create'}
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** "See this channel as <client>": what that client gets, from the same server filter. */
export function ClientViewModal({ channel, client, onClose }: { channel: Channel; client: Member; onClose: () => void }) {
  const { wid, memberMap } = useWorkspace();
  const [view, setView] = useState<ClientViewPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.clientView(wid, channel.id, client.userId).then(setView, (e) => setErr(errMsg(e)));
  }, [wid, channel.id, client.userId]);
  return (
    <Modal title={`#${channel.name} as ${client.displayName}`} onClose={onClose}>
      <div className="client-view">
        <p className="hint">
          Exactly what {client.displayName} ({clientBadge(client)}) sees: your team’s messages and their own company’s. Other clients and their reactions are hidden.
        </p>
        {err && <div className="error-box">{err}</div>}
        {view && (
          <>
            <div className="small muted client-view-people">
              Sees {view.memberIds.length} people: {view.memberIds.map((id) => memberMap.get(id)?.displayName ?? 'Someone').join(', ')}
            </div>
            <ul className="client-view-list">
              {view.messages.map((m) => (
                <li key={m.id} className="client-view-msg">
                  <Avatar name={memberMap.get(m.userId)?.displayName ?? '?'} url={memberMap.get(m.userId)?.avatarUrl} id={m.userId} size={24} />
                  <div>
                    <b>{memberMap.get(m.userId)?.displayName ?? 'Someone'}</b> <span className="muted small">{new Date(m.createdAt).toLocaleString()}</span>
                    <Body body={m.body} inert />
                    {m.attachments.length > 0 && <div className="muted small">{m.attachments.length} file(s)</div>}
                    {m.replyCount > 0 && <div className="muted small">{m.replyCount} replies</div>}
                  </div>
                </li>
              ))}
              {view.messages.length === 0 && <li className="muted">Nothing here yet.</li>}
            </ul>
          </>
        )}
      </div>
    </Modal>
  );
}

/** Channel settings: the "Client channel" switch, the clients in it, and "See as". */
export function ClientChannelSettings({ channel, userIds, onChanged, onError }: { channel: Channel; userIds: string[]; onChanged: (c: Channel) => void; onError: (e: string | null) => void }) {
  const { wid, me, memberMap } = useWorkspace();
  const toast = useToast();
  const [inviting, setInviting] = useState(false);
  const [viewing, setViewing] = useState<Member | null>(null);
  if (channel.kind !== 'public' && channel.kind !== 'private') return null;
  if (me.role === 'guest') return null;
  const can = canManageClientChannel(me.role, me.userId, channel);
  const clients = userIds.map((id) => memberMap.get(id)).filter((m): m is Member => isClientMember(m));
  return (
    <div className="client-settings">
      <div className="setting-row">
        <div>
          <b>Client channel</b>
          <div className="hint">Clients can be invited. Each client sees only your team and their own company — never other clients.</div>
        </div>
        <Switch
          label="Client channel"
          on={!!channel.clientChannel}
          disabled={!can}
          onChange={(v) =>
            api.setClientChannel(wid, channel.id, v).then(
              (r) => (onChanged(r.channel), toast(v ? 'This is now a client channel' : 'No longer a client channel', 'success')),
              (e) => onError(errMsg(e)),
            )
          }
        />
      </div>
      {channel.clientChannel && (
        <div className="client-list">
          <div className="setting-row">
            <b>Clients here</b>
            {can && (
              <button className="btn sm" onClick={() => setInviting(true)}>
                <Icon name="userPlus" size={14} /> Invite a client
              </button>
            )}
          </div>
          {clients.length === 0 && <p className="hint">No clients yet.</p>}
          {clients.map((c) => (
            <div key={c.userId} className="member-row client-row">
              <Avatar name={c.displayName} url={c.avatarUrl} id={c.userId} size={24} />
              <span className="grow">{c.displayName}</span>
              <ClientTag member={c} />
              <button className="btn sm ghost" onClick={() => setViewing(c)} title={`See this channel as ${c.displayName}`}>
                <Icon name="eye" size={14} /> See as
              </button>
            </div>
          ))}
        </div>
      )}
      {inviting && <InviteClientModal channelId={channel.id} onClose={() => setInviting(false)} />}
      {viewing && <ClientViewModal channel={channel} client={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

/** Admin → Clients: every client, grouped by company, with their channels and company label. */
export function ClientsAdmin() {
  const { wid, me, channels, workspace, refreshWorkspace } = useWorkspace();
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.listClients>>['companies'] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const load = () => api.listClients(wid).then((r) => setRows(r.companies), (e) => setErr(errMsg(e)));
  useEffect(() => {
    void load();
  }, [wid]); // eslint-disable-line react-hooks/exhaustive-deps
  const names = new Map(channels.map((c) => [c.id, c.name]));
  const groups = rows ? groupClientsByCompany(rows.flatMap((g) => g.members)) : [];
  const chanOf = new Map((rows ?? []).flatMap((g) => g.members.map((m) => [m.userId, m.channelIds] as const)));
  if (!isAdmin(me.role)) return null;
  return (
    <div className="admin-clients">
      <div className="setting-row">
        <p className="hint">Clients are guests from outside your company. They only see their client channels, your team, and people from their own company.</p>
        <button className="btn primary sm" onClick={() => setInviting(true)}>
          <Icon name="userPlus" size={14} /> Invite a client
        </button>
      </div>
      <div className="setting-row">
        <div>
          <b>Clients from the same company can see each other</b>
          <div className="hint">Off: every client only sees your team and themselves.</div>
        </div>
        <Switch
          label="Clients from the same company can see each other"
          on={workspace.settings.clientsSeeSameCompany}
          onChange={(v) => api.updateWorkspace(wid, { settings: { clientsSeeSameCompany: v } }).then(refreshWorkspace, (e) => setErr(errMsg(e)))}
        />
      </div>
      {err && <div className="error-box">{err}</div>}
      {rows && groups.length === 0 && <p className="muted">No clients yet.</p>}
      {groups.map((g) => (
        <section key={g.company || '-'} className="client-company">
          <h3>
            <Icon name="briefcase" size={14} /> {g.company || 'No company'} <span className="muted small">· {g.members.length}</span>
          </h3>
          {g.members.map((m) => (
            <div key={m.userId} className="member-row client-row">
              <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={24} />
              <span className="grow">
                {m.displayName} <span className="muted small">{m.email}</span>
              </span>
              <span className="muted small">{(chanOf.get(m.userId) ?? []).map((id) => `#${names.get(id) ?? 'private'}`).join(', ')}</span>
              <button
                className="btn sm ghost"
                onClick={() => {
                  const company = window.prompt(`Company for ${m.displayName}`, m.clientCompany ?? '');
                  if (company !== null) api.updateClient(wid, m.userId, { company }).then(load, (e) => setErr(errMsg(e)));
                }}
              >
                Rename company
              </button>
            </div>
          ))}
        </section>
      ))}
      {inviting && <InviteClientModal onClose={() => (setInviting(false), void load())} />}
    </div>
  );
}
