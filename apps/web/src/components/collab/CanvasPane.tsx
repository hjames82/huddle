import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { accessLabel, personName, type Canvas, type CanvasNode, type CanvasVersion } from '@huddle/shared';
import { api, errMsg, tokenStore } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { useSocketEvent } from '../../state/socket';
import { fullLabel, relLabel } from '../../lib/time';
import type { SyncStatus } from '../../lib/yjsSocket';
import { Avatar } from '../Avatar';
import { Empty } from '../Empty';
import { Modal } from '../Modal';
import { Icon } from '../ui/Icon';
import { Menu, type MenuEntry } from '../ui/Menu';
import { useToast } from '../ui/Toast';
import { useConfirm } from '../ui/Confirm';
import type { Presence } from './CanvasEditor';

// The editor (TipTap + Yjs) is loaded only when a canvas is opened.
const CanvasEditor = lazy(() => import('./CanvasEditor').then((m) => ({ default: m.CanvasEditor })));
import { ShareDialog } from './ShareDialog';

const STATUS: Record<SyncStatus, string> = { connecting: 'Connecting…', synced: 'Saved', offline: 'Offline — changes will sync when you reconnect', error: 'Not saved' };

/** A channel's Canvas tab: the canvas, or a prompt to start it. */
export function ChannelCanvasTab({ channelId }: { channelId: string }) {
  const { wid } = useWorkspace();
  const toast = useToast();
  const [state, setState] = useState<{ canvas: Canvas | null; canCreate: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setState(null);
    api
      .channelCanvas(wid, channelId)
      .then((r) => live && setState(r))
      .catch((e) => live && setErr(errMsg(e)));
    return () => {
      live = false;
    };
  }, [wid, channelId]);
  if (err) return <div className="error-box inset">{err}</div>;
  if (!state) return <div className="pane-loading muted">Loading canvas…</div>;
  if (!state.canvas)
    return (
      <Empty
        icon="file"
        title="No canvas yet"
        action={
          state.canCreate ? (
            <button
              type="button"
              className="btn primary"
              onClick={() =>
                api
                  .startChannelCanvas(wid, channelId)
                  .then((r) => setState({ canvas: r.canvas, canCreate: true }))
                  .catch((e) => toast(errMsg(e), 'error'))
              }
            >
              <Icon name="plus" size={14} /> Start the canvas
            </button>
          ) : undefined
        }
      >
        A canvas is a shared document for this conversation — notes, plans, checklists and links everyone here can edit together.
      </Empty>
    );
  return <CanvasPane initial={state.canvas} embedded />;
}

/** Loads a canvas by id (standalone page). */
export function CanvasById({ id }: { id: string }) {
  const { wid } = useWorkspace();
  const [canvas, setCanvas] = useState<Canvas | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setCanvas(null);
    setErr(null);
    api
      .getCanvas(wid, id)
      .then((r) => live && setCanvas(r.canvas))
      .catch((e) => live && setErr(errMsg(e)));
    return () => {
      live = false;
    };
  }, [wid, id]);
  if (err)
    return (
      <Empty icon="lock" title="Can’t open this canvas">
        {err}. It may have been deleted, or it hasn’t been shared with you.
      </Empty>
    );
  if (!canvas) return <div className="pane-loading muted">Loading canvas…</div>;
  return <CanvasPane key={canvas.id} initial={canvas} />;
}

