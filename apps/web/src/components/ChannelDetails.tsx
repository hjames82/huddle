import { useEffect, useRef, useState } from 'react';
import { canManageChannel, CHANNEL_COLORS, channelColor, isAdmin, type Channel, type FileItem, type Message, type NotifyLevel } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { usePeople } from '../state/people';
import { useSocketEvent } from '../state/socket';
import { Modal, ConfirmDialog } from './Modal';
import { Avatar } from './Avatar';
import { Empty } from './Empty';
import { FileRow } from './FileRow';
import { MessageItem } from './MessageItem';
import { EmojiPicker } from './EmojiPicker';
import { Icon } from './ui/Icon';
import { Tabs } from './ui/Tabs';
import { ChannelApps } from './apps/ChannelApps';
import { Switch } from './ui/Field';
import { useToast } from './ui/Toast';
import { ChannelRetentionRow } from './ChannelRetention';
import { ChannelIntegrations } from './ChannelIntegrations';
import { canAddGuestsToChannel, canExportChannel } from '@huddle/shared';
import { ConvertChannelRow, ConvertGroupDm, MemberActions, MemberTags } from './chan/ChanBits';
import { ClientChannelSettings } from './clients/ClientBits';

export type DetailsTab = 'about' | 'members' | 'settings' | 'notifications' | 'apps' | 'integrations';

