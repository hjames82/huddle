import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  APP_EVENT_LIST,
  APP_EVENT_TYPES,
  isAdmin,
  type AppDetail,
  type AppEventType,
  type DeliveryInfo,
  type IncomingWebhookInfo,
  type Scope,
} from '@huddle/shared';
import { api, API_URL, errMsg } from '../../lib/api';
import { fullLabel, relLabel } from '../../lib/time';
import { useWorkspace } from '../../state/workspace';
import { Button } from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { Tag } from '../../components/ui/Badge';
import { Tabs } from '../../components/ui/Tabs';
import { SettingRow, Switch, TextArea, TextField } from '../../components/ui/Field';
import { useConfirm } from '../../components/ui/Confirm';
import { useToast } from '../../components/ui/Toast';
import { Empty } from '../../components/Empty';
import { AppIcon } from '../../components/apps/Blocks';
import { CopyField, ScopeChips, ScopePicker, SecretOnce } from '../../components/apps/bits';

type Section = 'basic' | 'install' | 'events' | 'interactivity' | 'webhooks' | 'log';

/** One app's settings: credentials, permissions & install, events, interactivity & commands, webhooks, delivery log. */
export function AppSettingsPage() {
  const { appId = '', section = 'basic' } = useParams();
  const { wid } = useWorkspace();
  const nav = useNavigate();
  const [a, setA] = useState<AppDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const reload = useCallback(() => api.getApp(wid, appId).then((r) => setA(r.app)).catch((e) => setErr(errMsg(e))), [wid, appId]);
  useEffect(() => {
    reload();
  }, [reload]);
  const tab = (['basic', 'install', 'events', 'interactivity', 'webhooks', 'log'].includes(section) ? section : 'basic') as Section;

  if (!a) return <div className="pane page">{err ? <div className="error-box inset">{err}</div> : <p className="muted page-body">Loading…</p>}</div>;
  return (
    <div className="pane page app-settings">
      <header className="page-head">
        <Link to={`/w/${wid}/apps`} className="icon-btn" aria-label="Back to apps" data-tooltip="Back to apps">
          <Icon name="back" size={18} />
        </Link>
        <AppIcon emoji={a.iconEmoji} color={a.iconColor} size={28} />
        <h1>{a.name}</h1>
        {a.installation?.status === 'active' ? <Tag tone="accent">Installed</Tag> : a.installation?.status === 'pending' ? <Tag tone="warn">Waiting for approval</Tag> : <Tag>Not installed</Tag>}
        <div className="grow" />
        <Link className="btn sm ghost" to="/developers">
          API docs
        </Link>
      </header>
      <div className="page-sub">
        <Tabs<Section>
          label="App settings"
          value={tab}
          onChange={(v) => nav(`/w/${wid}/apps/${appId}/${v}`, { replace: true })}
          items={[
            { id: 'basic', label: 'Basic info' },
            { id: 'install', label: 'Permissions & install' },
            { id: 'events', label: 'Events' },
            { id: 'interactivity', label: 'Interactivity & commands' },
            { id: 'webhooks', label: 'Incoming webhooks' },
            { id: 'log', label: 'Delivery log' },
          ]}
        />
      </div>
      <div className="page-body app-settings-body">
        {err && <div className="error-box">{err}</div>}
        {tab === 'basic' && <BasicInfo a={a} onChange={setA} />}
        {tab === 'install' && <InstallSection a={a} onChange={setA} reload={reload} />}
        {tab === 'events' && <EventsSection a={a} onChange={setA} />}
        {tab === 'interactivity' && <InteractivitySection a={a} onChange={setA} reload={reload} />}
        {tab === 'webhooks' && <WebhooksSection a={a} />}
        {tab === 'log' && <DeliveryLog a={a} />}
      </div>
    </div>
  );
}

