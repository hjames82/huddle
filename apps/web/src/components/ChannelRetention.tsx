import { channelRetentionLabel, type Channel } from '@huddle/shared';
import { api } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { RetentionSelect } from './ControlBits';

/** Channel details → Settings (admins): how long this channel keeps messages. */
export function ChannelRetentionRow({ channel, onChanged, run }: { channel: Channel; onChanged: (c: Channel) => void; run: (fn: () => Promise<void>, ok?: string) => Promise<void> }) {
  const { wid, workspace } = useWorkspace();
  const ws = workspace.settings.messageRetentionDays;
  return (
    <div className="setting-row retention-row">
      <div className="retention-text">
        <b>Keep messages</b>
        <div className="hint">
          Overrides the workspace policy for this channel only. Older messages are deleted every hour. Now: {channelRetentionLabel(channel.retentionDays, ws).toLowerCase()}.
        </div>
      </div>
      <RetentionSelect
        label="Keep messages in this channel"
        value={channel.retentionDays}
        workspaceDays={ws}
        onChange={(v) =>
          run(async () => {
            const r = await api.setChannelRetention(wid, channel.id, v);
            onChanged({ ...channel, retentionDays: r.channel.retentionDays });
          }, 'Retention updated')
        }
      />
    </div>
  );
}