export function CanvasPane({ initial, embedded }: { initial: Canvas; embedded?: boolean }) {
  const { wid, me, memberMap, channels } = useWorkspace();
  const nav = useNavigate();
  const toast = useToast();
  const ask = useConfirm();
  const [canvas, setCanvas] = useState(initial);
  const [title, setTitle] = useState(initial.title);
  const [status, setStatus] = useState<{ s: SyncStatus; error: string | null }>({ s: 'connecting', error: null });
  const [presence, setPresence] = useState<Presence[]>([]);
  const [modal, setModal] = useState<'share' | 'versions' | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => setTitle(canvas.title), [canvas.title]);
  const canEdit = canvas.level === 'edit';

  useSocketEvent('canvas.meta', (p) => {
    if (p.canvasId !== canvas.id) return;
    if (p.deleted) return setGone(true);
    if (p.title) setCanvas((c) => ({ ...c, title: p.title! }));
    else api.getCanvas(wid, canvas.id).then((r) => setCanvas(r.canvas)).catch(() => setGone(true));
  });

  if (gone) return <Empty icon="file" title="This canvas is no longer available">It was deleted, or you no longer have access.</Empty>;

  const saveTitle = () => {
    const v = title.trim();
    if (!v || v === canvas.title) return setTitle(canvas.title);
    api
      .renameCanvas(wid, canvas.id, v)
      .then((r) => setCanvas(r.canvas))
      .catch((e) => (toast(errMsg(e), 'error'), setTitle(canvas.title)));
  };
  const others = presence.filter((p, i, l) => p.userId !== me.userId && l.findIndex((x) => x.userId === p.userId) === i);
  const menu: MenuEntry[] = [
    ...(!canvas.channelId && canvas.canManage ? [{ label: 'Share…', icon: 'userPlus' as const, onSelect: () => setModal('share') }] : []),
    { label: 'Version history', icon: 'history', onSelect: () => setModal('versions') },
    { label: 'Download as Markdown', icon: 'download', onSelect: () => window.open(api.canvasMarkdownUrl(wid, canvas.id, tokenStore.get()), '_blank') },
    ...(canvas.canManage
      ? [
          'sep' as const,
          {
            label: 'Delete canvas',
            icon: 'trash' as const,
            danger: true,
            onSelect: async () => {
              if (!(await ask({ title: 'Delete this canvas?', body: 'Everyone loses access to it, and its bookmarks are removed. This can’t be undone.', confirmLabel: 'Delete', danger: true }))) return;
              api
                .deleteCanvas(wid, canvas.id)
                .then(() => (embedded ? setGone(true) : nav(`/w/${wid}/canvases`)))
                .catch((e) => toast(errMsg(e), 'error'));
            },
          },
        ]
      : []),
  ];

  return (
    <div className={`canvas-pane ${embedded ? 'embedded' : ''}`}>
      <div className="canvas-head">
        <div className="canvas-meta-row">
          <span className={`sync-dot ${status.s}`} aria-hidden />
          <span className="muted small" role="status">
            {status.error ?? (canEdit ? STATUS[status.s] : 'View only')}
            {canvas.updatedBy && ` · Edited ${relLabel(canvas.updatedAt)} by ${personName(canvas.updatedBy, (x) => memberMap.get(x)?.displayName, 'someone')}`}
          </span>
          <div className="grow" />
          {others.length > 0 && (
            <span className="avatar-stack canvas-presence" aria-label={`Also here: ${others.map((o) => o.name).join(', ')}`}>
              {others.slice(0, 5).map((o) => (
                <span key={o.userId} className="presence-ring" style={{ borderColor: o.color }} title={`${o.name} is here`}>
                  <Avatar id={o.userId} name={o.name} url={memberMap.get(o.userId)?.avatarUrl} size={24} />
                </span>
              ))}
            </span>
          )}
          {!canvas.channelId && canvas.canManage && (
            <button type="button" className="btn sm" onClick={() => setModal('share')}>
              <Icon name="userPlus" size={14} /> {accessLabel(canvas.shares, (id) => channels.find((c) => c.id === id)?.name)}
            </button>
          )}
          <Menu label="Canvas actions" items={menu} align="end" width={240}>
            <Icon name="moreH" size={16} />
          </Menu>
        </div>
      </div>
      <Suspense fallback={<div className="pane-loading muted">Loading editor…</div>}>
      <CanvasEditor
        canvasId={canvas.id}
        readOnly={!canEdit}
        onStatus={(s, error) => setStatus({ s, error })}
        onPresence={setPresence}
        header={
          <input
            className="canvas-title"
            aria-label="Canvas title"
            value={title}
            readOnly={!canEdit}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={saveTitle}
            onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
          />
        }
      />
      </Suspense>
      {modal === 'share' && <ShareDialog kind="canvas" id={canvas.id} title={canvas.title} shares={canvas.shares} onClose={() => setModal(null)} onSaved={(shares) => setCanvas((c) => ({ ...c, shares }))} />}
      {modal === 'versions' && <VersionsDialog canvas={canvas} onClose={() => setModal(null)} onRestored={setCanvas} />}
    </div>
  );
}