function useRun() {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async (name: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(name);
    setErr(null);
    try {
      await fn();
      if (ok) toast(ok, 'success');
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  };
  return { busy, err, run, setErr };
}

function BasicInfo({ a, onChange }: { a: AppDetail; onChange: (a: AppDetail) => void }) {
  const { wid } = useWorkspace();
  const nav = useNavigate();
  const ask = useConfirm();
  const { busy, err, run } = useRun();
  const [name, setName] = useState(a.name);
  const [description, setDescription] = useState(a.description);
  const [emoji, setEmoji] = useState(a.iconEmoji ?? '');
  const [secret, setSecret] = useState<{ which: string; value: string } | null>(null);
  const dirty = name !== a.name || description !== a.description || emoji !== (a.iconEmoji ?? '');
  return (
    <div className="stack-lg">
      {err && <div className="error-box">{err}</div>}
      <section className="card">
        <h3>Display information</h3>
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            run('save', async () => onChange((await api.updateApp(wid, a.id, { name: name.trim(), description: description.trim(), iconEmoji: emoji.trim() || null })).app), 'Saved');
          }}
        >
          <div className="app-create-row">
            <TextField label="Icon" value={emoji} maxLength={8} onChange={(e) => setEmoji(e.target.value)} className="input app-emoji-input" />
            <TextField label="App name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </div>
          <TextArea label="Description" value={description} rows={3} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
          <div className="form-actions">
            <Button type="submit" variant="primary" disabled={!dirty || !name.trim() || busy !== null}>
              Save changes
            </Button>
          </div>
        </form>
      </section>
      <section className="card">
        <h3>App credentials</h3>
        <p className="muted small">Your app uses these to install itself (OAuth) and to check that requests really come from Broken. Secrets are only shown once.</p>
        <CopyField label="App ID" value={a.id} />
        <CopyField label="Client ID" value={a.clientId} />
        <SettingRow title="Client secret" description={<code>{a.clientSecretHint}</code>}>
          <Button size="sm" disabled={busy !== null} onClick={() => run('client', async () => setSecret({ which: 'Client secret', value: (await api.regenerateAppSecret(wid, a.id, 'client')).secret }))}>
            Regenerate
          </Button>
        </SettingRow>
        <SettingRow title="Signing secret" description={<>Verify the X-Huddle-Signature header with it. <code>{a.signingSecretHint}</code></>}>
          <Button
            size="sm"
            disabled={busy !== null}
            onClick={async () => {
              if (await ask({ title: 'Regenerate the signing secret?', body: 'Requests are signed with the new secret right away. Update your app first, or it will reject them.', confirmLabel: 'Regenerate', danger: true }))
                run('signing', async () => setSecret({ which: 'Signing secret', value: (await api.regenerateAppSecret(wid, a.id, 'signing')).secret }));
            }}
          >
            Regenerate
          </Button>
        </SettingRow>
        {secret && <SecretOnce label={`New ${secret.which.toLowerCase()}`} value={secret.value} />}
      </section>
      <section className="card danger-zone">
        <h3>Delete app</h3>
        <p className="muted small">Removes it from every workspace it’s installed in. Its tokens, webhooks and commands stop working; its messages stay.</p>
        <Button
          variant="danger-ghost"
          onClick={async () => {
            if (await ask({ title: `Delete ${a.name}?`, body: 'This can’t be undone.', confirmLabel: 'Delete app', danger: true })) run('delete', async () => (await api.deleteApp(wid, a.id), nav(`/w/${wid}/apps`)));
          }}
        >
          Delete app
        </Button>
      </section>
    </div>
  );
}

