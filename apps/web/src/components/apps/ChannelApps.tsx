import { useCallback, useEffect, useState } from 'react';
import { canManageChannel, isAdmin, type AppSummary, type Channel, type IncomingWebhookInfo } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { relLabel } from '../../lib/time';
import { useWorkspace } from '../../state/workspace';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/Confirm';
import { useToast } from '../ui/Toast';
import { AppIcon } from './Blocks';
import { SecretOnce } from './bits';

/**
 * Channel details → Integrations: apps in this conversation (add / remove the app's bot) and the
 * incoming webhooks that post here (add / revoke).
 */
export function ChannelApps({ channel, userIds, onMembers }: { channel: Channel; userIds: string[]; onMembers: (ids: string[]) => void }) {
  const { wid, me } = useWorkspace();
  const ask = useConfirm();
  const toast = useToast();
  const [apps, setApps] = useState<(AppSummary & { scopes: string[] })[]>([]);
  const [hooks, setHooks] = useState<IncomingWebhookInfo[]>([]);
  const [pick, setPick] = useState('');
  const [hookApp, setHookApp] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    const [d, h] = await Promise.all([api.appDirectory(wid), api.channelWebhooks(wid, channel.id)]);
    setApps(d.apps);
    setHooks(h.webhooks);
  }, [wid, channel.id]);
  useEffect(() => {
    load().catch(() => {});
  }, [load]);
  const canAdd = !!channel.isMember && me.role !== 'guest' && !channel.isArchived && channel.kind !== 'dm' && channel.kind !== 'group_dm';
  const inHere = apps.filter((a) => userIds.includes(a.botUserId));
  const addable = apps.filter((a) => !userIds.includes(a.botUserId));
  const webhookApps = apps.filter((a) => a.scopes.includes('incoming-webhook'));
  const canRemove = canManageChannel(me.role, me.userId, channel) && !channel.isDefault;

  async function run(fn: () => Promise<void>, ok?: string) {
    setErr(null);
    try {
      await fn();
      if (ok) toast(ok, 'success');
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  return (
    <div className="tab-body channel-apps">
      {err && <div className="error-box">{err}</div>}
      <h4 className="section-label">Apps in this conversation</h4>
      {inHere.length === 0 ? (
        <p className="muted small">No apps. An app only sees conversations it has been added to.</p>
      ) : (
        <ul className="app-list compact">
          {inHere.map((a) => (
            <li key={a.id} className="app-row">
              <AppIcon emoji={a.iconEmoji} color={a.iconColor} size={28} />
              <div className="grow">
                <b>{a.name}</b>
                <div className="muted small">{a.description}</div>
              </div>
              {canRemove && (
                <Button
                  size="sm"
                  variant="danger-ghost"
                  onClick={async () => {
                    if (await ask({ title: `Remove ${a.name} from this channel?`, confirmLabel: 'Remove', danger: true }))
                      run(async () => (await api.removeChannelMember(wid, channel.id, a.botUserId), onMembers(userIds.filter((u) => u !== a.botUserId))), `${a.name} removed`);
                  }}
                >
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canAdd && addable.length > 0 && (
        <form className="secret-edit" onSubmit={(e) => (e.preventDefault(), pick && run(async () => (onMembers((await api.addChannelMembers(wid, channel.id, [pick])).userIds), setPick('')), 'App added'))}>
          <span className="select grow">
            <select aria-label="App to add" value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">Add an app…</option>
              {addable.map((a) => (
                <option key={a.id} value={a.botUserId}>
                  {a.name}
                </option>
              ))}
            </select>
          </span>
          <Button type="submit" variant="primary" disabled={!pick}>
            Add
          </Button>
        </form>
      )}

      {channel.kind !== 'dm' && channel.kind !== 'group_dm' && (
        <>
          <h4 className="section-label">Incoming webhooks</h4>
          {hooks.length === 0 ? (
            <p className="muted small">No webhooks post here.</p>
          ) : (
            <ul className="cmd-list">
              {hooks.map((h) => (
                <li key={h.id}>
                  <b>{h.appName}</b>
                  <span className="grow muted small">
                    {h.hint} · {h.lastUsedAt ? `last used ${relLabel(h.lastUsedAt)}` : 'never used'}
                  </span>
                  {(isAdmin(me.role) || h.createdBy === me.userId) && (
                    <Button
                      size="sm"
                      variant="danger-ghost"
                      onClick={async () => {
                        if (await ask({ title: 'Revoke this webhook?', body: 'Anything still using its URL gets a 404.', confirmLabel: 'Revoke', danger: true })) run(async () => (await api.revokeWebhook(wid, h.id), await load()), 'Webhook revoked');
                      }}
                    >
                      Revoke
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {canAdd && webhookApps.length > 0 && (
            <form className="secret-edit" onSubmit={(e) => (e.preventDefault(), hookApp && run(async () => (setCreated((await api.createWebhook(wid, { appId: hookApp, channelId: channel.id })).url), await load())))}>
              <span className="select grow">
                <select aria-label="App for the webhook" value={hookApp} onChange={(e) => setHookApp(e.target.value)}>
                  <option value="">Add a webhook for…</option>
                  {webhookApps.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </span>
              <Button type="submit" disabled={!hookApp}>
                Create URL
              </Button>
            </form>
          )}
          {created && <SecretOnce label="Webhook URL" value={created} />}
        </>
      )}
    </div>
  );
}
