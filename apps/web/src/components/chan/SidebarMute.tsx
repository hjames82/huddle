import type { Channel } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import type { MenuItem } from '../ui/Menu';
import { useToast } from '../ui/Toast';

/** chan: "Mute conversation" / "Unmute" for a sidebar row's menu (badges and notifications follow it). */
export function useMuteToggle(c: Channel): MenuItem {
  const { wid, upsertChannel, channelLabel } = useWorkspace();
  const toast = useToast();
  const muted = !!c.muted;
  const isDm = c.kind === 'dm' || c.kind === 'group_dm';
  return {
    label: muted ? (isDm ? 'Unmute conversation' : 'Unmute channel') : isDm ? 'Mute conversation' : 'Mute channel',
    icon: muted ? 'bell' : 'bellOff',
    onSelect: async () => {
      upsertChannel({ ...c, muted: !muted }); // optimistic
      try {
        const r = await api.setChannelPrefs(wid, c.id, { muted: !muted });
        if (r.channel) upsertChannel(r.channel);
        toast(muted ? `Unmuted ${channelLabel(c)}` : `Muted ${channelLabel(c)} — no badges or notifications`, 'success');
      } catch (e) {
        upsertChannel(c);
        toast(errMsg(e), 'error');
      }
    },
  };
}
