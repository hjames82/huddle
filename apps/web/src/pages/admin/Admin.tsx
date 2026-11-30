import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Navigate, NavLink, useNavigate, useParams } from 'react-router-dom';
import {
  canChangeRole,
  isAdmin,
  NOTIFY_LEVELS,
  ROLES,
  type NotifyLevel,
  type AuditEntry,
  type Channel,
  type Invite,
  type Member,
  type Role,
  type WorkspaceSettings,
  type WorkspaceStats,
} from '@huddle/shared';
import { api, errMsg, tokenStore } from '../../lib/api';
import { fullLabel, relLabel } from '../../lib/time';
import { useWorkspace } from '../../state/workspace';
import { Avatar } from '../../components/Avatar';
import { Toggle } from '../../components/Toggle';
import { useInbox } from '../../state/inbox';
import { InviteModal } from '../../components/Dialogs';
import { Empty } from '../../components/Empty';
import { AdminGroups } from './Groups';
import { EmojiAdmin } from './EmojiAdmin';
import { SecurityPolicyRows, SignOutEverywhereButton } from './SecurityPolicies';
import { Icon, type IconName } from '../../components/ui/Icon';
import { useConfirm } from '../../components/ui/Confirm';
import { ChannelRetentionCell, DataPage, GuestExpiryCell, HealthPanel, PresetCard, RequestsAdmin, RequestsNavBadge } from './Control';
import { GifPolicyRows, ProfileFieldsAdmin } from './ProfileFieldsAdmin';
import { AiAdmin } from './AiAdmin';
import { HuddlesAdmin } from './HuddlesAdmin';
import { GuestKindCell } from '../../components/chan/ChanBits';
import { ContactPolicyRows, DemoteToGuestDialog, OwnerLock, OwnerOnlyNotice, OwnerOnlyTag } from './HardenAdmin';
import { AppsAdmin } from './AppsAdmin';
import { DataioAdmin, DATAIO_AUDIT_LABELS } from './DataioAdmin';
import { WorkflowsAdmin } from './WorkflowsAdmin';
import { SsoAdmin, SSO_AUDIT_LABELS } from './SsoAdmin';
import { AuditExportBar, LegalHoldsAdmin, SCALE_AUDIT_LABELS, StorageUsagePanel } from './ScaleAdmin';
import { ClientsAdmin } from '../../components/clients/ClientBits';
import { BillingAdmin } from './BillingAdmin';

const TABS: [string, string, IconName][] = [
  ['overview', 'Overview', 'chart'],
  ['members', 'Members', 'users'],
  ['clients', 'Clients', 'briefcase'], // clients
  ['groups', 'User groups', 'at'],
  ['channels', 'Channels', 'hash'],
  ['requests', 'Requests', 'checkCircle'],
  ['policies', 'Policies', 'sliders'],
  ['security', 'Security', 'shield'],
  ['notifications', 'Notifications', 'bell'],
  ['emoji', 'Emoji', 'smile'],
  ['profile-fields', 'Profile fields', 'user'],
  ['ai', 'AI', 'bulb'],
  ['huddles', 'Huddles', 'headphones'],
  ['apps', 'Apps', 'apps'],
  ['dataio', 'Import & export', 'upload'],
  ['workflows', 'Workflows', 'flow'],
  ['audit', 'Audit log', 'scroll'],
  ['legal-holds', 'Legal holds', 'lock'], // scale
  ['billing', 'Billing', 'key'], // billing
  ['data', 'Your data', 'box'],
];

/** Which policy groups each settings tab shows. */
const POLICY_TABS: Record<string, string[]> = {
  policies: ['General', 'Permissions', 'Messaging', 'Features', 'Files', 'Retention'],
  security: ['Security & sign-up'],
  notifications: ['Notifications'],
};

