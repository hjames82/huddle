import { highlightRuns, parseBodyWithGroups } from '@huddle/shared';
import { useWorkspace } from '../state/workspace';
import { usePeople } from '../state/people';

/** Plain text with search terms wrapped in <mark>. */
export function Highlight({ text, terms }: { text: string; terms: string[] }) {
  return (
    <>
      {highlightRuns(text, terms).map((r, i) => (r.hit ? <mark key={i}>{r.text}</mark> : <span key={i}>{r.text}</span>))}
    </>
  );
}

/** A message body rendered like <Body>, with matching words highlighted (for search results). */
export function HighlightBody({ body, terms }: { body: string; terms: string[] }) {
  const { memberMap, me } = useWorkspace();
  const { groupMap } = usePeople();
  return (
    <>
      {parseBodyWithGroups(body).map((s, i) => {
        switch (s.type) {
          case 'text':
            return <Highlight key={i} text={s.text} terms={terms} />;
          case 'bold':
            return (
              <strong key={i}>
                <Highlight text={s.text} terms={terms} />
              </strong>
            );
          case 'italic':
            return (
              <em key={i}>
                <Highlight text={s.text} terms={terms} />
              </em>
            );
          case 'code':
            return (
              <code key={i}>
                <Highlight text={s.text} terms={terms} />
              </code>
            );
          case 'link':
            return (
              <a key={i} href={s.url} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>
                <Highlight text={s.url} terms={terms} />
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
          case 'group':
            return (
              <span key={i} className="mention group">
                @{groupMap.get(s.groupId)?.handle ?? 'unknown-group'}
              </span>
            );
        }
      })}
    </>
  );
}