function InstallSection({ a, onChange, reload }: { a: AppDetail; onChange: (a: AppDetail) => void; reload: () => void }) {
  const { wid } = useWorkspace();
  const { busy, err, run } = useRun();
  const [scopes, setScopes] = useState<Scope[]>(a.botScopes);
  const [redirects, setRedirects] = useState(a.redirectUrls.join('\n'));
  const [token, setToken] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const scopesDirty = scopes.slice().sort().join() !== a.botScopes.slice().sort().join();
  const redirectsDirty = redirects.trim() !== a.redirectUrls.join('\n');
  const installed = a.installation?.status === 'active';
  const needsReinstall = installed && a.botScopes.some((s) => !a.installation!.scopes.includes(s));
  const installUrl = `${window.location.origin}/oauth/authorize?${new URLSearchParams({ clientId: a.clientId, scope: a.botScopes.join(' '), ...(a.redirectUrls[0] ? { redirectUri: a.redirectUrls[0] } : {}) })}`;

  const install = () =>
    run('install', async () => {
      const r = await api.installApp(wid, a.id);
      if (r.status === 'pending') setNote('An admin needs to approve this app. You’ll get the bot token once they do and you install it again.');
      else setToken(r.botToken ?? null);
      reload();
    });

  return (
    <div className="stack-lg">
      {err && <div className="error-box">{err}</div>}
      <section className="card">
        <div className="integration-head">
          <h3 className="grow">Install to this workspace</h3>
          {installed && <Tag tone="accent">Installed</Tag>}
        </div>
        {installed ? (
          <>
            <p className="muted small">
              Installed {relLabel(a.installation!.createdAt)}
              {a.installation!.installedByName ? ` by ${a.installation!.installedByName}` : ''}. The bot posts as <b>{a.name}</b> and only sees conversations people add it to.
            </p>
            <div className="muted small">
              Granted: <ScopeChips scopes={a.installation!.scopes} />
            </div>
            <SettingRow title="Bot token" description={a.installation!.botTokenHint ? <code>{a.installation!.botTokenHint}</code> : 'No token yet'}>
              <Button size="sm" disabled={busy !== null} onClick={() => run('token', async () => setToken((await api.regenerateBotToken(wid, a.id)).botToken))}>
                {a.installation!.botTokenHint ? 'Regenerate' : 'Create token'}
              </Button>
              {needsReinstall && (
                <Button size="sm" variant="primary" disabled={busy !== null} onClick={install}>
                  Reinstall with new permissions
                </Button>
              )}
            </SettingRow>
          </>
        ) : (
          <>
            <p className="muted small">Installing adds the app’s bot to this workspace and gives you a bot token (hdb_…) for the API.</p>
            <Button variant="primary" icon="download" disabled={busy !== null || !a.botScopes.length} onClick={install}>
              {busy === 'install' ? 'Installing…' : 'Install to workspace'}
            </Button>
          </>
        )}
        {note && <div className="inline-notice">{note}</div>}
        {token && (
          <SecretOnce label="Bot token" value={token}>
            <pre className="code-sample">{`curl -X POST ${API_URL || window.location.origin}/api/v1/auth.test \\\n  -H "Authorization: Bearer ${token}"`}</pre>
          </SecretOnce>
        )}
      </section>

      <section className="card">
        <h3>Bot permissions (scopes)</h3>
        <p className="muted small">What the app’s bot may do. Changes take effect when the app is installed again.</p>
        <ScopePicker value={scopes} onChange={setScopes} />
        <div className="form-actions">
          <Button variant="primary" disabled={!scopesDirty || busy !== null} onClick={() => run('scopes', async () => onChange((await api.updateApp(wid, a.id, { botScopes: scopes })).app), 'Permissions saved')}>
            Save permissions
          </Button>
        </div>
      </section>

      <section className="card">
        <h3>OAuth & distribution</h3>
        <p className="muted small">Let other workspaces install the app through the OAuth 2.0 flow. Broken redirects back to one of these URLs (exact match) with a single-use code; exchange it at /api/oauth/token.</p>
        <TextArea label="Redirect URLs (one per line)" rows={3} value={redirects} onChange={(e) => setRedirects(e.target.value)} placeholder="https://example.com/huddle/oauth/callback" />
        <div className="form-actions">
          <Button
            disabled={!redirectsDirty || busy !== null}
            onClick={() => run('redirects', async () => onChange((await api.updateApp(wid, a.id, { redirectUrls: redirects.split('\n').map((s) => s.trim()).filter(Boolean) })).app), 'Redirect URLs saved')}
          >
            Save redirect URLs
          </Button>
        </div>
        <SettingRow title="Allow other workspaces to install this app" description="Off: only this workspace can install it.">
          <Switch on={a.distributed} label="Distribute app" onChange={(v) => run('dist', async () => onChange((await api.updateApp(wid, a.id, { distributed: v })).app))} />
        </SettingRow>
        <CopyField label="Install link" value={installUrl} />
      </section>
    </div>
  );
}

