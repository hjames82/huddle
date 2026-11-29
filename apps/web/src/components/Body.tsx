import { Link } from 'react-router-dom';
import { decodeGroupMentions, parseBodyWithGroups, parsePermalink, permalinkPath } from '@huddle/shared';
import { useWorkspace } from '../state/workspace';
import { usePeople } from '../state/people';

/** Renders a message body using the shared markdown subset. */
export function Body({ body }: { body: string }) {
  const { wid, memberMap, me } = useWorkspace();
  const { groupMap, openProfile } = usePeople();
  const segs = parseBodyWithGroups(body);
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
          case 'link': {
            // Links to messages in this workspace open in place.
            const p = parsePermalink(s.url);
            if (p && p.workspaceId === wid)
              return (
                <Link key={i} to={permalinkPath(p.workspaceId, p.channelId, p.messageId)}>
                  {s.url}
                </Link>
              );
            return (
              <a key={i} href={s.url} target="_blank" rel="noreferrer noopener">
                {s.url}
              </a>
            );
          }
          case 'broadcast':
            return (
              <span key={i} className="mention me">
                {s.text}
              </span>
            );
          case 'mention':
            return (
              <button key={i} type="button" className={`mention ${s.userId === me.userId ? 'me' : ''}`} onClick={() => openProfile(s.userId)}>
                @{memberMap.get(s.userId)?.displayName ?? 'unknown'}
              </button>
            );
          case 'group': {
            const g = groupMap.get(s.groupId);
            return (
              <span key={i} className={`mention group ${g?.memberIds.includes(me.userId) ? 'me' : ''}`} title={g ? `${g.name} · ${g.memberIds.length} people` : undefined}>
                @{g?.handle ?? 'unknown-group'}
              </span>
            );
          }
        }
      })}
    </>
  );
}

/** Plain-text preview of a body (for notifications, search snippets). */
export function usePlainBody() {
  const { memberMap } = useWorkspace();
  const { groupMap } = usePeople();
  return (body: string) => decodeGroupMentions(body, groupMap).replace(/<@([0-9a-f-]{36})>/g, (_, id) => `@${memberMap.get(id)?.displayName ?? 'unknown'}`);
}
