import { useEffect, useState } from 'react';
import { huddleSettings, MAX_HUDDLE_PARTICIPANTS } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { useHuddles } from '../../state/huddles';
import { Button } from '../../components/ui/Button';
import { SettingRow, Switch } from '../../components/ui/Field';
import { Tag } from '../../components/ui/Badge';
import { Icon } from '../../components/ui/Icon';
import { useConfirm } from '../../components/ui/Confirm';
import { useToast } from '../../components/ui/Toast';

/** Admin → Huddles: on/off for the workspace and the size limit. */
export function HuddlesAdmin() {
  const { wid, workspace, refreshWorkspace } = useWorkspace();
  const { capability, live } = useHuddles();
  const ask = useConfirm();
  const toast = useToast();
  const s = huddleSettings(workspace.settings);
  const [max, setMax] = useState(String(s.maxParticipants));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setMax(String(s.maxParticipants)), [s.maxParticipants]);
  const maxNum = Number(max);
  const maxValid = Number.isInteger(maxNum) && maxNum >= 2 && maxNum <= MAX_HUDDLE_PARTICIPANTS;

  async function save(next: { enabled: boolean; maxParticipants: number }) {
    if (!next.enabled && live.size > 0) {
      const ok = await ask({
        title: 'Turn huddles off?',
        body: `${live.size === 1 ? 'A huddle is' : `${live.size} huddles are`} live right now. ${live.size === 1 ? 'It ends' : 'They end'} for everyone immediately.`,
        confirmLabel: 'Turn off and end huddles',
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    setErr(null);
    try {
      const r = await api.updateHuddleSettings(wid, next);
      await refreshWorkspace();
      toast(r.ended ? `Saved — ended ${r.ended} live ${r.ended === 1 ? 'huddle' : 'huddles'}` : 'Saved', 'success');
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="policies">
      <p className="muted">Huddles are live audio and video calls in any channel or DM, with screen sharing. They run on this server’s own media server (LiveKit), so calls never go through a third party.</p>
      {err && <div className="error-box">{err}</div>}
      {!capability.configured && (
        <div className="inline-notice" role="status">
          <Icon name="info" /> Huddles aren’t set up on this server yet. The people who run it can add LiveKit in the platform console (Integrations → Huddles). Until then the huddle buttons stay hidden.
        </div>
      )}
      <section className="card policy-group">
        <div className="integration-head">
          <span className="integration-icon" aria-hidden>
            <Icon name="headphones" size={18} />
          </span>
          <h3 className="grow">Huddles</h3>
          {capability.available ? <Tag tone="accent">On</Tag> : !s.enabled ? <Tag>Off</Tag> : <Tag tone="warn">Not set up</Tag>}
        </div>
        <SettingRow title="Allow huddles" description="Shows “Start a huddle” in channel and DM headers. Turning this off ends live huddles.">
          <Switch label="Allow huddles" on={s.enabled} disabled={busy} onChange={(v) => save({ ...s, enabled: v })} />
        </SettingRow>
        <SettingRow title="Most people in one huddle" description={`From 2 to ${MAX_HUDDLE_PARTICIPANTS}. Bigger huddles need more server bandwidth.`}>
          <form
            className="wide-control"
            onSubmit={(e) => {
              e.preventDefault();
              if (maxValid && maxNum !== s.maxParticipants) save({ ...s, maxParticipants: maxNum });
            }}
          >
            <input type="number" className="num" min={2} max={MAX_HUDDLE_PARTICIPANTS} aria-label="Most people in one huddle" aria-invalid={!maxValid || undefined} value={max} onChange={(e) => setMax(e.target.value)} />
            <Button size="sm" variant="primary" type="submit" disabled={!maxValid || maxNum === s.maxParticipants || busy}>
              Save
            </Button>
          </form>
        </SettingRow>
        <SettingRow title="Live now" description="Huddles happening in conversations you can see.">
          <span>{live.size === 0 ? 'None' : `${live.size} live`}</span>
        </SettingRow>
      </section>
    </div>
  );
}