function EventsSection({ a, onChange }: { a: AppDetail; onChange: (a: AppDetail) => void }) {
  const { wid } = useWorkspace();
  const { busy, err, run } = useRun();
  const [url, setUrl] = useState(a.eventRequestUrl ?? '');
  const [types, setTypes] = useState<AppEventType[]>(a.eventTypes);
  const dirty = types.slice().sort().join() !== a.eventTypes.slice().sort().join();
  const granted = a.installation?.scopes ?? a.botScopes;
  return (
    <div className="stack-lg">
      {err && <div className="error-box">{err}</div>}
      {a.eventsDisabledAt && (
        <div className="error-box">
          Events were turned off {relLabel(a.eventsDisabledAt)} because deliveries kept failing. Fix your endpoint and save the Request URL again to turn them back on.
        </div>
      )}
      <section className="card">
        <h3>Request URL</h3>
        <p className="muted small">
          Broken POSTs events here, signed with your signing secret. When you save, it sends <code>{'{"type":"url_verification","challenge":"…"}'}</code> — answer with the challenge.
        </p>
        <form
          className="secret-edit"
          onSubmit={(e) => {
            e.preventDefault();
            run('url', async () => onChange((await api.setAppEventUrl(wid, a.id, url.trim() || null)).app), url.trim() ? 'Verified and saved' : 'Request URL removed');
          }}
        >
          <input className="input grow" type="url" aria-label="Request URL" placeholder="https://example.com/huddle/events" value={url} onChange={(e) => setUrl(e.target.value)} />
          <Button type="submit" variant="primary" disabled={busy !== null || url.trim() === (a.eventRequestUrl ?? '')}>
            {busy === 'url' ? 'Verifying…' : 'Verify & save'}
          </Button>
        </form>
        {a.eventUrlVerifiedAt && a.eventRequestUrl && (
          <p className="ok-text small">
            <Icon name="checkCircle" size={14} /> Verified {relLabel(a.eventUrlVerifiedAt)}
          </p>
        )}
      </section>
      <section className="card">
        <h3>Subscribe to events</h3>
        <p className="muted small">The bot only receives events from conversations it is a member of. Each event needs the scope shown.</p>
        <div className="event-list">
          {APP_EVENT_LIST.map((t) => {
            const need = APP_EVENT_TYPES[t].scope;
            const missing = need && !granted.includes(need);
            return (
              <label key={t} className="scope-row">
                <input type="checkbox" checked={types.includes(t)} onChange={() => setTypes((l) => (l.includes(t) ? l.filter((x) => x !== t) : [...l, t]))} />
                <span>
                  <code>{t}</code> {need && <span className={`scope-chip ${missing ? 'missing' : ''}`}>{need}</span>}
                  <span className="hint">{APP_EVENT_TYPES[t].description}</span>
                </span>
              </label>
            );
          })}
        </div>
        <div className="form-actions">
          <Button variant="primary" disabled={!dirty || busy !== null} onClick={() => run('types', async () => onChange((await api.updateApp(wid, a.id, { eventTypes: types })).app), 'Subscriptions saved')}>
            Save subscriptions
          </Button>
        </div>
      </section>
    </div>
  );
}