function VersionsDialog({ canvas, onClose, onRestored }: { canvas: Canvas; onClose: () => void; onRestored: (c: Canvas) => void }) {
  const { wid, memberMap } = useWorkspace();
  const toast = useToast();
  const [versions, setVersions] = useState<CanvasVersion[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [doc, setDoc] = useState<CanvasNode | null>(null);
  const load = () => api.canvasVersions(wid, canvas.id).then((r) => setVersions(r.versions));
  useEffect(() => {
    load().catch((e) => toast(errMsg(e), 'error'));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!sel) return setDoc(null);
    api.canvasVersion(wid, canvas.id, sel).then((r) => setDoc(r.doc)).catch(() => setDoc(null));
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps
  const canEdit = canvas.level === 'edit';
  return (
    <Modal
      title="Version history"
      subtitle="Snapshots are saved automatically every few minutes while people edit."
      onClose={onClose}
      size="xl"
      footer={
        <>
          {canEdit && (
            <button type="button" className="btn ghost" onClick={() => api.saveCanvasVersion(wid, canvas.id).then(load).then(() => toast('Version saved', 'success'))}>
              Save a version now
            </button>
          )}
          <div className="grow" />
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          {canEdit && (
            <button
              type="button"
              className="btn primary"
              disabled={!sel}
              onClick={() =>
                api
                  .restoreCanvasVersion(wid, canvas.id, sel!)
                  .then((r) => {
                    onRestored(r.canvas);
                    toast('Version restored for everyone', 'success');
                    onClose();
                  })
                  .catch((e) => toast(errMsg(e), 'error'))
              }
            >
              Restore this version
            </button>
          )}
        </>
      }
    >
      <div className="versions">
        <ul className="versions-list">
          {versions === null && <li className="muted">Loading…</li>}
          {versions?.length === 0 && <li className="muted small">No versions yet. They appear once people have been editing for a while.</li>}
          {versions?.map((v) => (
            <li key={v.id}>
              <button type="button" className={sel === v.id ? 'on' : ''} onClick={() => setSel(v.id)}>
                <b>{fullLabel(v.createdAt)}</b>
                <span className="muted small">
                  {v.reason === 'manual' ? 'Saved' : v.reason === 'restore' ? 'Before a restore' : 'Auto-saved'}
                  {v.createdBy ? ` · ${personName(v.createdBy, (x) => memberMap.get(x)?.displayName)}` : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="versions-preview">{doc ? <CanvasDocView doc={doc} /> : <p className="muted">Pick a version to preview it.</p>}</div>
      </div>
    </Modal>
  );
}

/** Read-only rendering of canvas JSON (version previews). Text only — never raw HTML. */
export function CanvasDocView({ doc }: { doc: CanvasNode }) {
  return <div className="canvas-prose readonly">{(doc.content ?? []).map((n, i) => renderNode(n, i))}</div>;
}

function renderInline(nodes: CanvasNode[] = []): ReactNode[] {
  return nodes.map((n, i) => {
    if (n.type === 'hardBreak') return <br key={i} />;
    if (n.type === 'mention') return <span key={i} className="mention">{`${n.attrs?.mentionSuggestionChar === '#' ? '#' : '@'}${String(n.attrs?.label ?? '')}`}</span>;
    if (n.type !== 'text') return renderNode(n, i);
    let el: ReactNode = n.text;
    for (const m of n.marks ?? []) {
      if (m.type === 'bold') el = <strong>{el}</strong>;
      else if (m.type === 'italic') el = <em>{el}</em>;
      else if (m.type === 'strike') el = <s>{el}</s>;
      else if (m.type === 'code') el = <code>{el}</code>;
      else if (m.type === 'link' && typeof m.attrs?.href === 'string' && /^(https?:|mailto:)/i.test(m.attrs.href)) el = <a href={m.attrs.href} target="_blank" rel="noopener noreferrer nofollow">{el}</a>;
    }
    return <span key={i}>{el}</span>;
  });
}

function renderNode(n: CanvasNode, key: number): ReactNode {
  const kids = () => (n.content ?? []).map((c, i) => renderNode(c, i));
  switch (n.type) {
    case 'paragraph':
      return <p key={key}>{renderInline(n.content)}</p>;
    case 'heading': {
      const lvl = Math.min(3, Math.max(1, Number(n.attrs?.level ?? 1)));
      return lvl === 1 ? <h1 key={key}>{renderInline(n.content)}</h1> : lvl === 2 ? <h2 key={key}>{renderInline(n.content)}</h2> : <h3 key={key}>{renderInline(n.content)}</h3>;
    }
    case 'bulletList':
      return <ul key={key}>{kids()}</ul>;
    case 'orderedList':
      return <ol key={key}>{kids()}</ol>;
    case 'listItem':
      return <li key={key}>{kids()}</li>;
    case 'taskList':
      return <ul key={key} data-type="taskList">{kids()}</ul>;
    case 'taskItem':
      return (
        <li key={key} data-checked={!!n.attrs?.checked}>
          <input type="checkbox" checked={!!n.attrs?.checked} readOnly aria-label="Checklist item" /> <div>{kids()}</div>
        </li>
      );
    case 'blockquote':
      return <blockquote key={key}>{kids()}</blockquote>;
    case 'codeBlock':
      return (
        <pre key={key}>
          <code>{(n.content ?? []).map((c) => c.text ?? '').join('')}</code>
        </pre>
      );
    case 'horizontalRule':
      return <hr key={key} />;
    case 'image':
      return <span key={key} className="muted small">[image]</span>;
    case 'table':
      return (
        <table key={key}>
          <tbody>{kids()}</tbody>
        </table>
      );
    case 'tableRow':
      return <tr key={key}>{kids()}</tr>;
    case 'tableHeader':
      return <th key={key}>{kids()}</th>;
    case 'tableCell':
      return <td key={key}>{kids()}</td>;
    default:
      return <div key={key}>{kids()}</div>;
  }
}
