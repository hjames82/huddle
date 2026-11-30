import { useEffect, useRef } from 'react';
import { canStartHuddle, isLive, namesList, type Channel, type Message } from '@huddle/shared';
import { useOptionalHuddles } from '../../state/huddles';
import { useWorkspace } from '../../state/workspace';
import { Avatar } from '../Avatar';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { useElapsed } from './media';

/** Header control: "Start huddle" (headphones), or the live huddle's faces + Join / "You're in". */
export function HuddleHeaderControl({ channel }: { channel: Channel }) {
  const h = useOptionalHuddles();
  const { me, memberMap } = useWorkspace();
  if (!h || !h.capability.available) return null;
  const live = h.live.get(channel.id);
  const inThis = !!h.call && h.call.huddle.channelId === channel.id;
  const isDm = channel.kind === 'dm' || channel.kind === 'group_dm';
  if (live) {
    const ids = live.participants.map((p) => p.userId);
    const names = ids.map((id) => memberMap.get(id)?.displayName ?? 'Someone');
    return (
      <div className="huddle-head-live" role="group" aria-label={`Huddle live: ${namesList(names)}`}>
        <span className="avatar-stack">
          {ids.slice(0, 3).map((id) => (
            <Avatar key={id} name={memberMap.get(id)?.displayName ?? '?'} url={memberMap.get(id)?.avatarUrl} id={id} size={20} />
          ))}
        </span>
        {inThis ? (
          <button type="button" className="huddle-pill in" onClick={() => h.setExpanded(true)} data-tooltip="Open huddle window">
            <Icon name="headphones" size={14} strokeWidth={2.2} /> In huddle
          </button>
        ) : (
          <button type="button" className="huddle-pill" onClick={() => h.join(live.id)} disabled={!canStartHuddle(me.role, channel, h.capability)} data-tooltip={`Join ${namesList(names)}`}>
            <Icon name="headphones" size={14} strokeWidth={2.2} /> Join
          </button>
        )}
      </div>
    );
  }
  const can = canStartHuddle(me.role, channel, h.capability);
  if (!can) return null;
  return (
    <button type="button" className="pill-btn huddle-start" aria-label={isDm ? 'Start a huddle (call)' : 'Start a huddle'} data-tooltip={isDm ? 'Start a huddle — rings them' : 'Start a huddle'} onClick={() => h.start(channel.id)}>
      <Icon name="headphones" size={15} />
      <span className="pill-btn-label">Huddle</span>
    </button>
  );
}

/** Small green headphones on a sidebar row while a huddle is live there. */
export function HuddleSideBadge({ channelId }: { channelId: string }) {
  const h = useOptionalHuddles();
  const live = h?.live.get(channelId);
  if (!live) return null;
  const n = live.participants.length;
  return (
    <span className={`side-huddle ${h?.call?.huddle.channelId === channelId ? 'mine' : ''}`} title={`Huddle live · ${n} ${n === 1 ? 'person' : 'people'}`} aria-label={`huddle live, ${n} in it`}>
      <Icon name="headphones" size={13} strokeWidth={2.4} />
    </span>
  );
}

