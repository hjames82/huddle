import { clientBadge, type Channel, type Member } from '@huddle/shared';
import { Icon } from '../ui/Icon';

/** clients: the small tags shown across the app, kept apart from the client dialogs so they stay in the main bundle alone. */

/** "Client · Globex" tag next to a name. */
export function ClientTag({ member }: { member: Member | undefined | null }) {
  const label = clientBadge(member);
  if (!label) return null;
  return (
    <span className="tag accent client-tag" title="Client: sees only staff and their own company">
      {label}
    </span>
  );
}

/** "Client channel" tag for channel headers and lists. */
export function ClientChannelTag({ channel }: { channel: Pick<Channel, 'clientChannel'> }) {
  if (!channel.clientChannel) return null;
  return (
    <span className="tag client-channel-tag" title="Clients can be in this channel. Each client sees only staff and their own company.">
      <Icon name="briefcase" size={12} /> Client channel
    </span>
  );
}
