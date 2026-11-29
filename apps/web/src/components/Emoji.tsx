import { emojiByName, emojiTokenName } from '@huddle/shared';
import { useEmoji } from '../state/emoji';

/**
 * Renders an emoji value: a standard character, or a `:name:` token that is either a custom
 * workspace emoji (image) or a standard shortcode. Unknown tokens show as text.
 */
export function EmojiGlyph({ value, className }: { value: string; className?: string }) {
  const { customByName, imageUrl } = useEmoji();
  const name = emojiTokenName(value);
  if (!name) return <span className={className}>{value}</span>;
  return <EmojiName name={name} className={className} custom={customByName.get(name)} imageUrl={imageUrl} />;
}

export function EmojiName({
  name,
  className,
  custom,
  imageUrl,
}: {
  name: string;
  className?: string;
  custom?: Parameters<ReturnType<typeof useEmoji>['imageUrl']>[0];
  imageUrl?: ReturnType<typeof useEmoji>['imageUrl'];
}) {
  if (custom && imageUrl) {
    return <img className={`emoji-img ${className ?? ''}`} src={imageUrl(custom)} alt={`:${name}:`} title={`:${name}:`} draggable={false} />;
  }
  const std = emojiByName(name);
  if (std) {
    return (
      <span className={`emoji ${className ?? ''}`} title={`:${name}:`}>
        {std}
      </span>
    );
  }
  return <span className={className}>{`:${name}:`}</span>;
}

/** Accessible label for an emoji value (for reaction buttons). */
export function emojiLabel(value: string): string {
  const name = emojiTokenName(value);
  return name ? `:${name}:` : value;
}
