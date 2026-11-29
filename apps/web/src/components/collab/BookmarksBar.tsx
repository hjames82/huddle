import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BOOKMARK_TITLE_MAX, collabPath, isSafeBookmarkUrl, type Bookmark, type BookmarksState, type CollabLibrary } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { useSocketEvent } from '../../state/socket';
import { Modal } from '../Modal';
import { EmojiPicker } from '../EmojiPicker';
import { Icon } from '../ui/Icon';
import { Menu, MenuPopup, type MenuEntry } from '../ui/Menu';
import { Switch } from '../ui/Field';
import { useToast } from '../ui/Toast';
import { useCreateShared } from './CollabEmbeds';

type Editing = { mode: 'add'; kind: 'link' | 'folder'; parentId?: string | null } | { mode: 'edit'; b: Bookmark } | { mode: 'pick'; kind: 'canvas' | 'list' } | { mode: 'settings' };

/** Bookmarks under the channel header: links, canvases, lists and folders; drag to reorder. */
export function BookmarksBar({ channelId }: { channelId: string }) {
  const { wid } = useWorkspace();
  const nav = useNavigate();
  const toast = useToast();
  const create = useCreateShared();
  const [st, setSt] = useState<BookmarksState | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [folderOpen, setFolderOpen] = useState<string | null>(null);
  const folderRefs = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    let live = true;
    setSt(null);
    api
      .bookmarks(wid, channelId)
      .then((r) => live && setSt(r))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [wid, channelId]);
  useSocketEvent('bookmarks.updated', (p) => {
    if (p.channelId !== channelId) return;
    // Our own permissions may depend on the policy: refetch for canEdit.
    api.bookmarks(wid, channelId).then(setSt).catch(() => setSt((s) => (s ? { ...s, bookmarks: p.bookmarks, policy: p.policy } : s)));
  });

  if (!st || (!st.bookmarks.length && !st.canEdit)) return null;
  const top = st.bookmarks.filter((b) => !b.parentId);
  const inFolder = (id: string) => st.bookmarks.filter((b) => b.parentId === id);

  const open = (b: Bookmark) => {
    if (b.kind === 'link' && b.url && isSafeBookmarkUrl(b.url)) window.open(b.url, '_blank', 'noopener,noreferrer');
    else if ((b.kind === 'canvas' || b.kind === 'list') && b.refId) nav(collabPath(wid, b.kind, b.refId));
  };
  const remove = (b: Bookmark) => api.removeBookmark(wid, channelId, b.id).then(setSt).catch((e) => toast(errMsg(e), 'error'));
  const itemMenu = (b: Bookmark): MenuEntry[] => [
    { label: 'Open', icon: 'external', onSelect: () => open(b) },
    ...(st.canEdit
      ? [
          { label: 'Edit…', icon: 'edit' as const, onSelect: () => setEditing({ mode: 'edit', b }) },
          ...(b.kind !== 'folder' && st.bookmarks.some((f) => f.kind === 'folder')
            ? [
                {
                  label: 'Move to folder',
                  icon: 'folder' as const,
                  submenu: [
                    ...(b.parentId ? [{ label: 'Bookmarks bar', onSelect: () => api.updateBookmark(wid, channelId, b.id, { parentId: null }).then(setSt) }] : []),
                    ...st.bookmarks.filter((f) => f.kind === 'folder' && f.id !== b.parentId).map((f) => ({ label: f.title, onSelect: () => api.updateBookmark(wid, channelId, b.id, { parentId: f.id }).then(setSt) })),
                  ] as MenuEntry[],
                },
              ]
            : []),
          'sep' as const,
          { label: 'Remove', icon: 'trash' as const, danger: true, onSelect: () => remove(b) },
        ]
      : []),
  ];

  const drop = (targetId: string) => {
    if (!drag || drag === targetId) return;
    const ids = top.map((b) => b.id).filter((id) => id !== drag);
    ids.splice(ids.indexOf(targetId), 0, drag);
    setSt({ ...st, bookmarks: [...ids.map((id) => st.bookmarks.find((b) => b.id === id)!), ...st.bookmarks.filter((b) => b.parentId)] });
    api.reorderBookmarks(wid, channelId, ids).then(setSt).catch((e) => toast(errMsg(e), 'error'));
  };

  const addMenu: MenuEntry[] = [
    { label: 'Add a link', icon: 'link', onSelect: () => setEditing({ mode: 'add', kind: 'link' }) },
    { label: 'Bookmark a canvas', icon: 'file', onSelect: () => setEditing({ mode: 'pick', kind: 'canvas' }) },
    { label: 'Bookmark a list', icon: 'listUl', onSelect: () => setEditing({ mode: 'pick', kind: 'list' }) },
    { label: 'New folder', icon: 'folder', onSelect: () => setEditing({ mode: 'add', kind: 'folder' }) },
    'sep',
    { label: 'Create a list here', icon: 'plus', onSelect: () => create('list', channelId) },
    ...(st.canSetPolicy ? (['sep', { label: 'Bookmark settings…', icon: 'settings', onSelect: () => setEditing({ mode: 'settings' }) }] as MenuEntry[]) : []),
  ];

  return (
    <div className="bookmarks-bar" role="toolbar" aria-label="Bookmarks">
      {top.map((b) => (
        <span
          key={b.id}
          className={`bookmark ${drag === b.id ? 'dragging' : ''}`}
          draggable={st.canEdit}
          onDragStart={(e) => (setDrag(b.id), e.dataTransfer.setData('text/plain', b.id))}
          onDragEnd={() => setDrag(null)}
          onDragOver={(e) => st.canEdit && drag && e.preventDefault()}
          onDrop={(e) => (e.preventDefault(), drop(b.id))}
          onContextMenu={(e) => e.preventDefault()}
        >
          {b.kind === 'folder' ? (
            <>
              <button
                ref={(el) => {
                  if (el) folderRefs.current.set(b.id, el);
                }}
                type="button"
                className="bookmark-btn"
                aria-expanded={folderOpen === b.id}
                onClick={() => setFolderOpen((f) => (f === b.id ? null : b.id))}
              >
                <span aria-hidden>{b.emoji || <Icon name="folder" size={14} />}</span>
                <span className="bookmark-title">{b.title}</span>
                <Icon name="chevronDown" size={12} />
              </button>
              {folderOpen === b.id && (
                <MenuPopup
                  anchor={{ current: folderRefs.current.get(b.id) ?? null }}
                  label={b.title}
                  onClose={() => setFolderOpen(null)}
                  items={[
                    ...(inFolder(b.id).length ? inFolder(b.id).map((x) => ({ label: x.title, icon: (x.emoji ? <span>{x.emoji}</span> : x.kind === 'canvas' ? 'file' : x.kind === 'list' ? 'listUl' : 'link') as any, onSelect: () => open(x) })) : [{ label: <span className="muted">Empty folder</span>, disabled: true }]),
                    ...(st.canEdit
                      ? ([
                          'sep',
                          { label: 'Add a link here', icon: 'plus', onSelect: () => setEditing({ mode: 'add', kind: 'link', parentId: b.id }) },
                          { label: 'Rename folder', icon: 'edit', onSelect: () => setEditing({ mode: 'edit', b }) },
                          { label: 'Remove folder', icon: 'trash', danger: true, onSelect: () => remove(b) },
                        ] as MenuEntry[])
                      : []),
                  ]}
                />
              )}
            </>
          ) : (
            <button type="button" className="bookmark-btn" onClick={() => open(b)} title={b.url ?? b.title}>
              <span aria-hidden>{b.emoji || <Icon name={b.kind === 'canvas' ? 'file' : b.kind === 'list' ? 'listUl' : 'link'} size={14} />}</span>
              <span className="bookmark-title">{b.title}</span>
            </button>
          )}
          {b.kind !== 'folder' && (
            <Menu label={`${b.title} options`} className="bookmark-more" items={itemMenu(b)} width={220} tooltip={false}>
              <Icon name="moreH" size={12} />
            </Menu>
          )}
        </span>
      ))}
      {st.canEdit && (
        <Menu label="Add a bookmark" className="bookmark-add" items={addMenu} width={240}>
          <Icon name="plus" size={14} /> {top.length ? '' : 'Add a bookmark'}
        </Menu>
      )}
      {editing?.mode === 'add' || editing?.mode === 'edit' ? (
        <BookmarkDialog channelId={channelId} editing={editing} onClose={() => setEditing(null)} onSaved={setSt} />
      ) : editing?.mode === 'pick' ? (
        <PickDialog channelId={channelId} kind={editing.kind} onClose={() => setEditing(null)} onSaved={setSt} />
      ) : editing?.mode === 'settings' ? (
        <Modal title="Bookmark settings" onClose={() => setEditing(null)} size="sm">
          <div className="setting-row">
            <div>
              <b>Only channel managers can change bookmarks</b>
              <div className="hint">Managers are workspace admins and the person who created the channel. Guests can never change bookmarks.</div>
            </div>
            <Switch
              on={st.policy === 'managers'}
              label="Only managers can change bookmarks"
              onChange={(v) =>
                api
                  .setBookmarksPolicy(wid, channelId, v ? 'managers' : 'members')
                  .then(setSt)
                  .catch((e) => toast(errMsg(e), 'error'))
              }
            />
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function BookmarkDialog({ channelId, editing, onClose, onSaved }: { channelId: string; editing: Extract<Editing, { mode: 'add' | 'edit' }>; onClose: () => void; onSaved: (s: BookmarksState) => void }) {
  const { wid } = useWorkspace();
  const b = editing.mode === 'edit' ? editing.b : null;
  const kind = b?.kind ?? (editing.mode === 'add' ? editing.kind : 'link');
  const [title, setTitle] = useState(b?.title ?? '');
  const [url, setUrl] = useState(b?.url ?? 'https://');
  const [emoji, setEmoji] = useState<string | null>(b?.emoji ?? null);
  const [picker, setPicker] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const emojiBtn = useRef<HTMLButtonElement>(null);
  const isLink = kind === 'link';
  const valid = isLink ? isSafeBookmarkUrl(url.trim()) : !!title.trim();

  async function save() {
    try {
      const r = b
        ? await api.updateBookmark(wid, channelId, b.id, { title: title.trim() || undefined, ...(isLink ? { url: url.trim() } : {}), emoji })
        : await api.addBookmark(wid, channelId, { kind: kind as 'link' | 'folder', title: title.trim(), ...(isLink ? { url: url.trim() } : {}), emoji, parentId: editing.mode === 'add' ? editing.parentId ?? null : null });
      onSaved(r);
      onClose();
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  return (
    <Modal
      title={b ? 'Edit bookmark' : kind === 'folder' ? 'New folder' : 'Add a link'}
      onClose={onClose}
      size="sm"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={!valid} onClick={save}>
            {b ? 'Save' : 'Add'}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) save();
        }}
        className="bookmark-form"
      >
        {isLink && (
          <label className="field">
            <span className="field-label">Link</span>
            <input className="input" autoFocus type="url" value={url} onChange={(e) => (setUrl(e.target.value), setErr(null))} placeholder="https://" />
          </label>
        )}
        <div className="field">
          <span className="field-label">Name</span>
          <div className="bookmark-name-row">
            <button ref={emojiBtn} type="button" className="btn icon-only" aria-label="Choose an icon" onClick={() => setPicker((v) => !v)}>
              {emoji ?? <Icon name="emojiAdd" size={16} />}
            </button>
            <input className="input grow" autoFocus={!isLink} maxLength={BOOKMARK_TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={isLink ? 'Optional — defaults to the site name' : 'Folder name'} aria-label="Name" />
            {emoji && (
              <button type="button" className="icon-btn sm" aria-label="Remove icon" onClick={() => setEmoji(null)}>
                <Icon name="close" size={12} />
              </button>
            )}
          </div>
        </div>
        {picker && <EmojiPicker anchor={emojiBtn} onPick={(v) => (setEmoji(v), setPicker(false))} onClose={() => setPicker(false)} title="Bookmark icon" />}
        {err && <div className="error-text small">{err}</div>}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

function PickDialog({ channelId, kind, onClose, onSaved }: { channelId: string; kind: 'canvas' | 'list'; onClose: () => void; onSaved: (s: BookmarksState) => void }) {
  const { wid } = useWorkspace();
  const toast = useToast();
  const [lib, setLib] = useState<CollabLibrary | null>(null);
  useEffect(() => {
    api.collabLibrary(wid).then(setLib).catch(() => setLib({ canvases: [], lists: [] }));
  }, [wid]);
  const rows = lib ? (kind === 'canvas' ? lib.canvases.map((c) => ({ id: c.id, title: c.title })) : lib.lists.map((l) => ({ id: l.id, title: l.title }))) : null;
  return (
    <Modal title={kind === 'canvas' ? 'Bookmark a canvas' : 'Bookmark a list'} onClose={onClose} size="sm">
      {!rows ? (
        <p className="muted">Loading…</p>
      ) : !rows.length ? (
        <p className="muted">No {kind === 'canvas' ? 'canvases' : 'lists'} you can open yet.</p>
      ) : (
        <ul className="pick-list">
          {rows.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                onClick={() =>
                  api
                    .addBookmark(wid, channelId, { kind, refId: r.id })
                    .then((s) => (onSaved(s), onClose()))
                    .catch((e) => toast(errMsg(e), 'error'))
                }
              >
                <Icon name={kind === 'canvas' ? 'file' : 'listUl'} size={16} /> {r.title}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
