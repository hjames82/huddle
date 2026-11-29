import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { AppSummary, Scope } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { relLabel } from '../../lib/time';
import { useWorkspace } from '../../state/workspace';
import { PageHead } from '../Discover';
import { Empty } from '../../components/Empty';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/ui/Button';
import { Tabs } from '../../components/ui/Tabs';
import { TextArea, TextField } from '../../components/ui/Field';
import { AppIcon } from '../../components/apps/Blocks';
import { ScopeChips, SecretOnce } from '../../components/apps/bits';

type Installed = AppSummary & { scopes: Scope[]; installedAt: string };

/** Apps: what's installed in this workspace, and the apps you build ("Build an app"). */
export function AppsPage() {
  const { wid, me } = useWorkspace();
  const nav = useNavigate();
  const [tab, setTab] = useState<'installed' | 'mine'>('installed');
  const [installed, setInstalled] = useState<Installed[] | null>(null);
  const [mine, setMine] = useState<AppSummary[] | null>(null);
  const [canCreate, setCanCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.appDirectory(wid).then((r) => setInstalled(r.apps)).catch((e) => setErr(errMsg(e)));
    if (me.role !== 'guest')
      api
        .listMyApps(wid)
        .then((r) => (setMine(r.apps), setCanCreate(r.canCreate)))
        .catch(() => setMine([]));
    else setMine([]);
  }, [wid, me.role]);

  return (
    <div className="pane page apps-page">
      <PageHead title="Apps" icon="apps">
        <Link className="btn sm ghost" to="/developers">
          API docs
        </Link>
        {canCreate && (
          <Button variant="primary" size="sm" icon="plus" onClick={() => setCreating(true)}>
            Build an app
          </Button>
        )}
      </PageHead>
      <div className="page-sub">
        <Tabs<'installed' | 'mine'>
          label="Apps"
          value={tab}
          onChange={setTab}
          items={[
            { id: 'installed', label: 'In this workspace', count: installed?.length ?? null },
            { id: 'mine', label: 'Built by you', count: mine?.length ?? null, hidden: me.role === 'guest' },
          ]}
        />
      </div>
      {err && <div className="error-box inset">{err}</div>}
      <div className="page-body">
        {tab === 'installed' &&
          (!installed ? (
            <p className="muted">Loading…</p>
          ) : installed.length === 0 ? (
            <Empty icon="apps" title="No apps yet">
              Apps post updates, answer slash commands and add buttons to messages. {canCreate ? 'Build one, or install one from its website.' : 'Ask an admin to add one.'}
            </Empty>
          ) : (
            <ul className="app-list">
              {installed.map((a) => (
                <li key={a.id} className="app-row">
                  <AppIcon emoji={a.iconEmoji} color={a.iconColor} size={40} />
                  <div className="grow">
                    <b>{a.name}</b>
                    <div className="muted small">{a.description || 'No description'}</div>
                    <ScopeChips scopes={a.scopes} />
                  </div>
                  <span className="muted small">Added {relLabel(a.installedAt)}</span>
                  {a.canManage && (
                    <Link className="btn sm" to={`/w/${wid}/apps/${a.id}`}>
                      Settings
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          ))}
        {tab === 'mine' &&
          (!mine ? (
            <p className="muted">Loading…</p>
          ) : mine.length === 0 ? (
            <Empty icon="code" title="You haven’t built an app yet" action={canCreate ? <Button variant="primary" onClick={() => setCreating(true)}>Build an app</Button> : undefined}>
              {canCreate ? 'An app gets a bot, tokens for the API, webhooks, slash commands and interactive messages.' : 'Only admins can create apps in this workspace.'}
            </Empty>
          ) : (
            <ul className="app-list">
              {mine.map((a) => (
                <li key={a.id} className="app-row">
                  <AppIcon emoji={a.iconEmoji} color={a.iconColor} size={40} />
                  <div className="grow">
                    <b>{a.name}</b>
                    <div className="muted small">{a.description || 'No description'}</div>
                  </div>
                  <Link className="btn sm" to={`/w/${wid}/apps/${a.id}`}>
                    Settings
                  </Link>
                </li>
              ))}
            </ul>
          ))}
      </div>
      {creating && <CreateAppModal onClose={() => setCreating(false)} onCreated={(id) => nav(`/w/${wid}/apps/${id}`)} />}
    </div>
  );
}

function CreateAppModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { wid } = useWorkspace();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [emoji, setEmoji] = useState('🤖');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<{ id: string; clientSecret: string; signingSecret: string } | null>(null);

  async function create() {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.createApp(wid, { name: name.trim(), description: description.trim(), iconEmoji: emoji.trim() || null });
      setDone({ id: r.app.id, clientSecret: r.clientSecret, signingSecret: r.signingSecret });
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  if (done)
    return (
      <Modal
        title="Your app is ready"
        onClose={() => onCreated(done.id)}
        footer={
          <Button variant="primary" onClick={() => onCreated(done.id)}>
            Continue to app settings
          </Button>
        }
      >
        <p className="muted">Keep these somewhere safe. You can generate new ones later from the app’s settings.</p>
        <SecretOnce label="Signing secret" value={done.signingSecret} />
        <SecretOnce label="Client secret" value={done.clientSecret} />
      </Modal>
    );

  return (
    <Modal
      title="Build an app"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!name.trim() || busy} onClick={create}>
            {busy ? 'Creating…' : 'Create app'}
          </Button>
        </>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create();
        }}
      >
        {err && <div className="error-box">{err}</div>}
        <div className="app-create-row">
          <TextField label="Icon" value={emoji} maxLength={8} onChange={(e) => setEmoji(e.target.value)} aria-label="Icon emoji" className="input app-emoji-input" />
          <TextField label="App name" value={name} maxLength={60} autoFocus onChange={(e) => setName(e.target.value)} placeholder="e.g. Deploybot" />
        </div>
        <TextArea label="Description" hint="Shown to people who install it." value={description} maxLength={500} rows={3} onChange={(e) => setDescription(e.target.value)} />
        <p className="muted small">The app gets its own bot user. It only sees conversations people add it to.</p>
      </form>
    </Modal>
  );
}
