import { useEffect, useState } from 'react';
import { canExportChannel, normalizeDomains, type Channel, type ChannelIntegrations as Integrations } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { relLabel } from '../lib/time';
import { saveAuthed } from '../lib/dataio';
import { useWorkspace } from '../state/workspace';
import { Button } from './ui/Button';
import { SettingRow, Switch } from './ui/Field';
import { Tag } from './ui/Badge';
import { Icon } from './ui/Icon';
import { useConfirm } from './ui/Confirm';
import { useToast } from './ui/Toast';

/** Channel details → Integrations: RSS/Atom feeds, the channel's email address, and (admins) CSV export. */
export function ChannelIntegrations({ channel }: { channel: Channel }) {
  const { wid, me, memberMap } = useWorkspace();
  const toast = useToast();
  const ask = useConfirm();
  const [data, setData] = useState<Integrations | null>(null);
  const [url, setUrl] = useState('');
  const [domains, setDomains] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const isRoom = channel.kind === 'public' || channel.kind === 'private';

  const load = () =>
    api.channelIntegrations(wid, channel.id).then(
      (r) => (setData(r.integrations), setDomains(r.integrations.email?.allowedDomains.join(', ') ?? '')),
      (e) => setErr(errMsg(e)),
    );
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wid, channel.id]);

  async function act(name: string, fn: () => Promise<unknown>, ok?: string) {
    setBusy(name);
    setErr(null);
    try {
      await fn();
      await load();
      if (ok) toast(ok, 'success');
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  if (!data) return err ? <div className="error-box">{err}</div> : <p className="muted">Loading…</p>;
  const email = data.email;
  const domainList = normalizeDomains(domains.split(/[,\s]+/));

  return (
    <div className="form dataio-integrations">
      {err && <div className="error-box">{err}</div>}

      {isRoom && (
        <section aria-labelledby="feeds-h">
          <div className="integration-head">
            <span className="integration-icon" aria-hidden>
              <Icon name="globe" size={16} />
            </span>
            <h3 id="feeds-h" className="grow">
              RSS &amp; Atom feeds
            </h3>
          </div>
          <p className="muted small">New items are posted here by the Feeds app, about every 10 minutes. You can also type <code>/feed subscribe &lt;url&gt;</code>.</p>
          {data.feeds.length === 0 && <p className="muted small">No feeds yet.</p>}
          <ul className="dataio-list">
            {data.feeds.map((f) => (
              <li key={f.id}>
                <Icon name="globe" size={14} />
                <span className="grow">
                  <b>{f.title}</b>
                  <span className="muted small dataio-url"> {f.url}</span>
                  <span className="muted small">
                    {' '}
                    · added {relLabel(f.createdAt)}
                    {f.createdBy && memberMap.get(f.createdBy) ? ` by ${memberMap.get(f.createdBy)!.displayName}` : ''}
                    {f.lastItemAt ? ` · last post ${relLabel(f.lastItemAt)}` : ''}
                  </span>
                </span>
                {f.paused ? <Tag tone="danger">Paused</Tag> : f.lastError ? <Tag tone="warn">{f.lastError}</Tag> : null}
                {data.canManageFeeds && (
                  <Button size="sm" variant="ghost" icon="trash" aria-label={`Remove ${f.title}`} disabled={busy !== null} onClick={() => act('rm', () => api.removeChannelFeed(wid, channel.id, f.id), 'Feed removed')} />
                )}
              </li>
            ))}
          </ul>
          {data.canManageFeeds && (
            <form
              className="dataio-inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (url.trim()) act('add', async () => (await api.addChannelFeed(wid, channel.id, url.trim()), setUrl('')), 'Subscribed. New items will appear here.');
              }}
            >
              <input type="url" placeholder="https://example.com/feed.xml" aria-label="Feed address" value={url} onChange={(e) => setUrl(e.target.value)} />
              <Button type="submit" variant="primary" size="sm" disabled={!url.trim() || busy !== null}>
                {busy === 'add' ? 'Checking…' : 'Add feed'}
              </Button>
            </form>
          )}
        </section>
      )}

      {isRoom && (data.emailAvailable || email) && (
        <section aria-labelledby="email-h">
          <div className="integration-head">
            <span className="integration-icon" aria-hidden>
              <Icon name="mail" size={16} />
            </span>
            <h3 id="email-h" className="grow">
              Email address
            </h3>
            {email && <Tag tone={email.enabled ? 'accent' : undefined}>{email.enabled ? 'On' : 'Off'}</Tag>}
          </div>
          <p className="muted small">Emails sent to this address are posted here by the Email app, with the sender and subject. Attachments follow the workspace’s file rules.</p>
          {!email && !data.canManageEmail && <p className="muted small">An admin can give this channel an email address.</p>}
          {!email && data.canManageEmail && (
            <Button size="sm" variant="primary" icon="mail" disabled={busy !== null} onClick={() => act('create', () => api.setChannelEmail(wid, channel.id, {}), 'Email address created')}>
              Get an email address
            </Button>
          )}
          {email && email.address && (
            <div className="dataio-address">
              <code>{email.address}</code>
              <Button size="sm" icon="copy" onClick={() => navigator.clipboard?.writeText(email.address!).then(() => toast('Copied', 'success'))}>
                Copy
              </Button>
            </div>
          )}
          {email && !email.address && <p className="muted small">This channel has an email address{email.lastReceivedAt ? `; the last email arrived ${relLabel(email.lastReceivedAt)}` : ''}.</p>}
          {email && data.canManageEmail && (
            <>
              <SettingRow title="Accept emails" description={email.lastReceivedAt ? `Last email ${relLabel(email.lastReceivedAt)}` : 'Nothing received yet'}>
                <Switch label="Accept emails" on={email.enabled} disabled={busy !== null} onChange={(v) => act('toggle', () => api.setChannelEmail(wid, channel.id, { enabled: v }))} />
              </SettingRow>
              <label>
                Only accept email from
                <span className="dataio-inline-form">
                  <input placeholder="Anyone (or e.g. acme.com, partner.org)" value={domains} onChange={(e) => setDomains(e.target.value)} aria-invalid={domainList === null || undefined} />
                  <Button
                    size="sm"
                    disabled={domainList === null || busy !== null || (domainList ?? []).join(',') === email.allowedDomains.join(',')}
                    onClick={() => act('domains', () => api.setChannelEmail(wid, channel.id, { allowedDomains: domainList ?? [] }), 'Saved')}
                  >
                    Save
                  </Button>
                </span>
                <span className="hint">{domainList === null ? 'Use domains like example.com, separated by commas.' : 'Subdomains are included. Leave empty to accept anyone who knows the address.'}</span>
              </label>
              <div className="row-gap">
                <Button
                  size="sm"
                  icon="refresh"
                  disabled={busy !== null}
                  onClick={async () => {
                    if (await ask({ title: 'Get a new address?', body: 'The current address stops working at once.', confirmLabel: 'New address' }))
                      act('rotate', () => api.setChannelEmail(wid, channel.id, { rotate: true }), 'New address ready');
                  }}
                >
                  New address
                </Button>
                <Button
                  size="sm"
                  variant="danger-ghost"
                  icon="trash"
                  disabled={busy !== null}
                  onClick={async () => {
                    if (await ask({ title: 'Remove the email address?', body: 'Emails sent to it will be dropped.', confirmLabel: 'Remove', danger: true }))
                      act('remove', () => api.removeChannelEmail(wid, channel.id), 'Email address removed');
                  }}
                >
                  Remove
                </Button>
              </div>
            </>
          )}
        </section>
      )}

      {canExportChannel(me.role, channel) && (
        <section aria-labelledby="csv-h">
          <div className="integration-head">
            <span className="integration-icon" aria-hidden>
              <Icon name="download" size={16} />
            </span>
            <h3 id="csv-h" className="grow">
              Export
            </h3>
          </div>
          <p className="muted small">Download every message in this {isRoom ? 'channel' : 'conversation'} as a CSV spreadsheet. Admins only; recorded in the audit log.</p>
          <Button
            size="sm"
            icon="download"
            disabled={busy !== null}
            onClick={() => act('csv', () => saveAuthed(api.channelCsvUrl(wid, channel.id), `${isRoom ? channel.name : 'conversation'}.csv`))}
          >
            {busy === 'csv' ? 'Preparing…' : 'Download CSV'}
          </Button>
        </section>
      )}
    </div>
  );
}