export function AdminPage() {
  const { tab = 'overview' } = useParams();
  const { wid, me, workspace } = useWorkspace();
  const nav = useNavigate();
  if (!isAdmin(me.role)) return <Navigate to={`/w/${wid}`} replace />;
  return (
    <div className="pane page admin">
      <header className="page-head">
        <span className="admin-mark" aria-hidden>
          <Icon name="shield" size={16} />
        </span>
        <h1>Admin</h1>
        <span className="page-head-sub">{workspace.name}</span>
      </header>
      <div className="admin-layout">
        <nav className="admin-nav" aria-label="Admin sections">
          {TABS.map(([k, l, i]) => (
            <NavLink key={k} to={`/w/${wid}/admin/${k}`} className={() => `admin-nav-item ${tab === k ? 'on' : ''}`} aria-current={tab === k ? 'page' : undefined}>
              <Icon name={i} size={16} /> <span className={k === 'requests' ? 'grow' : undefined}>{l}</span>
              {k === 'requests' && <RequestsNavBadge />}
            </NavLink>
          ))}
        </nav>
        <div className="page-body admin-body">
          <h2 className="admin-title">{TABS.find(([k]) => k === tab)?.[1] ?? 'Overview'}</h2>
        {tab === 'overview' && <Overview />}
        {tab === 'members' && <Members />}
        {tab === 'clients' && <ClientsAdmin />}
        {tab === 'groups' && <AdminGroups />}
        {tab === 'channels' && <Channels />}
        {POLICY_TABS[tab] && <Policies key={tab} groups={POLICY_TABS[tab]} />}
        {tab === 'emoji' && <EmojiAdmin />}
        {tab === 'profile-fields' && <ProfileFieldsAdmin />}
        {tab === 'ai' && <AiAdmin />}
        {tab === 'huddles' && <HuddlesAdmin />}
        {tab === 'apps' && <AppsAdmin />}
        {tab === 'workflows' && <WorkflowsAdmin />}
        {tab === 'audit' && <Audit />}
        {tab === 'requests' && <RequestsAdmin />}
        {tab === 'data' && <DataPage />}
        {tab === 'dataio' && <DataioAdmin />}
        {tab === 'security' && <SsoAdmin />}
        {tab === 'legal-holds' && <LegalHoldsAdmin />}
        {tab === 'billing' && <BillingAdmin />}
        </div>
      </div>
    </div>
  );
}