/** Channel / conversation details: About, Members, Settings (icon, admin options) and Notifications. */
export function ChannelDetails({
  channel,
  initialTab = 'about',
  onClose,
  onChanged,
  onLeft,
}: {
  channel: Channel;
  initialTab?: DetailsTab;
  onClose: () => void;
  onChanged: (c: Channel) => void;
  onLeft: () => void;
}) {
  const { wid, me, members, memberMap, online, workspace } = useWorkspace();
  const { openProfile } = usePeople();
  const toast = useToast();
  const isChannel = channel.kind === 'public' || channel.kind === 'private';
  const [tab, setTab] = useState<DetailsTab>(initialTab === 'settings' && !isChannel ? 'about' : initialTab);
  const [userIds, setUserIds] = useState<string[]>([]);
  const [topic, setTopic] = useState(channel.topic);
  const [description, setDescription] = useState(channel.description);
  const [name, setName] = useState(channel.name);
  const [adding, setAdding] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'leave' | 'archive' | null>(null);
  const canManage = canManageChannel(me.role, me.userId, channel);
  const admin = isAdmin(me.role);
  const canEditIcon = isChannel && !!channel.isMember && me.role !== 'guest';

  useEffect(() => {
    api.channelMembers(wid, channel.id).then((r) => setUserIds(r.userIds));
  }, [wid, channel.id]);

  async function run(fn: () => Promise<void>, ok?: string) {
    setErr(null);
    try {
      await fn();
      if (ok) toast(ok, 'success');
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  const guestsOk = canAddGuestsToChannel(me.role, me.userId, channel, workspace.settings); // chan (P1-7)
  const candidates = members.filter(
    (m) => !m.deactivated && !userIds.includes(m.userId) && (guestsOk || m.role !== 'guest') && (m.displayName.toLowerCase().includes(adding.toLowerCase()) || m.email.includes(adding.toLowerCase())),
  );
  const dirty = topic !== channel.topic || (canManage && (description !== channel.description || name !== channel.name));

  return (
    <Modal
      title={
        <span className="details-title">
          {isChannel && (channel.iconEmoji ? <span className="ch-glyph emoji lg" style={{ background: channelColor(channel) }}>{channel.iconEmoji}</span> : <Icon name={channel.kind === 'private' ? 'lock' : 'hash'} size={20} strokeWidth={2.4} />)}
          {isChannel ? channel.name : 'Conversation details'}
        </span>
      }
      onClose={onClose}
      size="lg"
      className="details-modal"
    >
      <Tabs<DetailsTab>
        label="Details sections"
        value={tab}
        onChange={setTab}
        items={[
          { id: 'about', label: 'About' },
          { id: 'members', label: 'Members', count: userIds.length },
          { id: 'settings', label: 'Settings', hidden: !isChannel },
          { id: 'notifications', label: 'Notifications', hidden: !channel.isMember },
          { id: 'apps', label: 'Apps', hidden: me.role === 'guest' }, // apps: bots + incoming webhooks
          { id: 'integrations', label: 'Integrations', hidden: !isChannel && !canExportChannel(me.role, channel) }, // dataio: feeds, email, CSV
        ]}
      />
      {err && <div className="error-box">{err}</div>}
      {tab === 'integrations' && <ChannelIntegrations channel={channel} />}

      {tab === 'apps' && <ChannelApps channel={channel} userIds={userIds} onMembers={setUserIds} />}
      {tab === 'about' && (
        <div className="form">
          {isChannel && canManage && (
            <label>
              Channel name
              <span className="input-with-icon">
                <Icon name={channel.kind === 'private' ? 'lock' : 'hash'} size={14} />
                <input value={name} onChange={(e) => setName(e.target.value)} />
              </span>
            </label>
          )}
          {isChannel && (
            <label>
              Topic
              <input value={topic} onChange={(e) => setTopic(e.target.value)} disabled={!channel.isMember || me.role === 'guest'} placeholder="What's this channel about right now?" />
              <span className="hint">Shown in the header. Anyone in the channel can change it.</span>
            </label>
          )}
          {isChannel && (
            <label>
              Description
              <textarea value={description} onChange={(e) => setDescription(e.target.value)} disabled={!canManage} rows={3} placeholder="Add a description" />
            </label>
          )}
          {isChannel && (channel.isMember || canManage) && (
            <div className="form-actions">
              <button
                type="button"
                className="btn primary"
                disabled={!dirty}
                onClick={() =>
                  run(async () => {
                    const patch: Record<string, string> = {};
                    if (topic !== channel.topic) patch.topic = topic;
                    if (canManage && description !== channel.description) patch.description = description;
                    if (canManage && name !== channel.name) patch.name = name;
                    if (!Object.keys(patch).length) return;
                    const r = await api.updateChannel(wid, channel.id, patch);
                    onChanged(r.channel);
                  }, 'Saved')
                }
              >
                Save changes
              </button>
            </div>
          )}
          <dl className="about-facts">
            {channel.createdBy && (
              <>
                <dt>Created by</dt>
                <dd>
                  {memberMap.get(channel.createdBy)?.displayName ?? 'a former member'} on {new Date(channel.createdAt).toLocaleDateString(undefined, { dateStyle: 'long' })}
                </dd>
              </>
            )}
            {isChannel && !!channel.managerIds?.length && (
              <>
                <dt>Channel managers</dt>
                <dd>{channel.managerIds.map((id) => memberMap.get(id)?.displayName ?? 'a former member').join(', ')}</dd>
              </>
            )}
            {isChannel && (
              <>
                <dt>Visibility</dt>
                <dd>{channel.kind === 'private' ? 'Private: only invited people can see it' : 'Public: anyone in the workspace can find and join it'}</dd>
              </>
            )}
          </dl>
          <ConvertGroupDm channel={channel} onChanged={onChanged} onError={setErr} />
          <div className="danger-zone">
            {channel.isMember && channel.kind !== 'dm' && !channel.isDefault && (
              <button type="button" className="btn danger-ghost" onClick={() => (channel.kind === 'private' ? setConfirm('leave') : run(async () => (await api.leaveChannel(wid, channel.id), onLeft())))}>
                <Icon name="logout" size={16} /> Leave {isChannel ? 'channel' : 'conversation'}
              </button>
            )}
            {isChannel && canManage && (
              <button type="button" className="btn danger-ghost" onClick={() => (channel.isArchived ? run(async () => onChanged({ ...channel, ...(await api.archiveChannel(wid, channel.id, false)).channel }), 'Channel unarchived') : setConfirm('archive'))}>
                <Icon name="archive" size={16} /> {channel.isArchived ? 'Unarchive channel' : 'Archive channel'}
              </button>
            )}
          </div>
        </div>
      )}

      {tab === 'members' && (
        <div>
          {isChannel && channel.isMember && me.role !== 'guest' && !channel.isArchived && (
            <div className="add-member">
              <label className="input-with-icon">
                <Icon name="userPlus" size={16} />
                <span className="sr-only">Add people</span>
                <input placeholder="Add people by name or email" value={adding} onChange={(e) => setAdding(e.target.value)} />
              </label>
              {adding && (
                <ul className="pick-list">
                  {candidates.slice(0, 6).map((m) => (
                    <li key={m.userId}>
                      <button
                        type="button"
                        onClick={() =>
                          run(async () => {
                            const r = await api.addChannelMembers(wid, channel.id, [m.userId]);
                            setUserIds(r.userIds);
                            setAdding('');
                          }, `Added ${m.displayName}`)
                        }
                      >
                        <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={24} /> {m.displayName} <span className="muted">{m.email}</span>
                      </button>
                    </li>
                  ))}
                  {candidates.length === 0 && <li className="muted">No one else to add</li>}
                </ul>
              )}
            </div>
          )}
          <ul className="member-list">
            {userIds.map((id) => {
              const m = memberMap.get(id);
              return (
                <li key={id}>
                  <Avatar name={m?.displayName ?? '?'} url={m?.avatarUrl} id={id} size={36} online={online.has(id)} />
                  <div className="grow">
                    <div>
                      <button type="button" className="name-btn" onClick={() => openProfile(id)}>
                        {m?.displayName ?? 'Former member'}
                      </button>{' '}
                      {id === me.userId && <span className="muted">(you)</span>}
                    </div>
                    <div className="muted small">{m?.title || m?.email}</div>
                  </div>
                  <MemberTags member={m} channel={channel} />
                  <MemberActions channel={channel} member={m} userId={id} onChannel={onChanged} onRemoved={(uid) => setUserIds((l) => l.filter((x) => x !== uid))} onError={setErr} />
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {tab === 'settings' && isChannel && (
        <div className="form">
          <IconPicker channel={channel} editable={canEditIcon} onChanged={onChanged} onError={setErr} />
          {canManage && (
            <div className="setting-row">
              <div>
                <b>Announcement channel</b>
                <div className="hint">Only admins can post. Everyone can still react and reply in threads.</div>
              </div>
              <Switch
                label="Announcement channel"
                on={channel.postingPolicy === 'admins'}
                onChange={(v) => run(async () => onChanged((await api.updateChannel(wid, channel.id, { postingPolicy: v ? 'admins' : 'everyone' })).channel))}
              />
            </div>
          )}
          {channel.kind === 'public' && admin && (
            <div className="setting-row">
              <div>
                <b>Default channel</b>
                <div className="hint">New members join this channel automatically.</div>
              </div>
              <Switch label="Default channel" on={channel.isDefault} onChange={(v) => run(async () => onChanged((await api.updateChannel(wid, channel.id, { isDefault: v })).channel))} />
            </div>
          )}
          {admin && <ChannelRetentionRow channel={channel} onChanged={onChanged} run={run} />}
          {channel.isMember && <ConvertChannelRow channel={channel} onChanged={onChanged} onError={setErr} />}
          <ClientChannelSettings channel={channel} userIds={userIds} onChanged={onChanged} onError={setErr} />
        </div>
      )}

      {tab === 'notifications' && channel.isMember && (
        <div className="form">
          <fieldset className="radio-group">
            <legend>Notify me about</legend>
            {(
              [
                ['default', 'My default', 'Follows your notification preferences'],
                ['all', 'Every new message', 'Best for small or important channels'],
                ['mentions', 'Only @mentions', 'You still see unread counts'],
                ['none', 'Nothing', 'Check in when you want'],
              ] as [NotifyLevel | 'default', string, string][]
            ).map(([v, l, h]) => (
              <label key={v} className="radio">
                <input
                  type="radio"
                  name="notify"
                  checked={(channel.notify ?? 'default') === v}
                  onChange={() => run(async () => onChanged((await api.setChannelPrefs(wid, channel.id, { notify: v })).channel!))}
                />
                <span>
                  <b>{l}</b> <span className="hint">{h}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="setting-row">
            <div>
              <b>Mute</b>
              <div className="hint">Muted conversations are dimmed in the sidebar and never notify.</div>
            </div>
            <Switch label="Mute" on={!!channel.muted} onChange={(v) => run(async () => onChanged((await api.setChannelPrefs(wid, channel.id, { muted: v })).channel!))} />
          </div>
        </div>
      )}
      {confirm === 'leave' && (
        <ConfirmDialog title={`Leave ${isChannel ? `#${channel.name}` : 'this conversation'}?`} confirmLabel="Leave" danger onClose={() => setConfirm(null)} onConfirm={() => run(async () => (await api.leaveChannel(wid, channel.id), onLeft()))}>
          This is a private channel. You'll need an invite to rejoin.
        </ConfirmDialog>
      )}
      {confirm === 'archive' && (
        <ConfirmDialog
          title={`Archive #${channel.name}?`}
          confirmLabel="Archive channel"
          danger
          onClose={() => setConfirm(null)}
          onConfirm={() => run(async () => onChanged({ ...channel, ...(await api.archiveChannel(wid, channel.id, true)).channel }), 'Channel archived')}
        >
          It becomes read-only and leaves everyone's sidebar. You can unarchive it later.
        </ConfirmDialog>
      )}
    </Modal>
  );
}

/** Pick the channel's icon: an emoji on one of the shared colours (or none, for #). */
function IconPicker({ channel, editable, onChanged, onError }: { channel: Channel; editable: boolean; onChanged: (c: Channel) => void; onError: (e: string | null) => void }) {
  const { wid } = useWorkspace();
  const toast = useToast();
  const [picking, setPicking] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const color = channelColor(channel);
  async function save(patch: { iconEmoji?: string | null; iconColor?: string | null }) {
    onError(null);
    try {
      onChanged((await api.updateChannel(wid, channel.id, patch)).channel);
      toast('Channel icon updated', 'success');
    } catch (e) {
      onError(errMsg(e));
    }
  }
  return (
    <section className="icon-picker" aria-label="Channel icon">
      <div className="icon-picker-head">
        <span className="icon-preview" style={channel.iconEmoji ? { background: color } : undefined} aria-hidden>
          {channel.iconEmoji ?? <Icon name={channel.kind === 'private' ? 'lock' : 'hash'} size={26} strokeWidth={2.2} />}
        </span>
        <div className="grow">
          <b>Channel icon</b>
          <div className="hint">Shown in the sidebar and header, on every device. Anyone in the channel can change it.</div>
        </div>
      </div>
      <div className="icon-picker-row">
        <button ref={btn} type="button" className="btn sm" disabled={!editable} onClick={() => setPicking((p) => !p)} aria-expanded={picking}>
          <Icon name="emoji" size={14} /> {channel.iconEmoji ? 'Change emoji' : 'Choose an emoji'}
        </button>
        {channel.iconEmoji && (
          <button type="button" className="btn sm ghost" disabled={!editable} onClick={() => save({ iconEmoji: null, iconColor: null })}>
            Use # instead
          </button>
        )}
      </div>
      <div className="swatches" role="radiogroup" aria-label="Icon colour">
        {CHANNEL_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={channel.iconColor === c || (!channel.iconColor && color === c && !!channel.iconEmoji)}
            aria-label={`Colour ${c}`}
            className="swatch"
            style={{ background: c }}
            disabled={!editable || !channel.iconEmoji}
            onClick={() => save({ iconColor: c })}
          >
            {(channel.iconColor === c || (!channel.iconColor && color === c && !!channel.iconEmoji)) && <Icon name="check" size={14} strokeWidth={3} />}
          </button>
        ))}
      </div>
      {!channel.iconEmoji && <p className="hint">Choose an emoji first, then pick its colour.</p>}
      {picking && (
        <EmojiPicker
          anchor={btn}
          title="Channel icon"
          align="start"
          onClose={() => setPicking(false)}
          onPick={(e) => {
            setPicking(false);
            if (e.startsWith(':')) {
              onError('Custom emoji can’t be channel icons yet — pick a standard emoji.');
              return;
            }
            save({ iconEmoji: e, iconColor: channel.iconColor ?? color });
          }}
        />
      )}
    </section>
  );
}

/** Files tab: files shared in this conversation. */
export function ChannelFiles({ channelId }: { channelId: string }) {
  const { wid } = useWorkspace();
  const [files, setFiles] = useState<FileItem[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setFiles(null);
    api
      .listFiles(wid, { channelId })
      .then((r) => (setFiles(r.files), setHasMore(r.hasMore)))
      .catch((e) => setErr(errMsg(e)));
  }, [wid, channelId]);
  useSocketEvent('message.deleted', ({ messageId }) => setFiles((l) => l?.filter((f) => f.messageId !== messageId) ?? l));
  return (
    <div className="tab-body">
      {err && <div className="error-box">{err}</div>}
      {!files ? (
        <p className="muted">Loading…</p>
      ) : files.length === 0 ? (
        <Empty icon="file" title="No files yet">
          Files shared here show up in this tab.
        </Empty>
      ) : (
        <>
          <ul className="file-list">
            {files.map((f) => (
              <FileRow key={f.attachment.id} file={f} onDeleted={(id) => setFiles((l) => l!.filter((x) => x.attachment.id !== id))} />
            ))}
          </ul>
          {hasMore && (
            <div className="load-more">
              <button
                type="button"
                className="btn sm"
                onClick={() =>
                  api
                    .listFiles(wid, { channelId, before: files.at(-1)?.createdAt })
                    .then((r) => (setFiles((l) => [...(l ?? []), ...r.files]), setHasMore(r.hasMore)))
                    .catch((e) => setErr(errMsg(e)))
                }
              >
                Load more
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Pins tab: pinned messages in this conversation. */
export function ChannelPins({ channel, onOpen, onCount }: { channel: Channel; onOpen: (m: Message) => void; onCount: (n: number) => void }) {
  const { wid } = useWorkspace();
  const [pins, setPins] = useState<Message[] | null>(null);
  useEffect(() => {
    api.listPins(wid, channel.id).then((r) => setPins(r.messages));
  }, [wid, channel.id]);
  useEffect(() => {
    if (pins) onCount(pins.length);
  }, [pins, onCount]);
  return (
    <div className="tab-body">
      {!pins ? (
        <p className="muted">Loading…</p>
      ) : pins.length === 0 ? (
        <Empty icon="pin" title="Nothing pinned yet">
          Pin important messages from a message's More actions menu to keep them one click away.
        </Empty>
      ) : (
        <div className="result-list cards">
          {pins.map((m) => (
            <div key={m.id} className="result">
              <MessageItem
                message={m}
                interactive={!!channel.isMember}
                onChange={(x) => setPins((l) => (x.pinned ? l!.map((p) => (p.id === x.id ? x : p)) : l!.filter((p) => p.id !== x.id)))}
                onRemove={(id) => setPins((l) => l!.filter((p) => p.id !== id))}
                onOpenThread={onOpen}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
