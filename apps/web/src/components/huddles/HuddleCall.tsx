import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import type { Room } from 'livekit-client';
import { HUDDLE_REACTIONS, type Member } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useHuddles } from '../../state/huddles';
import { useWorkspace } from '../../state/workspace';
import { Avatar } from '../Avatar';
import { Modal } from '../Modal';
import { Button, IconButton } from '../ui/Button';
import { SettingRow, Switch } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { useToast } from '../ui/Toast';
import { roomParticipants, RoomAudio, Tile, useElapsed, videoPub } from './media';

/** "#design" or the DM's names. */
function useCallLabel() {
  const { call } = useHuddles();
  const { channels, channelLabel } = useWorkspace();
  const ch = call ? channels.find((c) => c.id === call.huddle.channelId) : undefined;
  if (!ch) return 'Huddle';
  return ch.kind === 'public' || ch.kind === 'private' ? `#${channelLabel(ch)}` : channelLabel(ch);
}

/** Mic / camera / screen / leave buttons, shared by the floating bar and the window. */
function Controls({ big, onSettings, onInvite }: { big?: boolean; onSettings?: () => void; onInvite?: () => void }) {
  const h = useHuddles();
  const lp = h.call?.room.localParticipant;
  void h.tick;
  if (!lp) return null;
  const size = big ? 'lg' : 'sm';
  const mic = lp.isMicrophoneEnabled;
  const cam = lp.isCameraEnabled;
  const screen = lp.isScreenShareEnabled;
  return (
    <div className={`huddle-controls ${big ? 'big' : ''}`} role="toolbar" aria-label="Huddle controls">
      <IconButton size={size} className={`huddle-ctl ${mic ? '' : 'off'}`} label={mic ? 'Mute microphone' : 'Unmute microphone'} pressed={!mic} icon={mic ? 'mic' : 'micOff'} onClick={h.toggleMic} />
      <IconButton size={size} className={`huddle-ctl ${cam ? 'on' : ''}`} label={cam ? 'Turn off camera' : 'Turn on camera'} pressed={cam} icon={cam ? 'video' : 'videoOff'} onClick={h.toggleCamera} />
      <IconButton size={size} className={`huddle-ctl ${screen ? 'on' : ''}`} label={screen ? 'Stop sharing your screen' : 'Share your screen'} pressed={screen} icon="screenShare" onClick={h.toggleScreen} />
      {onInvite && <IconButton size={size} className="huddle-ctl" label="Invite people" icon="userPlus" onClick={onInvite} />}
      {onSettings && <IconButton size={size} className="huddle-ctl" label="Devices and settings" icon="settings" onClick={onSettings} />}
      <IconButton size={size} className="huddle-ctl leave" label="Leave huddle" icon="phoneOff" onClick={h.leave} />
    </div>
  );
}