/** The huddle message in a conversation: live (faces + Join) or the summary afterwards. */
export function HuddleCard({ message }: { message: Message }) {
  const h = useOptionalHuddles();
  const { me, memberMap, channels } = useWorkspace();
  const id = message.huddleId!;
  const huddle = h?.byId.get(id);
  useEffect(() => {
    if (h && !huddle) h.loadHuddle(id);
  }, [h, huddle, id]);
  const live = isLive(huddle);
  const elapsed = useElapsed(live ? huddle?.startedAt : null);
  const ids = live ? huddle!.participants.map((p) => p.userId) : (huddle?.everJoinedIds ?? []);
  const names = ids.map((u) => memberMap.get(u)?.displayName ?? 'Someone');
  const ch = channels.find((c) => c.id === message.channelId);
  const inThis = h?.call?.huddle.id === id;
  const starter = memberMap.get(message.userId)?.displayName ?? 'Someone';
  return (
    <div className={`huddle-card ${live ? 'live' : ''}`}>
      <span className="huddle-card-icon" aria-hidden>
        <Icon name="headphones" size={18} strokeWidth={2.2} />
      </span>
      <div className="grow huddle-card-text">
        {live ? (
          <>
            <b>{message.userId === me.userId ? 'You started a huddle' : `${starter} started a huddle`}</b>
            <span className="muted small">
              {names.length ? `${namesList(names)} ${names.length === 1 ? 'is' : 'are'} in it` : 'Starting…'} · {elapsed}
            </span>
          </>
        ) : (
          <>
            <b>{message.body}</b>
            {huddle?.endedAt && names.length > 0 && <span className="muted small">{namesList(names, 3)}</span>}
          </>
        )}
      </div>
      <span className="avatar-stack">
        {ids.slice(0, 4).map((u) => (
          <Avatar key={u} name={memberMap.get(u)?.displayName ?? '?'} url={memberMap.get(u)?.avatarUrl} id={u} size={24} />
        ))}
      </span>
      {live && h?.capability.available && ch && !inThis && (
        <Button size="sm" variant="primary" icon="headphones" onClick={() => h.join(id)}>
          Join
        </Button>
      )}
      {live && inThis && (
        <Button size="sm" onClick={() => h!.setExpanded(true)}>
          Open
        </Button>
      )}
    </div>
  );
}

/** Incoming call / huddle invite, with a soft ring (never shown in Do Not Disturb: the server doesn't ring then). */
export function IncomingHuddle() {
  const h = useOptionalHuddles();
  const { memberMap, channels, channelLabel } = useWorkspace();
  const ring = h?.ring;
  const ctx = useRef<AudioContext | null>(null);
  useEffect(() => {
    if (!ring) return;
    // Two short tones every 2 s (WebAudio; silently skipped if the browser blocks audio).
    let stopped = false;
    const beep = () => {
      try {
        ctx.current ??= new AudioContext();
        const c = ctx.current;
        for (const [t, f] of [
          [0, 660],
          [0.25, 880],
        ] as const) {
          const o = c.createOscillator();
          const g = c.createGain();
          o.frequency.value = f;
          g.gain.setValueAtTime(0.0001, c.currentTime + t);
          g.gain.exponentialRampToValueAtTime(0.08, c.currentTime + t + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + t + 0.22);
          o.connect(g).connect(c.destination);
          o.start(c.currentTime + t);
          o.stop(c.currentTime + t + 0.24);
        }
      } catch {
        /* ignore */
      }
    };
    beep();
    const t = window.setInterval(() => !stopped && beep(), 2000);
    const from = memberMap.get(ring.fromUserId)?.displayName ?? 'Someone';
    let n: Notification | null = null;
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      try {
        n = new Notification(ring.channelKind === 'dm' ? `${from} is calling you` : `${from} invited you to a huddle`, { body: ring.channelName ? `#${ring.channelName}` : 'Huddle', tag: `huddle-${ring.huddle.id}` });
        n.onclick = () => window.focus();
      } catch {
        /* ignore */
      }
    }
    return () => {
      stopped = true;
      window.clearInterval(t);
      n?.close();
    };
  }, [ring?.huddle.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!h || !ring) return null;
  const from = memberMap.get(ring.fromUserId);
  const ch = channels.find((c) => c.id === ring.channelId);
  const where = ring.channelName ? `#${ring.channelName}` : ch ? channelLabel(ch) : '';
  return (
    <div className="huddle-incoming" role="alertdialog" aria-label={`${from?.displayName ?? 'Someone'} is calling`}>
      <Avatar name={from?.displayName ?? '?'} url={from?.avatarUrl} id={ring.fromUserId} size={44} />
      <div className="grow">
        <b>{from?.displayName ?? 'Someone'}</b>
        <span className="muted small">{ring.channelKind === 'dm' ? 'is calling you' : `invited you to a huddle${where ? ` in ${where}` : ''}`}</span>
      </div>
      <div className="huddle-incoming-actions">
        <Button size="sm" variant="ghost" onClick={() => h.decline()}>
          Decline
        </Button>
        <Button size="sm" variant="primary" icon="headphones" onClick={() => h.answer()}>
          Join
        </Button>
      </div>
    </div>
  );
}