function InteractivitySection({ a, onChange, reload }: { a: AppDetail; onChange: (a: AppDetail) => void; reload: () => void }) {
  const { wid } = useWorkspace();
  const ask = useConfirm();
  const { busy, err, run } = useRun();
  const [url, setUrl] = useState(a.interactivityUrl ?? '');
  const [cmd, setCmd] = useState({ command: '', url: '', description: '', usageHint: '' });
  return (
    <div className="stack-lg">
      {err && <div className="error-box">{err}</div>}
      <section className="card">
        <h3>Interactivity</h3>
        <p className="muted small">When someone clicks a button or picks an option in one of the app’s messages, Broken POSTs a signed block_actions payload here, with a response URL.</p>
        <form className="secret-edit" onSubmit={(e) => (e.preventDefault(), run('url', async () => onChange((await api.updateApp(wid, a.id, { interactivityUrl: url.trim() || null })).app), 'Saved'))}>
          <input className="input grow" type="url" aria-label="Interactivity URL" placeholder="https://example.com/huddle/interactive" value={url} onChange={(e) => setUrl(e.target.value)} />
          <Button type="submit" variant="primary" disabled={busy !== null || url.trim() === (a.interactivityUrl ?? '')}>
            Save
          </Button>
        </form>
      </section>
      <section className="card">
        <h3>Slash commands</h3>
        <p className="muted small">
          Commands show in the <code>/</code> menu with the app’s icon once it’s installed with the <code>commands</code> scope. You have 3 seconds to answer; use the response URL for anything slower.
        </p>
        {a.commands.length === 0 ? (
          <p className="muted">No commands yet.</p>
        ) : (
          <ul className="cmd-list">
            {a.commands.map((c) => (
              <li key={c.id}>
                <code>
                  /{c.command}
                  {c.usageHint ? ` ${c.usageHint}` : ''}
                </code>
                <span className="grow muted small">
                  {c.description} · {c.url}
                </span>
                <Button
                  size="sm"
                  variant="danger-ghost"
                  onClick={async () => {
                    if (await ask({ title: `Remove /${c.command}?`, confirmLabel: 'Remove', danger: true })) run('del', async () => (await api.deleteAppCommand(wid, a.id, c.id), reload()));
                  }}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="form cmd-form"
          onSubmit={(e) => {
            e.preventDefault();
            run('add', async () => (await api.addAppCommand(wid, a.id, { ...cmd, command: cmd.command.replace(/^\//, '') }), setCmd({ command: '', url: '', description: '', usageHint: '' }), reload()), 'Command added');
          }}
        >
          <div className="two-col">
            <TextField label="Command" placeholder="/deploy" value={cmd.command} onChange={(e) => setCmd({ ...cmd, command: e.target.value })} />
            <TextField label="Request URL" placeholder="https://example.com/huddle/commands" value={cmd.url} onChange={(e) => setCmd({ ...cmd, url: e.target.value })} />
            <TextField label="Description" placeholder="Deploy a service" value={cmd.description} onChange={(e) => setCmd({ ...cmd, description: e.target.value })} />
            <TextField label="Usage hint" placeholder="[service] [env]" value={cmd.usageHint} onChange={(e) => setCmd({ ...cmd, usageHint: e.target.value })} />
          </div>
          <div className="form-actions">
            <Button type="submit" variant="primary" disabled={!cmd.command.trim() || !cmd.url.trim() || busy !== null}>
              Add command
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}

function WebhooksSection({ a }: { a: AppDetail }) {
  const { wid, channels, me } = useWorkspace();
  const ask = useConfirm();
  const { busy, err, run } = useRun();
  const [hooks, setHooks] = useState<IncomingWebhookInfo[] | null>(null);
  const [channelId, setChannelId] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  const load = useCallback(() => api.appWebhooks(wid, a.id).then((r) => setHooks(r.webhooks)), [wid, a.id]);
  useEffect(() => {
    load().catch(() => setHooks([]));
  }, [load]);
  const has = a.installation?.status === 'active' && a.installation.scopes.includes('incoming-webhook');
  const rooms = channels.filter((c) => (c.kind === 'public' || c.kind === 'private') && !c.isArchived);
  return (
    <div className="stack-lg">
      {err && <div className="error-box">{err}</div>}
      <section className="card">
        <h3>Incoming webhooks</h3>
        <p className="muted small">
          A secret URL that posts to one channel as the app: <code>{'POST {"text": "…", "blocks": […]}'}</code>. Anyone with the URL can post, so keep it secret.
        </p>
        {!has ? (
          <div className="inline-notice">Add the incoming-webhook scope and install the app first.</div>
        ) : (
          <form className="secret-edit" onSubmit={(e) => (e.preventDefault(), run('add', async () => (setCreated((await api.createWebhook(wid, { appId: a.id, channelId })).url), load())))}>
            <span className="select grow">
              <select aria-label="Channel" value={channelId} onChange={(e) => setChannelId(e.target.value)}>
                <option value="">Pick a channel…</option>
                {rooms.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))}
              </select>
            </span>
            <Button type="submit" variant="primary" disabled={!channelId || busy !== null || me.role === 'guest'}>
              Add webhook
            </Button>
          </form>
        )}
        {created && (
          <SecretOnce label="Webhook URL" value={created}>
            <pre className="code-sample">{`curl -X POST -H 'Content-Type: application/json' \\\n  -d '{"text":"Hello from a webhook"}' \\\n  ${created}`}</pre>
          </SecretOnce>
        )}
        {hooks && hooks.length > 0 && (
          <ul className="cmd-list">
            {hooks.map((h) => (
              <li key={h.id}>
                <code>#{h.channelName}</code>
                <span className="grow muted small">
                  {h.hint} · added {relLabel(h.createdAt)} · {h.lastUsedAt ? `last used ${relLabel(h.lastUsedAt)}` : 'never used'}
                </span>
                <Button
                  size="sm"
                  variant="danger-ghost"
                  onClick={async () => {
                    if (await ask({ title: 'Revoke this webhook?', body: 'Anything still using the URL will get a 404.', confirmLabel: 'Revoke', danger: true })) run('rm', async () => (await api.revokeWebhook(wid, h.id), load()));
                  }}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

const STATUS_TONE: Record<string, 'accent' | 'warn' | 'danger' | undefined> = { succeeded: 'accent', retrying: 'warn', pending: undefined, failed: 'danger' };

function DeliveryLog({ a }: { a: AppDetail }) {
  const { wid, me } = useWorkspace();
  const { busy, err, run } = useRun();
  const [list, setList] = useState<DeliveryInfo[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(() => api.appDeliveries(wid, a.id).then((r) => setList(r.deliveries)), [wid, a.id]);
  useEffect(() => {
    load().catch(() => setList([]));
  }, [load]);
  return (
    <div className="stack-lg">
      {err && <div className="error-box">{err}</div>}
      <div className="toolbar">
        <p className="muted grow small">The last 100 requests Broken sent to this app: events, URL checks, slash commands and button clicks.</p>
        <Button size="sm" icon="refresh" onClick={() => load()}>
          Refresh
        </Button>
      </div>
      {!list ? (
        <p className="muted">Loading…</p>
      ) : list.length === 0 ? (
        <Empty icon="scroll" title="Nothing sent yet">
          Deliveries show up here once the app gets events, commands or clicks.
        </Empty>
      ) : (
        <table className="table delivery-table">
          <thead>
            <tr>
              <th>When</th>
              <th>What</th>
              <th>Status</th>
              <th>HTTP</th>
              <th>Time</th>
              <th>Tries</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((d) => (
              <DeliveryRow
                key={d.id}
                d={d}
                open={open === d.id}
                onToggle={() => setOpen((o) => (o === d.id ? null : d.id))}
                onRedeliver={d.kind === 'event' && (a.canManage || isAdmin(me.role)) ? () => run(d.id, async () => (await api.redeliver(wid, a.id, d.id), await load()), 'Queued again') : undefined}
                busy={busy === d.id}
              />
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function DeliveryRow({ d, open, onToggle, onRedeliver, busy }: { d: DeliveryInfo; open: boolean; onToggle: () => void; onRedeliver?: () => void; busy: boolean }) {
  return (
    <>
      <tr className="delivery-row" data-status={d.status}>
        <td title={fullLabel(d.createdAt)}>{relLabel(d.createdAt)}</td>
        <td>
          <code>{d.eventType}</code> <span className="muted small">{d.kind === 'event' ? '' : d.kind.replace('_', ' ')}</span>
        </td>
        <td>
          <Tag tone={STATUS_TONE[d.status]}>{d.status}</Tag>
          {d.lastError && d.status !== 'succeeded' && <div className="muted small">{d.lastError}</div>}
          {d.nextAttemptAt && <div className="muted small">next try {fullLabel(d.nextAttemptAt)}</div>}
        </td>
        <td>{d.lastStatus ?? '—'}</td>
        <td>{d.responseMs !== null ? `${d.responseMs} ms` : '—'}</td>
        <td>{d.attempts}</td>
        <td className="delivery-actions">
          <Button size="sm" variant="ghost" onClick={onToggle} aria-expanded={open}>
            {open ? 'Hide' : 'Payload'}
          </Button>
          {onRedeliver && (
            <Button size="sm" disabled={busy} onClick={onRedeliver}>
              Redeliver
            </Button>
          )}
        </td>
      </tr>
      {open && (
        <tr className="delivery-payload">
          <td colSpan={7}>
            <pre className="code-sample">{JSON.stringify(d.payload, null, 2)}</pre>
          </td>
        </tr>
      )}
    </>
  );
}