/** The floating bar at the bottom of the sidebar (and over the page on phones). */
export function HuddleBar({ floating }: { floating?: boolean }) {
  const h = useHuddles();
  const { memberMap } = useWorkspace();
  const label = useCallLabel();
  const elapsed = useElapsed(h.call?.huddle.startedAt);
  const [dialog, setDialog] = useState<'settings' | 'invite' | null>(null);
  void h.tick;
  if (!h.call) return null;
  const people = roomParticipants(h.call.room);
  const status = h.call.state === 'connecting' ? 'Connecting…' : h.call.state === 'reconnecting' ? 'Reconnecting…' : elapsed;
  return (
    <section className={`huddle-bar ${floating ? 'floating' : ''}`} aria-label="Your huddle">
      <div className="huddle-bar-head">
        <span className="huddle-live-dot" aria-hidden />
        <div className="grow huddle-bar-title">
          <b>{label}</b>
          <span className="huddle-bar-time">{status}</span>
        </div>
        <IconButton size="sm" className="huddle-ctl" label="Open huddle window" icon="maximize" onClick={() => h.setExpanded(true)} />
      </div>
      <div className="huddle-bar-people" aria-label={`${people.length} in the huddle`}>
        {people.slice(0, 8).map((p) => {
          const m = memberMap.get(p.identity);
          return (
            <span key={p.identity} className={`huddle-bar-person ${h.speaking.has(p.identity) ? 'speaking' : ''}`} title={m?.displayName ?? p.name}>
              <Avatar name={m?.displayName ?? p.name ?? '?'} url={m?.avatarUrl} id={p.identity} size={26} />
              {!p.isMicrophoneEnabled && (
                <span className="huddle-muted-badge" aria-label="muted">
                  <Icon name="micOff" size={9} strokeWidth={2.6} />
                </span>
              )}
            </span>
          );
        })}
        {people.length > 8 && <span className="huddle-more">+{people.length - 8}</span>}
      </div>
      {h.audioBlocked && (
        <button type="button" className="huddle-audio-blocked" onClick={h.unblockAudio}>
          <Icon name="volume" size={14} /> Click to hear the huddle
        </button>
      )}
      <Controls onSettings={() => setDialog('settings')} onInvite={() => setDialog('invite')} />
      {dialog === 'settings' && <HuddleSettings onClose={() => setDialog(null)} />}
      {dialog === 'invite' && <InviteToHuddle onClose={() => setDialog(null)} />}
    </section>
  );
}

/** The expanded huddle: a grid of tiles (a shared screen goes big), reactions, thread, invite. */
export function HuddleWindow() {
  const h = useHuddles();
  const { wid, me, memberMap } = useWorkspace();
  const nav = useNavigate();
  const label = useCallLabel();
  const elapsed = useElapsed(h.call?.huddle.startedAt);
  const [dialog, setDialog] = useState<'settings' | 'invite' | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  void h.tick;
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.modal-backdrop')) h.setExpanded(false);
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [h]);
  if (!h.call) return null;
  const room: Room = h.call.room;
  const people = roomParticipants(room);
  const sharing = people.filter((p) => videoPub(p, 'screen_share'));
  const tileFor = (p: (typeof people)[number], size: 'sm' | 'md' | 'lg' = 'md', screen = false) => (
    <Tile key={`${p.identity}${screen ? ':screen' : ''}`} participant={p} member={memberMap.get(p.identity)} speaking={h.speaking.has(p.identity)} isMe={p.identity === me.userId} screen={screen} size={size} />
  );
  const cols = people.length <= 1 ? 1 : people.length <= 4 ? 2 : people.length <= 9 ? 3 : 4;
  const messageId = h.call.huddle.messageId;
  const channelId = h.call.huddle.channelId;
  return createPortal(
    <div className="huddle-window-backdrop" onMouseDown={(e) => e.target === e.currentTarget && h.setExpanded(false)}>
      <div className="huddle-window" role="dialog" aria-modal="true" aria-label={`Huddle in ${label}`}>
        <header className="huddle-window-head">
          <span className="huddle-live-dot" aria-hidden />
          <h2 className="grow">
            {label} <span className="huddle-bar-time">{h.call.state === 'connected' ? elapsed : h.call.state === 'reconnecting' ? 'Reconnecting…' : 'Connecting…'}</span>
          </h2>
          <span className="huddle-count">
            <Icon name="users" size={14} /> {people.length}
          </span>
          {messageId && (
            <Button size="sm" variant="ghost" icon="message" onClick={() => (h.setExpanded(false), nav(`/w/${wid}/c/${channelId}?thread=${messageId}`))}>
              Huddle thread
            </Button>
          )}
          <IconButton className="huddle-ctl" label="Minimize huddle" icon="minimize" onClick={() => h.setExpanded(false)} />
        </header>
        <div className={`huddle-stage ${sharing.length ? 'with-screen' : ''}`}>
          {sharing.length > 0 ? (
            <>
              <div className="huddle-screen">{tileFor(sharing[0], 'lg', true)}</div>
              <div className="huddle-filmstrip">{people.map((p) => tileFor(p, 'sm'))}</div>
            </>
          ) : (
            <div className="huddle-grid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
              {people.map((p) => tileFor(p))}
            </div>
          )}
          <div className="huddle-reactions" aria-live="polite">
            {h.reactions.map((r) => (
              <span key={r.id} className="huddle-reaction" title={memberMap.get(r.userId)?.displayName}>
                <span className="huddle-reaction-emoji">{r.emoji}</span>
                <span className="huddle-reaction-name">{memberMap.get(r.userId)?.displayName ?? ''}</span>
              </span>
            ))}
          </div>
        </div>
        {h.audioBlocked && (
          <button type="button" className="huddle-audio-blocked big" onClick={h.unblockAudio}>
            <Icon name="volume" size={16} /> Your browser paused the sound — click to hear the huddle
          </button>
        )}
        <footer className="huddle-window-foot">
          <div className="huddle-emoji-wrap">
            <IconButton size="lg" className="huddle-ctl" label="Send a reaction" icon="emoji" pressed={emojiOpen} onClick={() => setEmojiOpen((v) => !v)} />
            {emojiOpen && (
              <div className="huddle-emoji-pop" role="menu" aria-label="Reactions">
                {HUDDLE_REACTIONS.map((e) => (
                  <button key={e} type="button" role="menuitem" className="huddle-emoji" aria-label={`React ${e}`} onClick={() => (h.sendReaction(e), setEmojiOpen(false))}>
                    {e}
                  </button>
                ))}
              </div>
            )}
          </div>
          <Controls big onSettings={() => setDialog('settings')} onInvite={() => setDialog('invite')} />
        </footer>
      </div>
      {dialog === 'settings' && <HuddleSettings onClose={() => setDialog(null)} />}
      {dialog === 'invite' && <InviteToHuddle onClose={() => setDialog(null)} />}
    </div>,
    document.body,
  );
}

