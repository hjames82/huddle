import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { collabPath, personName, type CollabLibrary, type CollabSearchHit } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { relLabel } from '../lib/time';
import { Empty } from '../components/Empty';
import { Highlight } from '../components/Highlight';
import { Icon } from '../components/ui/Icon';
import { Tabs } from '../components/ui/Tabs';
import { useToast } from '../components/ui/Toast';
import { CanvasById } from '../components/collab/CanvasPane';
import { ListById } from '../components/collab/ListView';
import { PageHead } from './PageHead';

export function CanvasPage() {
  const { id = '' } = useParams();
  return (
    <div className="pane page canvas-page">
      <CanvasById id={id} />
    </div>
  );
}

export function ListPage() {
  const { id = '' } = useParams();
  return (
    <div className="pane page list-page">
      <ListById key={id} id={id} />
    </div>
  );
}

/** Canvases & lists you can open (standalone, shared with you, and your channels' canvases). */
export function CollabLibraryPage() {
  const { wid, me, channels, memberMap } = useWorkspace();
  const nav = useNavigate();
  const toast = useToast();
  const [lib, setLib] = useState<CollabLibrary | null>(null);
  const [tab, setTab] = useState<'canvases' | 'lists'>('canvases');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.collabLibrary(wid).then(setLib).catch((e) => setErr(errMsg(e)));
  }, [wid]);
  const guest = me.role === 'guest';
  const newCanvas = () => api.createCanvas(wid, { title: 'Untitled canvas' }).then((r) => nav(collabPath(wid, 'canvas', r.canvas.id))).catch((e) => toast(errMsg(e), 'error'));
  const newList = () => api.createList(wid, { title: 'Untitled list' }).then((r) => nav(collabPath(wid, 'list', r.list.id))).catch((e) => toast(errMsg(e), 'error'));
  const chName = (id: string | null) => {
    const c = channels.find((x) => x.id === id);
    return c ? (c.kind === 'public' || c.kind === 'private' ? `#${c.name}` : 'Direct message') : null;
  };
  return (
    <div className="pane page">
      <PageHead title="Canvases & lists" icon="layers">
        {!guest && (
          <>
            <button type="button" className="btn sm" onClick={newList}>
              <Icon name="listUl" size={14} /> New list
            </button>
            <button type="button" className="btn primary sm" onClick={newCanvas}>
              <Icon name="plus" size={14} /> New canvas
            </button>
          </>
        )}
      </PageHead>
      <div className="page-sub">
        <Tabs<'canvases' | 'lists'>
          label="Kind"
          value={tab}
          onChange={setTab}
          items={[
            { id: 'canvases', label: 'Canvases', icon: 'file', count: lib?.canvases.length },
            { id: 'lists', label: 'Lists', icon: 'listUl', count: lib?.lists.length },
          ]}
        />
      </div>
      <div className="page-body">
        {err && <div className="error-box">{err}</div>}
        {!lib ? (
          <p className="muted">Loading…</p>
        ) : tab === 'canvases' ? (
          lib.canvases.length ? (
            <ul className="collab-grid">
              {lib.canvases.map((c) => (
                <li key={c.id}>
                  <button type="button" className="collab-tile" onClick={() => nav(collabPath(wid, 'canvas', c.id))}>
                    <span className="collab-card-icon canvas" aria-hidden>
                      <Icon name="file" size={18} />
                    </span>
                    <b>{c.title}</b>
                    <span className="muted small">
                      {chName(c.channelId) ?? (c.createdBy === me.userId ? 'Yours' : `From ${personName(c.createdBy, (x) => memberMap.get(x)?.displayName, 'someone')}`)} · {relLabel(c.updatedAt)}
                      {c.level === 'view' ? ' · View only' : ''}
                    </span>
                    {c.snippet && <span className="collab-card-snippet">{c.snippet}</span>}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <Empty icon="file" title="No canvases yet">Canvases are documents you write together — meeting notes, plans, specs. Start one, or open a channel’s Canvas tab.</Empty>
          )
        ) : lib.lists.length ? (
          <ul className="collab-grid">
            {lib.lists.map((l) => (
              <li key={l.id}>
                <button type="button" className="collab-tile" onClick={() => nav(collabPath(wid, 'list', l.id))}>
                  <span className="collab-card-icon list" aria-hidden>
                    <Icon name="listUl" size={18} />
                  </span>
                  <b>{l.title}</b>
                  <span className="muted small">
                    {l.itemCount} {l.itemCount === 1 ? 'item' : 'items'} · {relLabel(l.updatedAt)}
                    {l.level === 'view' ? ' · View only' : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <Empty icon="listUl" title="No lists yet">Lists track work: tasks, requests, launches — with people, dates, statuses and a board view.</Empty>
        )}
      </div>
    </div>
  );
}

/** Search → "Canvases & lists" tab (only things you can open). */
export function CollabSearchResults({ term }: { term: string }) {
  const { wid } = useWorkspace();
  const nav = useNavigate();
  const [hits, setHits] = useState<CollabSearchHit[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setHits(null);
    api
      .collabSearch(wid, term)
      .then((r) => live && setHits(r.hits))
      .catch((e) => live && setErr(errMsg(e)));
    return () => {
      live = false;
    };
  }, [wid, term]);
  if (err) return <div className="error-box">{err}</div>;
  if (!hits) return <p className="muted">Searching…</p>;
  if (!hits.length) return <Empty icon="layers" title="No canvases or lists found">Search matches canvas titles and text, list names and list items.</Empty>;
  const terms = term.split(/\s+/).filter(Boolean);
  return (
    <ul className="search-results">
      {hits.map((h) => (
        <li key={`${h.kind}:${h.id}`} className="search-hit">
          <div className="search-hit-ctx muted small">{h.kind === 'canvas' ? 'Canvas' : h.kind === 'list' ? 'List' : `Item in ${h.listTitle}`} · {relLabel(h.updatedAt)}</div>
          <button type="button" className="search-hit-body" onClick={() => nav(collabPath(wid, h.kind === 'canvas' ? 'canvas' : 'list', h.kind === 'list_item' ? h.listId! : h.id))}>
            <b>
              <Highlight text={h.title || 'Untitled'} terms={terms} />
            </b>
            {h.snippet && (
              <div className="muted">
                <Highlight text={h.snippet} terms={terms} />
              </div>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}
