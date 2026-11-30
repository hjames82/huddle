import { channelColor, type Channel } from '@huddle/shared';
import { useAuth } from '../../state/auth';
import { useWorkspace } from '../../state/workspace';
import { Avatar } from '../Avatar';
import { Icon } from '../ui/Icon';

/**
 * The little icon in front of a conversation: the channel's emoji on its colour when set,
 * a lock for private channels, # otherwise (on a coloured tile with `tile`); an avatar for DMs and a count tile for group DMs.
 */
export function ChannelGlyph({ channel: c, size = 18, presence = false, tile = false }: { channel: Channel; size?: number; presence?: boolean; /** v2: channels without an emoji get a coloured tile too. */ tile?: boolean }) {
  const { user } = useAuth();
  const { memberMap, online } = useWorkspace();
  if (c.kind === 'dm') {
    const other = (c.memberIds ?? []).find((id) => id !== user?.id) ?? user?.id ?? '';
    const m = memberMap.get(other);
    return <Avatar name={m?.displayName ?? '?'} url={m?.avatarUrl} id={other} size={size + 2} online={presence ? online.has(other) : undefined} />;
  }
  if (c.kind === 'group_dm') {
    const n = (c.memberIds ?? []).filter((id) => id !== user?.id).length;
    return (
      <span className="ch-glyph group" style={{ width: size + 2, height: size + 2 }} aria-hidden>
        {n}
      </span>
    );
  }
  if (c.iconEmoji)
    return (
      <span className="ch-glyph emoji" style={{ width: size, height: size, background: channelColor(c), fontSize: Math.round(size * 0.62) }} aria-hidden>
        {c.iconEmoji}
      </span>
    );
  if (tile)
    return (
      <span className="ch-glyph emoji tiled" style={{ width: size, height: size, background: channelColor(c) }} aria-hidden>
        {c.kind === 'private' ? <Icon name="lock" size={Math.round(size * 0.6)} strokeWidth={2.4} /> : <Icon name="hash" size={Math.round(size * 0.62)} strokeWidth={2.4} />}
      </span>
    );
  return (
    <span className="ch-glyph plain" style={{ width: size, height: size }} aria-hidden>
      {c.kind === 'private' ? <Icon name="lock" size={Math.round(size * 0.78)} /> : <Icon name="hash" size={Math.round(size * 0.82)} />}
    </span>
  );
}