function Overview() {
  const { wid } = useWorkspace();
  const [stats, setStats] = useState<WorkspaceStats | null>(null);
  useEffect(() => {
    api.stats(wid).then((r) => setStats(r.stats));
  }, [wid]);
  if (!stats) return <p className="muted">Loading…</p>;
  const max = Math.max(1, ...stats.messagesByDay.map((d) => d.count));
  return (
    <>
      <div className="stat-row">
        <Stat label="Members" value={stats.members} />
        <Stat label="Active this week" value={stats.activeMembers7d} hint="Posted at least once in 7 days" />
        <Stat label="Channels" value={stats.channels} />
        <Stat label="Messages this week" value={stats.messages7d} />
      </div>
      <HealthPanel />
      <StorageUsagePanel />
      <section className="card">
        <h3>Messages per day</h3>
        <p className="muted small">Last 14 days</p>
        <div className="bars" role="img" aria-label="Bar chart of messages per day">
          {stats.messagesByDay.map((d) => (
            <div key={d.day} className="bar-col" title={`${d.day}: ${d.count} messages`}>
              <span className="bar-val">{d.count || ''}</span>
              <div className="bar" style={{ height: `${(d.count / max) * 100}%` }} />
              <span className="bar-label">{new Date(d.day + 'T00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

function Stat({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="stat" title={hint}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value.toLocaleString()}</div>
    </div>
  );
}

const ROLE_HELP: Record<Role, string> = {
  owner: 'Full control, including deleting the workspace',
  admin: 'Manages people, channels and policies',
  member: 'Regular access to public channels',
  guest: 'Only sees channels they are added to',
};

function Members() {
  const ask = useConfirm();
  const { wid, me, workspace, members, refreshMembers, online } = useWorkspace();
  const [invites, setInvites] = useState<Invite[]>([]);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'active' | 'deactivated' | 'bots' | Role>('active');
  const [inviting, setInviting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [demoting, setDemoting] = useState<Member | null>(null); // harden: pick channels to keep

  const loadInvites = () => api.listInvites(wid).then((r) => setInvites(r.invites));
  useEffect(() => {
    loadInvites();
    refreshMembers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wid]);

  // polish: built-in and app bots (Huddlebot, Workflows, Email, Feeds, app bot users) aren't people —
  // they only show under "Apps & bots".
  const botCount = members.filter((m) => m.isBot).length;
  const shown = members.filter((m) => {
    if ((filter === 'bots') !== !!m.isBot) return false;
    if (filter === 'active' && m.deactivated) return false;
    if (filter === 'deactivated' && !m.deactivated) return false;
    if (ROLES.includes(filter as Role) && (m.role !== filter || m.deactivated)) return false;
    const ql = q.toLowerCase();
    return m.displayName.toLowerCase().includes(ql) || m.email.includes(ql);
  });

  async function run(fn: () => Promise<unknown>) {
    setErr(null);
    try {
      await fn();
      await refreshMembers();
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  return (
    <>
      <div className="toolbar">
        <input placeholder="Search people" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)} aria-label="Filter">
          <option value="active">Everyone active</option>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {r[0].toUpperCase() + r.slice(1)}s
            </option>
          ))}
          <option value="deactivated">Deactivated</option>
          {botCount > 0 && <option value="bots">Apps & bots ({botCount})</option>}
        </select>
        <div className="grow" />
        <button className="btn primary" onClick={() => setInviting(true)}>
          <Icon name="userPlus" size={16} /> Invite people
        </button>
      </div>
      {err && <div className="error-box">{err}</div>}
      <div className="table-wrap">
        <table className="table reflow">
          <thead>
            <tr>
              <th>Person</th>
              <th>Role</th>
              <th>Joined</th>
              <th title="When a guest's access ends">Access</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((m) => {
              const editable = !m.isBot && m.userId !== me.userId && canChangeRole(me.role, m.role);
              return (
                <tr key={m.userId} className={m.deactivated ? 'dim' : ''}>
                  <td>
                    <div className="person-cell">
                      <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={30} online={m.deactivated ? undefined : online.has(m.userId)} />
                      <div>
                        <div>
                          {m.displayName} {m.userId === me.userId && <span className="muted">(you)</span>}
                        </div>
                        <div className="muted small">{m.email}</div>
                      </div>
                    </div>
                  </td>
                  <td data-label="Role">
                    {m.isBot ? (
                      <span className="tag">{filter === 'bots' ? 'bot' : m.role}</span>
                    ) : editable && !m.deactivated ? (
                      <select
                        value={m.role}
                        aria-label={`Role for ${m.displayName}`}
                        onChange={async (e) => {
                          const role = e.target.value as Role;
                          if (role === 'guest' && m.role !== 'guest') return setDemoting(m);
                          if (role === 'owner' && !(await ask({ title: `Make ${m.displayName} an owner?`, body: 'Owners have full control of the workspace.', confirmLabel: 'Make owner' }))) return;
                          run(() => api.updateMember(wid, m.userId, { role }));
                        }}
                      >
                        {ROLES.filter((r) => canChangeRole(me.role, m.role, r) && (r !== 'guest' || workspace.settings.allowGuests || m.role === 'guest')).map((r) => (
                          <option key={r} value={r} title={ROLE_HELP[r]}>
                            {r}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="tag">{m.role}</span>
                    )}
                  </td>
                  <td className="muted small" data-label="Joined">{new Date(m.joinedAt).toLocaleDateString()}</td>
                  <td data-label={m.role === 'guest' ? 'Access' : undefined} className={m.role === 'guest' ? undefined : 'reflow-hide'}>
                    <GuestExpiryCell member={m} onChanged={() => refreshMembers()} onError={setErr} />
                    <GuestKindCell member={m} onChanged={() => void refreshMembers()} onError={setErr} />
                  </td>
                  <td className="right">
                    {editable && !m.deactivated && <SignOutEverywhereButton member={m} onError={setErr} />}{' '}
                    {editable &&
                      (m.deactivated ? (
                        <button className="btn sm" onClick={() => run(() => api.updateMember(wid, m.userId, { deactivated: false }))}>
                          Reactivate
                        </button>
                      ) : (
                        <button
                          className="btn sm danger-ghost"
                          onClick={async () => {
                            if (await ask({ title: `Deactivate ${m.displayName}?`, body: 'They are signed out of this workspace immediately. Their messages stay.', confirmLabel: 'Deactivate', danger: true }))
                              run(() => api.updateMember(wid, m.userId, { deactivated: true }));
                          }}
                        >
                          Deactivate
                        </button>
                      ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {shown.length === 0 && <p className="muted pad">No one matches.</p>}
        {filter === 'bots' && shown.length > 0 && <p className="muted small pad">Bots post for Huddle features and installed apps. Manage apps in Admin → Apps.</p>}
      </div>
      {demoting && <DemoteToGuestDialog member={demoting} onClose={() => setDemoting(null)} onDone={() => void refreshMembers()} />}
      <dl className="role-legend">
        {ROLES.map((r) => (
          <div key={r}>
            <dt>{r}</dt>
            <dd>{ROLE_HELP[r]}</dd>
          </div>
        ))}
      </dl>

      <h3 className="section-title">Pending invites</h3>
      {invites.length === 0 ? (
        <p className="muted">No pending invites.</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Invite</th>
                <th>Role</th>
                <th>Expires</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {invites.map((i) => (
                <tr key={i.id}>
                  <td>{i.email ?? <span className="muted">Shareable link</span>}</td>
                  <td>
                    <span className="tag">{i.role}</span>
                  </td>
                  <td className="muted small">{new Date(i.expiresAt).toLocaleDateString()}</td>
                  <td className="right">
                    <button
                      className="btn sm"
                      onClick={() => navigator.clipboard?.writeText(`${window.location.origin}/invite/${i.token}`)}
                      title="Copy invite link"
                    >
                      Copy link
                    </button>{' '}
                    <button className="btn sm danger-ghost" onClick={() => run(async () => (await api.revokeInvite(wid, i.id), loadInvites()))}>
                      Revoke
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {inviting && <InviteModal onClose={() => setInviting(false)} onInvited={loadInvites} />}
    </>
  );
}

function Channels() {
  const ask = useConfirm();
  const { wid, refreshChannels } = useWorkspace();
  const [list, setList] = useState<Channel[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const load = () => api.request<{ channels: Channel[] }>('GET', `/w/${wid}/admin/channels`).then((r) => setList(r.channels));
  useEffect(() => {
    load().catch((e) => setErr(errMsg(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wid]);

  async function run(fn: () => Promise<unknown>) {
    setErr(null);
    try {
      await fn();
      await Promise.all([load(), refreshChannels()]);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  if (!list) return <p className="muted">Loading…</p>;
  const shown = list.filter((c) => c.name.includes(q.toLowerCase()));
  return (
    <>
      <p className="muted">Every public and private channel in the workspace. Private channels' messages stay private — you only see their names here.</p>
      <div className="toolbar">
        <input placeholder="Filter channels" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {err && <div className="error-box">{err}</div>}
      <div className="table-wrap">
        <table className="table reflow">
          <thead>
            <tr>
              <th>Channel</th>
              <th>Members</th>
              <th title="New members join automatically">Default</th>
              <th title="Only admins can post">Admins-only posting</th>
              <th title="Overrides the workspace retention policy">Keep messages</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((c) => (
              <tr key={c.id} className={c.isArchived ? 'dim' : ''}>
                <td>
                  <b>
                    <span className="browse-name">
                      <Icon name={c.kind === 'private' ? 'lock' : 'hash'} size={14} /> {c.name}
                    </span>
                  </b>{' '}
                  {c.isArchived && <span className="tag">archived</span>}
                  {c.description && <div className="muted small">{c.description}</div>}
                </td>
                <td data-label="Members">{c.memberCount}</td>
                <td data-label="Default">
                  <Toggle
                    label={`Default channel ${c.name}`}
                    on={c.isDefault}
                    disabled={c.kind !== 'public' || c.isArchived}
                    onChange={(v) => run(() => api.updateChannel(wid, c.id, { isDefault: v }))}
                  />
                </td>
                <td data-label="Admins-only posting">
                  <Toggle
                    label={`Admins-only posting ${c.name}`}
                    on={c.postingPolicy === 'admins'}
                    disabled={c.isArchived}
                    onChange={(v) => run(() => api.updateChannel(wid, c.id, { postingPolicy: v ? 'admins' : 'everyone' }))}
                  />
                </td>
                <td data-label="Keep messages">
                  <ChannelRetentionCell channel={c} onChanged={() => load()} onError={setErr} />
                </td>
                <td className="right">
                  <button
                    className={`btn sm ${c.isArchived ? '' : 'danger-ghost'}`}
                    onClick={async () => {
                      if (!c.isArchived && !(await ask({ title: `Archive #${c.name}?`, body: 'It becomes read-only and leaves everyone’s sidebar.', confirmLabel: 'Archive', danger: true }))) return;
                      run(() => api.archiveChannel(wid, c.id, !c.isArchived));
                    }}
                  >
                    {c.isArchived ? 'Unarchive' : 'Archive'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ---------- Policies

type Draft = WorkspaceSettings & { name: string };

function Policies({ groups }: { groups: string[] }) {
  const ask = useConfirm();
  const aiConfigured = useInbox().ai.configured;
  const { wid, workspace, refreshWorkspace, me } = useWorkspace();
  const initial: Draft = useMemo(() => ({ ...workspace.settings, features: { ...workspace.settings.features }, name: workspace.name }), [workspace]);
  const [d, setD] = useState<Draft>(initial);
  const [domains, setDomains] = useState(initial.allowedEmailDomains.join(', '));
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setD(initial);
    setDomains(initial.allowedEmailDomains.join(', '));
  }, [initial]);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setOk(false);
    setD((x) => ({ ...x, [k]: v }));
  };
  const setFeature = (k: keyof WorkspaceSettings['features'], v: boolean) => {
    setOk(false);
    setD((x) => ({ ...x, features: { ...x.features, [k]: v } }));
  };

  const parsedDomains = domains
    .split(/[\s,]+/)
    .map((s) => s.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);

  const changes = useMemo(() => {
    const patch: Partial<WorkspaceSettings> = {};
    const cur = { ...d, allowedEmailDomains: parsedDomains };
    for (const k of Object.keys(workspace.settings) as (keyof WorkspaceSettings)[]) {
      if (JSON.stringify(cur[k]) !== JSON.stringify(workspace.settings[k])) (patch as any)[k] = cur[k];
    }
    return patch;
  }, [d, parsedDomains, workspace.settings]);
  const nameChanged = d.name.trim() !== workspace.name;
  const dirty = nameChanged || Object.keys(changes).length > 0;

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      await api.updateWorkspace(wid, { ...(nameChanged ? { name: d.name.trim() } : {}), ...(Object.keys(changes).length ? { settings: changes } : {}) });
      await refreshWorkspace();
      setOk(true);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const aud = (k: 'whoCanCreatePublicChannels' | 'whoCanCreatePrivateChannels' | 'whoCanInvite' | 'whoCanManageUserGroups') => (
    <select value={d[k]} onChange={(e) => set(k, e.target.value as never)}>
      <option value="everyone">Everyone (except guests)</option>
      {k !== 'whoCanManageUserGroups' && <option value="everyone_with_approval">Everyone, with admin approval</option>}
      <option value="admins">Admins only</option>
    </select>
  );

  const show = (title: string) => groups.includes(title);
  return (
    <div className="policies">
      <p className="muted">Each setting says exactly what it does. Nothing changes until you press Save, and every change is recorded in the audit log.</p>
      {show('Permissions') && <PresetCard />}

      <PolicyGroup show={show('General')} title="General">
        <Row title="Workspace name">
          <input value={d.name} onChange={(e) => set('name', e.target.value)} maxLength={80} />
        </Row>
        <Row title="Welcome message" hint="Shown once to people when they first open the workspace. Leave blank for none.">
          <textarea rows={3} value={d.welcomeMessage} onChange={(e) => set('welcomeMessage', e.target.value)} maxLength={2000} placeholder="e.g. Start in #general and say hi!" />
        </Row>
      </PolicyGroup>

      <PolicyGroup show={show('Permissions')} title="Permissions">
        <Row title="Who can create public channels">{aud('whoCanCreatePublicChannels')}</Row>
        <Row title="Who can create private channels">{aud('whoCanCreatePrivateChannels')}</Row>
        <Row title="Who can invite people" hint="Only admins can ever invite other admins. “With admin approval” lets members ask; admins approve in Requests.">
          {aud('whoCanInvite')}
        </Row>
        <Row title="Who can manage user groups" hint="Create, edit and delete groups like @design. Guests never can.">
          {aud('whoCanManageUserGroups')}
        </Row>
        <Row title="Allow direct messages" hint="Turn off to keep all conversation in channels.">
          <Toggle label="Allow direct messages" on={d.allowDirectMessages} onChange={(v) => set('allowDirectMessages', v)} />
        </Row>
        <Row title="Allow guests" hint="Guests only see the channels you add them to, can't browse, and can't invite.">
          <Toggle label="Allow guests" on={d.allowGuests} onChange={(v) => set('allowGuests', v)} />
        </Row>
        <Row title="Who can add guests to channels" hint="Guests only ever see the channels they're added to. Channel managers can be allowed to add guests to the channels they manage.">
          <select value={d.whoCanAddGuestsToChannels} disabled={!d.allowGuests} onChange={(e) => set('whoCanAddGuestsToChannels', e.target.value as WorkspaceSettings['whoCanAddGuestsToChannels'])}>
            <option value="admins">Workspace admins only</option>
            <option value="admins_and_managers">Admins and channel managers</option>
          </select>
        </Row>
        <Row title="Guest access ends" hint="The default for new guest invites. Whoever invited them is reminded 3 days before; admins can extend it in Members.">
          <select
            value={d.guestExpiryDays === null ? 'never' : String(d.guestExpiryDays)}
            disabled={!d.allowGuests}
            onChange={(e) => set('guestExpiryDays', e.target.value === 'never' ? null : Number(e.target.value))}
          >
            <option value="never">Never</option>
            <option value="7">After 7 days</option>
            <option value="30">After 30 days</option>
            <option value="90">After 90 days</option>
            {d.guestExpiryDays !== null && ![7, 30, 90].includes(d.guestExpiryDays) && <option value={String(d.guestExpiryDays)}>After {d.guestExpiryDays} days</option>}
          </select>
        </Row>
      </PolicyGroup>

      <PolicyGroup show={show('Messaging')} title="Messaging">
        <Row title="Editing messages" hint="How long after posting people can edit their own messages.">
          <select
            value={d.messageEditWindowMinutes === null ? 'always' : String(d.messageEditWindowMinutes)}
            onChange={(e) => set('messageEditWindowMinutes', e.target.value === 'always' ? null : Number(e.target.value))}
          >
            <option value="always">Any time</option>
            <option value="5">Up to 5 minutes</option>
            <option value="60">Up to 1 hour</option>
            <option value="1440">Up to 24 hours</option>
            <option value="0">Never</option>
          </select>
        </Row>
        <Row title="Who can see edit history" hint="Earlier versions of edited messages are kept (and follow message retention). Admins can always see them; owner exports include them.">
          <select value={d.whoCanViewEditHistory} onChange={(e) => set('whoCanViewEditHistory', e.target.value as WorkspaceSettings['whoCanViewEditHistory'])}>
            <option value="author_and_admins">The author and admins</option>
            <option value="everyone">Everyone who can see the message</option>
            <option value="admins">Only admins</option>
          </select>
        </Row>
        <Row title="Deleting messages">
          <select value={d.whoCanDeleteMessages} onChange={(e) => set('whoCanDeleteMessages', e.target.value as WorkspaceSettings['whoCanDeleteMessages'])}>
            <option value="author_and_admins">People can delete their own; admins can delete any</option>
            <option value="admins_only">Only admins can delete messages</option>
          </select>
        </Row>
        <Row
          title="Read receipts"
          hint="People can ask to see who has read an important message. On automatically for announcement channels and @channel by admins. Never on ordinary messages; only the sender and admins see who's read it."
        >
          <Toggle label="Read receipts" on={d.allowReadReceipts} onChange={(v) => set('allowReadReceipts', v)} />
        </Row>
        <GifPolicyRows value={d.gifs} onChange={(v) => set('gifs', v)} />
      </PolicyGroup>

      <PolicyGroup show={show('Notifications')} title="Notifications">
        <Row title="Default for new members" hint="What people are notified about when they join. Everyone can change their own in Notification preferences.">
          <select value={d.defaultNotifyLevel} onChange={(e) => set('defaultNotifyLevel', e.target.value as NotifyLevel)}>
            {NOTIFY_LEVELS.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
        </Row>
        <Row title="Quiet hours for new members" hint="New members only get notifications on weekdays, 9:00–18:00 in their own time zone, until they change it. Existing members aren't affected.">
          <Toggle label="Quiet hours for new members" on={d.defaultQuietHours} onChange={(v) => set('defaultQuietHours', v)} />
        </Row>
        <Row title="Large channels" hint="Posting @channel, @here or @everyone in a channel with more members than this asks for confirmation first.">
          <input type="number" min={2} max={100000} value={d.largeChannelSize} onChange={(e) => set('largeChannelSize', Math.max(2, Math.min(100000, Number(e.target.value) || 2)))} className="num" /> members
        </Row>
        <Row title="Who can notify everyone in large channels" hint="Use of @channel, @here and @everyone in large channels.">
          <select value={d.whoCanBroadcastInLargeChannels} onChange={(e) => set('whoCanBroadcastInLargeChannels', e.target.value as 'everyone' | 'admins')}>
            <option value="everyone">Everyone</option>
            <option value="admins">Admins only</option>
          </select>
        </Row>
      </PolicyGroup>

      <PolicyGroup show={show('Features')} title="Features" hint="Fewer features means a simpler workspace. Turning one off hides it for everyone; existing content is kept.">
        <Row title="Threads" hint="Reply to a message in a side conversation.">
          <Toggle label="Threads" on={d.features.threads} onChange={(v) => setFeature('threads', v)} />
        </Row>
        <Row title="Emoji reactions">
          <Toggle label="Reactions" on={d.features.reactions} onChange={(v) => setFeature('reactions', v)} />
        </Row>
        <Row title="Pinned messages">
          <Toggle label="Pins" on={d.features.pins} onChange={(v) => setFeature('pins', v)} />
        </Row>
        <Row
          title="AI summaries"
          hint={
            aiConfigured
              ? '“Summarize” in channels and threads, and “Catch me up” on Today, using Claude. Only messages the person can already see are sent.'
              : 'Needs this workspace’s Anthropic API key (Admin → AI). Until then the buttons stay hidden.'
          }
        >
          <Toggle label="AI summaries" on={d.aiSummaries} disabled={!aiConfigured} onChange={(v) => set('aiSummaries', v)} />
        </Row>
      </PolicyGroup>

      <PolicyGroup show={show('Files')} title="Files">
        <Row title="Allow file uploads">
          <Toggle label="File uploads" on={d.features.fileUploads} onChange={(v) => setFeature('fileUploads', v)} />
        </Row>
        <Row title="Maximum file size" hint="Per file, in megabytes.">
          <input type="number" min={1} max={1024} value={d.maxFileSizeMb} disabled={!d.features.fileUploads} onChange={(e) => set('maxFileSizeMb', Math.max(1, Number(e.target.value) || 1))} className="num" /> MB
        </Row>
      </PolicyGroup>

      <PolicyGroup show={show('Security & sign-up')} title="Security & sign-up">
        <OwnerOnlyNotice />
        <Row title="Allowed email domains" hint="Comma-separated, e.g. acme.com, acme.co.uk. Leave blank to allow any email. Applies to all new invites and joins." ownerOnly>
          <input value={domains} onChange={(e) => (setOk(false), setDomains(e.target.value))} placeholder="Any domain" />
        </Row>
        <Row title="Let people with these domains join without an invite" hint="They'll see this workspace on their workspace list once they've confirmed their email address." ownerOnly>
          <Toggle label="Auto-join" on={d.autoJoinAllowedDomains} disabled={parsedDomains.length === 0} onChange={(v) => set('autoJoinAllowedDomains', v)} />
        </Row>
        <SecurityPolicyRows value={d} onChange={(p) => (setOk(false), setD((x) => ({ ...x, ...p })))} readOnly={me.role !== 'owner'} />
        <ContactPolicyRows value={d} onChange={(p) => (setOk(false), setD((x) => ({ ...x, ...p })))} Row={Row} />
        <Row title="Recommend two-factor authentication" hint="Members without it are listed in Overview → Health, without being locked out. Turn on “Require” above to enforce it.">
          <Toggle label="Recommend two-factor authentication" on={d.recommend2fa} disabled={d.require2fa} onChange={(v) => set('recommend2fa', v)} />
        </Row>
      </PolicyGroup>

      <PolicyGroup show={show('Retention')} title="Retention">
        <Row title="Keep messages" hint="Older messages and their files are permanently deleted every hour. Applies to all channels and DMs, except channels with their own setting (Admin → Channels)." ownerOnly>
          <select
            value={d.messageRetentionDays === null ? 'forever' : String(d.messageRetentionDays)}
            onChange={(e) => set('messageRetentionDays', e.target.value === 'forever' ? null : Number(e.target.value))}
          >
            <option value="forever">Forever</option>
            <option value="30">30 days</option>
            <option value="90">90 days</option>
            <option value="365">1 year</option>
            <option value="730">2 years</option>
            {d.messageRetentionDays !== null && ![30, 90, 365, 730].includes(d.messageRetentionDays) && (
              <option value={String(d.messageRetentionDays)}>{d.messageRetentionDays} days</option>
            )}
          </select>
        </Row>
      </PolicyGroup>

      {(dirty || ok || err) && (
      <div className={`save-bar ${dirty ? 'show' : ''}`}>
        {err && <span className="error-text">{err}</span>}
        {ok && !dirty && (
          <span className="ok-text">
            <Icon name="checkCircle" size={14} /> Saved
          </span>
        )}
        {dirty && <span>You have unsaved changes</span>}
        <div className="grow" />
        <button className="btn ghost" disabled={!dirty} onClick={() => (setD(initial), setDomains(initial.allowedEmailDomains.join(', ')))}>
          Discard
        </button>
        <button
          className="btn primary"
          disabled={!dirty || busy}
          onClick={async () => {
            if (changes.messageRetentionDays != null && !(await ask({ title: 'Delete older messages?', body: `Messages older than ${changes.messageRetentionDays} days will be permanently deleted.`, confirmLabel: 'Save and delete', danger: true }))) return;
            save();
          }}
        >
          Save changes
        </button>
      </div>
      )}
    </div>
  );
}

function PolicyGroup({ title, hint, children, show = true }: { title: string; hint?: string; children: ReactNode; show?: boolean }) {
  if (!show) return null;
  return (
    <section className="card policy-group">
      <h3>{title}</h3>
      {hint && <p className="muted small">{hint}</p>}
      {children}
    </section>
  );
}

function Row({ title, hint, children, ownerOnly }: { title: string; hint?: string; children: ReactNode; ownerOnly?: boolean }) {
  // harden: owner-only policies are read-only for admins.
  const { me } = useWorkspace();
  const locked = !!ownerOnly && me.role !== 'owner';
  return (
    <div className={`setting-row${locked ? ' locked' : ''}`}>
      <div>
        <b>{title}</b> {ownerOnly && <OwnerOnlyTag />}
        {hint && <div className="hint">{hint}</div>}
      </div>
      <div className="setting-control">
        <OwnerLock locked={locked}>{children}</OwnerLock>
      </div>
    </div>
  );
}

// ---------- Audit

const ACTION_LABELS: Record<string, string> = {
  'workspace.created': 'created the workspace',
  'workspace.updated': 'changed workspace settings',
  'workspace.exported': 'exported workspace data',
  ...DATAIO_AUDIT_LABELS,
  ...SSO_AUDIT_LABELS,
  ...SCALE_AUDIT_LABELS,
  'member.joined': 'joined',
  'member.left': 'left the workspace',
  'member.role_changed': 'changed a role',
  'member.deactivated': 'deactivated a member',
  'member.reactivated': 'reactivated a member',
  'invite.created': 'created an invite',
  'invite.revoked': 'revoked an invite',
  'channel.created': 'created a channel',
  'channel.updated': 'updated a channel',
  'channel.archived': 'archived a channel',
  'channel.unarchived': 'unarchived a channel',
  'channel.members_added': 'added people to a channel',
  'channel.member_removed': 'removed someone from a channel',
  'message.deleted_by_admin': "deleted someone else's message",
  'group.created': 'created a user group',
  'group.updated': 'updated a user group',
  'group.deleted': 'deleted a user group',
  'file.deleted_by_admin': "deleted someone else's file",
  'emoji.added': 'added a custom emoji',
  'emoji.removed': 'removed a custom emoji',
  // auth
  'security.policy_changed': 'changed security policies',
  'security.2fa_enabled': 'turned on two-factor authentication',
  'security.2fa_disabled': 'turned off two-factor authentication',
  'security.recovery_codes_regenerated': 'made new 2FA recovery codes',
  'security.password_changed': 'changed their password',
  'security.password_set': 'set a password',
  'security.password_reset': 'reset their password by email',
  'security.email_changed': 'changed their email address',
  'security.sessions_revoked': 'signed out their other devices',
  'member.sessions_revoked': 'signed a member out everywhere',
  // control
  'workspace.preset_applied': 'applied a policy preset',
  'request.created': 'made a request',
  'request.approved': 'approved a request',
  'request.denied': 'denied a request',
  'request.cancelled': 'withdrew a request',
  'member.guest_expired': "ended a guest's access (expired)",
  'member.guest_expiry_changed': "changed a guest's access period",
  'channel.retention_changed': 'changed how long a channel keeps messages',
  'health.fixed': 'fixed a health check finding',
  // platform
  'ai.key_set': 'saved the Anthropic API key',
  'ai.key_cleared': 'removed the Anthropic API key',
};

function Audit() {
  const { wid, memberMap } = useWorkspace();
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const more = !!cursor;
  // scale: cursor pages (stable while new entries arrive)
  const load = async (after?: string | null) => {
    const r = await api.auditLogPage(wid, { limit: 100, cursor: after ?? null });
    setEntries((l) => [...(after ? l ?? [] : []), ...r.entries]);
    setCursor(r.nextCursor);
  };
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wid]);

  function describe(e: AuditEntry) {
    const md = e.metadata as Record<string, any>;
    const target = e.targetType === 'user' && e.targetId ? memberMap.get(e.targetId)?.displayName : null;
    const bits: string[] = [];
    if (md.name) bits.push(`#${md.name}`);
    if (target && e.targetId !== e.actorId) bits.push(target);
    if (md.from && md.to) bits.push(`${md.from} → ${md.to}`);
    if (md.email) bits.push(md.email);
    if (md.role && e.action !== 'member.role_changed') bits.push(`as ${md.role}`);
    if (md.via) bits.push(`via ${md.via}`);
    if (md.preset) bits.push(md.preset);
    if (md.summary) bits.push(md.summary);
    if (md.settings)
      for (const [k, v] of Object.entries(md.settings as Record<string, unknown>)) {
        const label = k.replace(/([A-Z])/g, ' $1').toLowerCase();
        if (v && typeof v === 'object' && !Array.isArray(v))
          bits.push(Object.entries(v as Record<string, boolean>).map(([f, on]) => `${f}: ${on ? 'on' : 'off'}`).join(', '));
        else bits.push(`${label}: ${v === null ? 'none' : Array.isArray(v) ? v.join(', ') || 'any' : String(v)}`);
      }
    return bits.join(' · ');
  }

  if (!entries) return <p className="muted">Loading…</p>;
  return (
    <>
      <p className="muted">Who changed what, and when. Kept for the life of the workspace.</p>
      <AuditExportBar />
      {entries.length === 0 && <Empty icon="scroll" title="No activity yet" />}
      <ul className="audit-list">
        {entries.map((e) => (
          <li key={e.id}>
            <span className="audit-time" title={fullLabel(e.createdAt)}>
              {relLabel(e.createdAt)}
            </span>
            <span className="grow">
              <b>{e.actorName ?? 'System'}</b> {ACTION_LABELS[e.action] ?? e.action}
              <span className="muted small"> {describe(e)}</span>
            </span>
          </li>
        ))}
      </ul>
      {more && (
        <button className="btn" onClick={() => load(cursor)}>
          Load more
        </button>
      )}
    </>
  );
}
