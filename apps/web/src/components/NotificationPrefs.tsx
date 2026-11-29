import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { EMAIL_FREQUENCIES, isDndActive, NOTIFY_LEVELS, normalizeKeywords, type Channel, type EmailFrequency, type NotifyLevel } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { disableWebPush, enableWebPush, webPushSubscribed, webPushSupported } from '../lib/webpush';
import { useWorkspace } from '../state/workspace';
import { playNotificationSound, useNotify } from '../state/notify';
import { Modal } from './Modal';
import { Toggle } from './Toggle';
import { Icon } from './ui/Icon';

type Override = NotifyLevel | 'default';
const OVERRIDE_LABELS: Record<Override, string> = {
  default: 'Use my default',
  all: 'All new messages',
  mentions: 'Mentions & DMs',
  none: 'Nothing',
};

/** Preferences → Notifications: everything about how and when Huddle gets your attention. */
/** The preferences themselves; used in its own dialog and in Preferences → Notifications. */
export function NotificationPrefsPanel({ onClose }: { onClose: () => void }) {
  const { wid, me, channels, channelLabel, upsertChannel } = useWorkspace();
  const { prefs, push, update, refresh } = useNotify();
  const [keywords, setKeywords] = useState(prefs.keywords.join(', '));
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [perm, setPerm] = useState(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
  const [browserSubscribed, setBrowserSubscribed] = useState<boolean | null>(null);
  const [adding, setAdding] = useState('');

  useEffect(() => setKeywords(prefs.keywords.join(', ')), [prefs.keywords]);
  useEffect(() => {
    webPushSubscribed().then(setBrowserSubscribed).catch(() => setBrowserSubscribed(false));
  }, []);

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setErr(null);
    setNote(null);
    try {
      await fn();
      if (ok) setNote(ok);
    } catch (e) {
      setErr(errMsg(e));
    }
  };

  const overrides = useMemo(
    () => channels.filter((c) => (c.notify && c.notify !== 'default') || c.muted).sort((a, b) => channelLabel(a).localeCompare(channelLabel(b))),
    [channels, channelLabel],
  );
  const addable = channels.filter((c) => !overrides.includes(c)).sort((a, b) => channelLabel(a).localeCompare(channelLabel(b)));
  const label = (c: Channel) => (c.kind === 'public' ? `#${channelLabel(c)}` : c.kind === 'private' ? `#${channelLabel(c)} (private)` : channelLabel(c));

  const setChannel = (c: Channel, b: { notify?: Override; muted?: boolean }) =>
    run(async () => {
      const r = await api.setChannelPrefs(wid, c.id, b);
      if (r.channel) upsertChannel(r.channel);
    });

  const keywordsDirty = normalizeKeywords(keywords).join(',') !== prefs.keywords.join(',');
  const saveKeywords = () => run(() => update({ keywords: normalizeKeywords(keywords) }), 'Keywords saved');

  async function toggleWebPush(on: boolean) {
    await run(async () => {
      if (on) {
        const problem = await enableWebPush();
        setPerm(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
        if (problem) throw new Error(problem);
        setBrowserSubscribed(true);
        if (!prefs.webPush) await update({ webPush: true });
      } else {
        await update({ webPush: false });
      }
      await refresh();
    });
  }

  async function sendTest() {
    setBusy(true);
    await run(async () => {
      if (perm === 'default') setPerm(await Notification.requestPermission());
      const r = await api.sendTestNotification(wid);
      const parts = ['in this browser'];
      if (r.mobile) parts.push(`${r.mobile} phone${r.mobile === 1 ? '' : 's'}`);
      if (r.web) parts.push(`${r.web} browser push subscription${r.web === 1 ? '' : 's'}`);
      setNote(`Test sent — ${parts.join(', ')}.${r.paused ? ' Note: your notifications are paused right now, so real ones would wait.' : ''}`);
    });
    setBusy(false);
  }

  const paused = isDndActive(me);

  return (
    <>
      <div className="form notify-prefs">
        {paused && (
          <div className="hint-box">
            <Icon name="bellOff" /> Notifications are paused right now. Resume them from the menu on your picture.
          </div>
        )}

        <fieldset className="radio-group">
          <legend>Notify me about</legend>
          {NOTIFY_LEVELS.map((l) => (
            <label key={l.value} className="radio">
              <input type="radio" name="notify-level" checked={prefs.level === l.value} onChange={() => run(() => update({ level: l.value }))} />
              <span>
                <b>{l.label}</b> <span className="hint">{l.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <Row title="Thread replies" hint="Replies in threads you follow (ones you started, replied to or were mentioned in).">
          <Toggle label="Thread replies" on={prefs.threadReplies} onChange={(v) => run(() => update({ threadReplies: v }))} />
        </Row>

        <label>
          My keywords <span className="hint">Notify me when these words are used, and highlight them. Separate with commas.</span>
          <span className="tz-row">
            <input
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && keywordsDirty && saveKeywords()}
              placeholder="e.g. deploy, outage, design review"
              maxLength={2000}
            />
            <button type="button" className="btn sm" disabled={!keywordsDirty} onClick={saveKeywords}>
              Save
            </button>
          </span>
        </label>

        <h3 className="section-title">How you're notified</h3>
        <Row title="Sounds" hint="Play a short sound with new notifications.">
          <span className="row-gap">
            <button type="button" className="btn ghost sm" onClick={playNotificationSound}>
              <Icon name="play" size={12} /> Preview
            </button>
            <Toggle label="Sounds" on={prefs.sounds} onChange={(v) => run(() => update({ sounds: v }))} />
          </span>
        </Row>
        <Row
          title="Desktop notifications"
          hint={
            perm === 'granted'
              ? 'On in this browser while Huddle is open in a tab.'
              : perm === 'denied'
                ? 'Blocked in your browser settings for this site.'
                : perm === 'unsupported'
                  ? 'Not supported by this browser.'
                  : 'Allow this browser to show notifications.'
          }
        >
          {perm === 'default' && (
            <button className="btn sm" onClick={() => Notification.requestPermission().then(setPerm)}>
              Allow
            </button>
          )}
        </Row>
        <Row
          title="When Huddle isn't open"
          hint={
            !webPushSupported()
              ? 'Browser push needs HTTPS (or localhost) and a supporting browser.'
              : !push?.vapidPublicKey
                ? 'Browser push is turned off on this server.'
                : prefs.webPush && browserSubscribed
                  ? 'This browser gets push notifications even when every Huddle tab is closed.'
                  : 'Get push notifications in this browser even when every Huddle tab is closed.'
          }
        >
          <Toggle
            label="Browser push"
            on={prefs.webPush && !!browserSubscribed}
            disabled={!webPushSupported() || !push?.vapidPublicKey || perm === 'denied'}
            onChange={toggleWebPush}
          />
        </Row>
        {browserSubscribed && (
          <div className="hint">
            <button type="button" className="link-btn" onClick={() => run(async () => (await disableWebPush(), setBrowserSubscribed(false), await refresh()), 'This browser is unsubscribed')}>
              Unsubscribe this browser
            </button>
          </div>
        )}
        <Row
          title="Mobile push"
          hint={
            push?.mobileDevices
              ? `Sent to your ${push.mobileDevices === 1 ? 'phone' : `${push.mobileDevices} phones`} when the Huddle app isn't open.`
              : 'Install the Huddle app and sign in to get notifications on your phone.'
          }
        >
          <Toggle label="Mobile push" on={prefs.mobilePush} onChange={(v) => run(() => update({ mobilePush: v }))} />
        </Row>
        <Row
          title="Email me about missed messages"
          hint={`Unread DMs and mentions while you're away, in one email.${push && !push.emailConfigured ? ' (Email delivery isn’t set up on this server yet.)' : ''}`}
        >
          <select value={prefs.email} onChange={(e) => run(() => update({ email: e.target.value as EmailFrequency }))} aria-label="Email frequency">
            {EMAIL_FREQUENCIES.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        </Row>

        <h3 className="section-title">Conversations with their own settings</h3>
        {overrides.length === 0 && <p className="hint">Every conversation follows your default. Change one here or from its details.</p>}
        <ul className="override-list">
          {overrides.map((c) => (
            <li key={c.id}>
              <span className="override-name">{label(c)}</span>
              <select value={c.notify ?? 'default'} onChange={(e) => setChannel(c, { notify: e.target.value as Override })} aria-label={`Notifications for ${label(c)}`}>
                {(Object.keys(OVERRIDE_LABELS) as Override[]).map((k) => (
                  <option key={k} value={k}>
                    {OVERRIDE_LABELS[k]}
                  </option>
                ))}
              </select>
              <label className="mute-check">
                <input type="checkbox" checked={!!c.muted} onChange={(e) => setChannel(c, { muted: e.target.checked })} /> Muted
              </label>
              <button type="button" className="btn ghost sm" onClick={() => setChannel(c, { notify: 'default', muted: false })} title="Follow my default again">
                Reset
              </button>
            </li>
          ))}
        </ul>
        {addable.length > 0 && (
          <span className="tz-row">
            <select value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="Add a conversation">
              <option value="">Add a conversation…</option>
              {addable.map((c) => (
                <option key={c.id} value={c.id}>
                  {label(c)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn sm"
              disabled={!adding}
              onClick={() => {
                const c = channels.find((x) => x.id === adding);
                if (c) setChannel(c, { notify: prefs.level === 'all' ? 'mentions' : 'all' }).then(() => setAdding(''));
              }}
            >
              Add
            </button>
          </span>
        )}

        {err && <div className="error-box">{err}</div>}
        {note && <div className="ok-box">{note}</div>}
        <div className="form-actions spread">
          <button className="btn" onClick={sendTest} disabled={busy}>
            {busy ? 'Sending…' : 'Send test notification'}
          </button>
          <button className="btn primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </>
  );
}

export function NotificationPrefsModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Notification preferences" onClose={onClose} wide>
      <NotificationPrefsPanel onClose={onClose} />
    </Modal>
  );
}

function Row({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="setting-row">
      <div>
        <b>{title}</b>
        {hint && <div className="hint">{hint}</div>}
      </div>
      {children && <div className="setting-control">{children}</div>}
    </div>
  );
}
