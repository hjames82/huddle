import { Fragment, useMemo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { emojiByName, messageToPlain, parseMessage, type Block, type Inline } from '@huddle/shared';
import { useWorkspace } from '../state/workspace';
import { useEmoji } from '../state/emoji';
import { useChannelDirectory } from '../lib/channels';
import { EmojiName } from './Emoji';

const ONLY_EMOJI = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s)+$/u;

/** A message of only emoji (up to 23) is shown large, like other chat apps. */
function isJumbo(blocks: Block[]): boolean {
  if (blocks.length !== 1 || blocks[0].type !== 'paragraph') return false;
  let count = 0;
  for (const s of blocks[0].children) {
    if (s.type === 'emoji') count++;
    else if (s.type === 'text' && ONLY_EMOJI.test(s.text)) count += [...s.text.replace(/\s/g, '')].filter((c) => /\p{Extended_Pictographic}/u.test(c)).length;
    else if (s.type !== 'br') return false;
  }
  return count > 0 && count <= 23;
}

/**
 * Renders a message body using the shared Slack-style markup: blocks (paragraphs, lists,
 * quotes, code) containing inline segments. Everything is plain React elements — no HTML injection.
 * `trailing` (e.g. "(edited)") is placed at the end of the last line.
 */
export function Body({ body, trailing }: { body: string; trailing?: ReactNode }) {
  const { wid, memberMap, me } = useWorkspace();
  const { customByName, imageUrl } = useEmoji();
  const blocks = useMemo(() => parseMessage(body), [body]);
  const dir = useChannelDirectory(body.includes('<#'));

  const inline = (list: Inline[]): ReactNode =>
    list.map((s, i) => {
      switch (s.type) {
        case 'text':
          return <Fragment key={i}>{s.text}</Fragment>;
        case 'br':
          return <br key={i} />;
        case 'bold':
          return <strong key={i}>{inline(s.children)}</strong>;
        case 'italic':
          return <em key={i}>{inline(s.children)}</em>;
        case 'strike':
          return <del key={i}>{inline(s.children)}</del>;
        case 'code':
          return <code key={i}>{s.text}</code>;
        case 'link':
          return (
            <a key={i} href={s.url} target="_blank" rel="noreferrer noopener" title={s.label ? s.url : undefined}>
              {s.label ?? s.url}
            </a>
          );
        case 'broadcast':
          return (
            <span key={i} className="mention me">
              {s.text}
            </span>
          );
        case 'mention':
          return (
            <span key={i} className={`mention ${s.userId === me.userId ? 'me' : ''}`}>
              @{memberMap.get(s.userId)?.displayName ?? 'unknown'}
            </span>
          );
        case 'channel': {
          const name = dir.nameOf(s.channelId);
          return name ? (
            <Link key={i} className="channel-link" to={`/w/${wid}/c/${s.channelId}`}>
              #{name}
            </Link>
          ) : (
            <span key={i} className="channel-link unknown" title="You don't have access to this channel">
              #private-channel
            </span>
          );
        }
        case 'emoji':
          return <EmojiName key={i} name={s.name} custom={customByName.get(s.name)} imageUrl={imageUrl} />;
      }
    });

  const block = (b: Block, i: number, last: boolean): ReactNode => {
    switch (b.type) {
      case 'paragraph':
        return (
          <p key={i}>
            {inline(b.children)}
            {last && trailing}
          </p>
        );
      case 'code':
        return (
          <pre key={i} className="code-block">
            <code>{b.text}</code>
          </pre>
        );
      case 'quote':
        return <blockquote key={i}>{b.children.map((c, j) => block(c, j, false))}</blockquote>;
      case 'list': {
        const items = b.items.map((it, j) => <li key={j}>{inline(it)}</li>);
        return b.ordered ? (
          <ol key={i} start={b.start}>
            {items}
          </ol>
        ) : (
          <ul key={i}>{items}</ul>
        );
      }
    }
  };

  const lastIsPara = blocks[blocks.length - 1]?.type === 'paragraph';
  return (
    <div className={`md ${isJumbo(blocks) ? 'jumbo' : ''}`}>
      {blocks.map((b, i) => block(b, i, i === blocks.length - 1))}
      {!lastIsPara && trailing}
    </div>
  );
}

/** Plain-text preview of a body (for notifications, search snippets). */
export function usePlainBody() {
  const { memberMap } = useWorkspace();
  return (body: string) => messageToPlain(body, { userName: (id) => memberMap.get(id)?.displayName, emoji: emojiByName });
}
