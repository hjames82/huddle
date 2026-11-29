import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { collabPath, extractCollabLinks, type CollabCard, type CollabKind, type Message } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { relLabel } from '../../lib/time';
import { Icon } from '../ui/Icon';
import { Menu } from '../ui/Menu';
import { useToast } from '../ui/Toast';
import { PollCard, PollDialog } from './Polls';

/** Poll card and canvas/list link cards for a message (cards only for things the viewer can open). */
export function CollabEmbeds({ m }: { m: Message }) {
  const { wid } = useWorkspace();
  const links = extractCollabLinks(m.body).filter((l) => l.workspaceId === wid);
  return (
    <>
      {m.poll && <PollCard m={m} />}
      {links.map((l) => (
        <CollabLinkCard key={l.id} kind={l.kind} id={l.id} />
      ))}
    </>
  );
}

const cardCache = new Map<string, Promise<CollabCard | null>>();

export function CollabLinkCard({ kind, id }: { kind: CollabKind; id: string }) {
  const { wid } = useWorkspace();
  const nav = useNavigate();
  const [card, setCard] = useState<CollabCard | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const key = `${wid}:${kind}:${id}`;
    if (!cardCache.has(key)) {
      cardCache.set(
        key,
        api
          .collabCard(wid, kind, id)
          .then((r) => r.card)
          .catch(() => null),
      );
      // Titles change; don't keep the answer for long.
      window.setTimeout(() => cardCache.delete(key), 30_000);
    }
    cardCache.get(key)!.then((c) => live && setCard(c));
    return () => {
      live = false;
    };
  }, [wid, kind, id]);
  if (card === undefined) return null;
  if (card === null)
    return (
      <div className="collab-card locked">
        <span className="collab-card-icon" aria-hidden>
          <Icon name="lock" size={18} />
        </span>
        <div className="grow">
          <div className="collab-card-title">{kind === 'canvas' ? 'Canvas' : 'List'}</div>
          <div className="muted small">You don’t have access to this {kind}.</div>
        </div>
      </div>
    );
  return (
    <button type="button" className="collab-card" onClick={() => nav(collabPath(wid, kind, id))}>
      <span className={`collab-card-icon ${kind}`} aria-hidden>
        <Icon name={kind === 'canvas' ? 'file' : 'listUl'} size={18} />
      </span>
      <span className="grow">
        <span className="collab-card-title">{card.title}</span>
        <span className="collab-card-sub muted small">
          {kind === 'canvas' ? 'Canvas' : `List · ${card.itemCount ?? 0} ${card.itemCount === 1 ? 'item' : 'items'}`} · Updated {relLabel(card.updatedAt)}
          {card.level === 'view' ? ' · View only' : ''}
        </span>
        {card.snippet && <span className="collab-card-snippet">{card.snippet}</span>}
      </span>
      <Icon name="chevronRight" size={16} />
    </button>
  );
}

/** Create a canvas or list already shared with a channel (members can edit), post its card there and open it. */
export function useCreateShared() {
  const { wid } = useWorkspace();
  const nav = useNavigate();
  const toast = useToast();
  return async (kind: CollabKind, channelId: string, parentId?: string) => {
    try {
      const shares = [{ principalType: 'channel' as const, principalId: channelId, level: 'edit' as const }];
      const id =
        kind === 'canvas'
          ? (await api.createCanvas(wid, { title: 'Untitled canvas', shares })).canvas.id
          : (await api.createList(wid, { title: 'Untitled list', shares })).list.id;
      await api.postMessage(wid, channelId, { body: `${window.location.origin}${collabPath(wid, kind, id)}`, ...(parentId ? { parentId } : {}) });
      nav(collabPath(wid, kind, id));
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  };
}

/** The composer's + menu: upload, create a poll / canvas / list. */
export function ComposerPlusMenu({ channelId, parentId, onUpload, canUpload }: { channelId: string; parentId?: string; onUpload?: () => void; canUpload: boolean }) {
  const { me } = useWorkspace();
  const [poll, setPoll] = useState(false);
  const create = useCreateShared();
  const guest = me.role === 'guest';
  return (
    <>
      <Menu
        label="Attach or create"
        className="cb-btn attach"
        placement="up"
        width={240}
        items={[
          ...(canUpload && onUpload ? [{ label: 'Upload from your computer', icon: 'upload' as const, onSelect: onUpload }, 'sep' as const] : []),
          { label: 'Create a poll', icon: 'chart' as const, onSelect: () => setPoll(true) },
          ...(guest
            ? []
            : [
                { label: 'Create a canvas', icon: 'file' as const, onSelect: () => create('canvas', channelId, parentId) },
                { label: 'Create a list', icon: 'listUl' as const, onSelect: () => create('list', channelId, parentId) },
              ]),
        ]}
      >
        <Icon name="plus" size={16} strokeWidth={2.2} />
      </Menu>
      {poll && <PollDialog channelId={channelId} parentId={parentId} onClose={() => setPoll(false)} />}
    </>
  );
}