/** Microphone / camera / speaker pickers and noise suppression (browser constraints). */
export function HuddleSettings({ onClose }: { onClose: () => void }) {
  const h = useHuddles();
  const [list, setList] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    let live = true;
    const load = () =>
      (navigator.mediaDevices?.enumerateDevices() ?? Promise.resolve([]))
        .then((d) => live && setList(d))
        .catch(() => {});
    load();
    navigator.mediaDevices?.addEventListener?.('devicechange', load);
    return () => {
      live = false;
      navigator.mediaDevices?.removeEventListener?.('devicechange', load);
    };
  }, []);
  const pick = (kind: 'audioinput' | 'videoinput' | 'audiooutput', label: string, none: string) => {
    const opts = list.filter((d) => d.kind === kind && d.deviceId);
    return (
      <SettingRow title={label}>
        <span className="select">
          <select aria-label={label} value={opts.some((o) => o.deviceId === h.devices[kind]) ? h.devices[kind] : 'default'} onChange={(e) => h.setDevice(kind, e.target.value)} disabled={!opts.length}>
            {!opts.some((o) => o.deviceId === 'default') && <option value="default">System default</option>}
            {opts.length === 0 && <option value="default">{none}</option>}
            {opts.map((o, i) => (
              <option key={o.deviceId} value={o.deviceId}>
                {o.label || `${label} ${i + 1}`}
              </option>
            ))}
          </select>
        </span>
      </SettingRow>
    );
  };
  const canPickSpeaker = typeof (HTMLMediaElement.prototype as { setSinkId?: unknown }).setSinkId === 'function';
  return (
    <Modal title="Huddle settings" onClose={onClose} size="sm">
      <div className="huddle-settings">
        {pick('audioinput', 'Microphone', 'No microphone found')}
        {pick('videoinput', 'Camera', 'No camera found')}
        {canPickSpeaker ? pick('audiooutput', 'Speaker', 'Default speaker') : <p className="muted small">This browser always plays through the system speaker.</p>}
        <SettingRow title="Noise suppression" description="Filters background noise from your microphone (done by your browser).">
          <Switch label="Noise suppression" on={h.devices.noiseSuppression} onChange={(v) => h.setNoiseSuppression(v)} />
        </SettingRow>
        {list.length > 0 && list.every((d) => !d.label) && <p className="muted small">Device names appear once you’ve allowed microphone access.</p>}
      </div>
    </Modal>
  );
}

