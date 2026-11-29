import { parseBody } from '@huddle/shared';
import { useWorkspace } from '../state/workspace';

/** Renders a message body using the shared markdown subset. */
export function Body({ body }: { body: string }) {
  const { memberMap, me } = useWorkspace();
  const segs = parseBody(body);
  return (
    <>
      {segs.map((s, i) => {
        switch (s.type) {
          case 'text':
            return <span key={i}>{s.text}</span>;
          case 'bold':
            return <strong key={i}>{s.text}</strong>;
          case 'italic':
            return <em key={i}>{s.text}</em>;
          case 'code':
            return <code key={i}>{s.text}</code>;
          case 'link':
            return (
              <a key={i} href={s.url} target="_blank" rel="noreferrer noopener">
                {s.url}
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
        }
      })}
    </>
  );
}

/** Plain-text preview of a body (for notifications, search snippets). */
export function usePlainBody() {
  const { memberMap } = useWorkspace();
  return (body: string) => body.replace(/<@([0-9a-f-]{36})>/g, (_, id) => `@${memberMap.get(id)?.displayName ?? 'unknown'}`);
}