/** Ring people who can see this conversation. */
export function InviteToHuddle({ onClose }: { onClose: () => void }) {
  const h = useHuddles();
  const { wid, me, members, channels } = useWorkspace();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [eligible, setEligible] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const huddle = h.call?.huddle;
  const ch = channels.find((c) => c.id === huddle?.channelId);
  useEffect(() => {
    if (!huddle) return;
    if (ch && ch.kind === 'public') {
      setEligible(members.filter((m) => m.role !== 'guest').map((m) => m.userId));
      return;
    }
    api
      .channelMembers(wid, huddle.channelId)
      .then((r) => setEligible(r.userIds))
      .catch(() => setEligible([]));
  }, [wid, huddle?.channelId]); // eslint-disable-line react-hooks/exhaustive-deps
  const inside = new Set(huddle?.participants.map((p) => p.userId) ?? []);
  const list: Member[] = useMemo(
    () =>
      members
        .filter((m) => !m.isBot && !m.deactivated && m.userId !== me.userId && !inside.has(m.userId) && (eligible ?? []).includes(m.userId))
        .filter((m) => !q.trim() || m.displayName.toLowerCase().includes(q.trim().toLowerCase()))
        .slice(0, 50),
    [members, me.userId, eligible, q, huddle?.participants], // eslint-disable-line react-hooks/exhaustive-deps
  );
  if (!huddle) return null;
  async function send() {
    setBusy(true);
    try {
      const r = await api.inviteToHuddle(wid, huddle!.id, [...picked]);
      const skipped = r.skipped.length ? ` ${r.skipped.length} couldn’t be rung (Do Not Disturb, or can’t see this conversation).` : '';
      toast(r.rung.length ? `Ringing ${r.rung.length} ${r.rung.length === 1 ? 'person' : 'people'}.${skipped}` : `Nobody was rung.${skipped}`, r.rung.length ? 'success' : 'default');
      onClose();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Invite to huddle"
      subtitle="They get a call on their open apps (or a push). People in Do Not Disturb aren’t rung."
      onClose={onClose}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!picked.size || busy} onClick={send}>
            {busy ? 'Ringing…' : picked.size ? `Ring ${picked.size}` : 'Ring'}
          </Button>
        </>
      }
    >
      <input className="huddle-invite-search" placeholder="Search people" aria-label="Search people" value={q} autoFocus onChange={(e) => setQ(e.target.value)} />
      {eligible === null ? (
        <p className="muted">Loading…</p>
      ) : list.length === 0 ? (
        <p className="muted">{q ? 'No one matches.' : 'Everyone who can join is already here.'}</p>
      ) : (
        <ul className="huddle-invite-list">
          {list.map((m) => (
            <li key={m.userId}>
              <label className="huddle-invite-row">
                <input
                  type="checkbox"
                  checked={picked.has(m.userId)}
                  onChange={(e) =>
                    setPicked((s) => {
                      const n = new Set(s);
                      if (e.target.checked) n.add(m.userId);
                      else n.delete(m.userId);
                      return n;
                    })
                  }
                />
                <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={24} />
                <span className="grow">{m.displayName}</span>
                {m.title && <span className="muted small">{m.title}</span>}
              </label>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

/** Mounted once per workspace: plays audio, shows the window, and the bar on phones. */
export function HuddleLayer() {
  const h = useHuddles();
  const barShown = !!h.call && !h.expanded;
  useEffect(() => {
    document.documentElement.classList.toggle('has-huddle-bar', barShown);
    return () => document.documentElement.classList.remove('has-huddle-bar');
  }, [barShown]);
  if (!h.call) return null;
  return (
    <>
      <RoomAudio room={h.call.room} tick={h.tick} outputId={h.devices.audiooutput} />
      {h.expanded && <HuddleWindow />}
      {!h.expanded && createPortal(<div className="huddle-phone-bar"><HuddleBar floating /></div>, document.body)}
    </>
  );
}
