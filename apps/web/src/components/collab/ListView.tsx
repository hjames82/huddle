import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  LIST_COLUMN_TYPES,
  SELECT_COLORS,
  accessLabel,
  compareListValues,
  itemMatches,
  listCellText,
  shortId,
  validateColumns,
  type List,
  type ListColumn,
  type ListComment,
  type ListFilter,
  type ListItem,
  type ListValue,
  personName,
} from '@huddle/shared';
import { api, errMsg, tokenStore } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { useSocket, useSocketEvent } from '../../state/socket';
import { relLabel } from '../../lib/time';
import { Avatar } from '../Avatar';
import { Empty } from '../Empty';
import { Modal } from '../Modal';
import { Icon } from '../ui/Icon';
import { Menu, type MenuEntry } from '../ui/Menu';
import { Segmented } from '../ui/Tabs';
import { useToast } from '../ui/Toast';
import { useConfirm } from '../ui/Confirm';
import { ShareDialog } from './ShareDialog';

type View = 'table' | 'board';
const VIEW_KEY = (id: string) => `huddle.list.${id}.view`;
function readView(id: string): { view: View; groupBy: string | null } {
  try {
    return { view: 'table', groupBy: null, ...JSON.parse(localStorage.getItem(VIEW_KEY(id)) ?? '{}') };
  } catch {
    return { view: 'table', groupBy: null };
  }
}

/** A list: table and board views, filters and sort, an item drawer with comments; live for everyone viewing it. */
export function ListById({ id }: { id: string }) {
  const { wid, memberMap, channels } = useWorkspace();
  const { socket, connected } = useSocket();
  const nav = useNavigate();
  const toast = useToast();
  const ask = useConfirm();
  const [list, setList] = useState<List | null>(null);
  const [items, setItems] = useState<ListItem[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [{ view, groupBy }, setViewState] = useState(() => readView(id));
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<ListFilter[]>([]);
  const [sort, setSort] = useState<{ col: string; dir: 1 | -1 } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [modal, setModal] = useState<'share' | 'columns' | null>(null);
  const [title, setTitle] = useState('');
  const [newItem, setNewItem] = useState('');
  const nameOf = (uid: string) => memberMap.get(uid)?.displayName;

  const load = () =>
    api
      .getList(wid, id)
      .then((r) => {
        setList(r.list);
        setTitle(r.list.title);
        setItems(r.items);
      })
      .catch((e) => setErr(errMsg(e)));
  useEffect(() => {
    setList(null);
    setErr(null);
    load();
  }, [wid, id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!socket || !connected) return;
    socket.emit('list.join', { workspaceId: wid, listId: id });
    return () => {
      socket.emit('list.leave', { listId: id });
    };
  }, [socket, connected, wid, id]);
  useSocketEvent('list.item', (p) => p.listId === id && setItems((l) => (l.some((x) => x.id === p.item.id) ? l.map((x) => (x.id === p.item.id ? p.item : x)) : [...l, p.item])));
  useSocketEvent('list.itemRemoved', (p) => p.listId === id && setItems((l) => l.filter((x) => x.id !== p.itemId)));
  useSocketEvent('list.comment', (p) => p.listId === id && setItems((l) => l.map((x) => (x.id === p.itemId ? { ...x, commentCount: x.commentCount + 1 } : x))));
  useSocketEvent('list.updated', (p) => {
    if (p.listId !== id) return;
    if (p.deleted) return setErr('This list was deleted');
    // Columns or sharing changed: reload (also re-checks our access and rejoins).
    load();
    socket?.emit('list.join', { workspaceId: wid, listId: id });
  });

  const setView = (v: { view: View; groupBy: string | null }) => {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY(id), JSON.stringify(v));
    } catch {
      /* ignore */
    }
  };

  const shown = useMemo(() => {
    if (!list) return [];
    const l = items.filter((it) => itemMatches(list.columns, it, filters, query, nameOf));
    const col = sort && list.columns.find((c) => c.id === sort.col);
    return col ? [...l].sort((a, b) => sort!.dir * compareListValues(col, a.values[col.id], b.values[col.id], nameOf)) : [...l].sort((a, b) => a.position - b.position);
  }, [list, items, filters, query, sort]); // eslint-disable-line react-hooks/exhaustive-deps

  if (err) return <Empty icon="lock" title="Can’t open this list">{err}</Empty>;
  if (!list) return <div className="pane-loading muted">Loading list…</div>;
  const canEdit = list.level === 'edit';
  const selectCols = list.columns.filter((c) => c.type === 'select');
  const group = selectCols.find((c) => c.id === groupBy) ?? selectCols[0];

  async function setCell(item: ListItem, colId: string, value: ListValue) {
    setItems((l) => l.map((x) => (x.id === item.id ? { ...x, values: { ...x.values, [colId]: value } } : x)));
    try {
      const r = await api.updateListItem(wid, id, item.id, { values: { [colId]: value } });
      setItems((l) => l.map((x) => (x.id === item.id ? r.item : x)));
    } catch (e) {
      toast(errMsg(e), 'error');
      load();
    }
  }
  async function addItem(values: Record<string, ListValue>) {
    try {
      const r = await api.addListItem(wid, id, values);
      setItems((l) => (l.some((x) => x.id === r.item.id) ? l : [...l, r.item]));
      return r.item;
    } catch (e) {
      toast(errMsg(e), 'error');
      return null;
    }
  }
  const saveTitle = () => {
    const v = title.trim();
    if (!v || v === list.title) return setTitle(list.title);
    api.updateList(wid, id, { title: v }).then((r) => setList(r.list)).catch((e) => toast(errMsg(e), 'error'));
  };
  const menu: MenuEntry[] = [
    ...(canEdit ? [{ label: 'Edit columns…', icon: 'sliders' as const, onSelect: () => setModal('columns') }] : []),
    { label: 'Export CSV', icon: 'download', onSelect: () => window.open(api.listCsvUrl(wid, id, tokenStore.get()), '_blank') },
    ...(list.canManage
      ? [
          'sep' as const,
          {
            label: 'Delete list',
            icon: 'trash' as const,
            danger: true,
            onSelect: async () => {
              if (!(await ask({ title: 'Delete this list?', body: 'All items and comments are deleted for everyone.', confirmLabel: 'Delete', danger: true }))) return;
              api.deleteList(wid, id).then(() => nav(`/w/${wid}/canvases`)).catch((e) => toast(errMsg(e), 'error'));
            },
          },
        ]
      : []),
  ];
  const opened = items.find((x) => x.id === open) ?? null;
  const title0 = list.columns[0];

  return (
    <div className="list-pane">
      <div className="list-head">
        <span className="page-head-icon" aria-hidden>
          <Icon name="listUl" size={18} />
        </span>
        <input className="canvas-title list-title" aria-label="List name" value={title} readOnly={!canEdit} onChange={(e) => setTitle(e.target.value)} onBlur={saveTitle} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
        <div className="grow" />
        {list.canManage && (
          <button type="button" className="btn sm" onClick={() => setModal('share')}>
            <Icon name="userPlus" size={14} /> {accessLabel(list.shares, (cid) => channels.find((c) => c.id === cid)?.name)}
          </button>
        )}
        <Menu label="List actions" items={menu} align="end" width={220}>
          <Icon name="moreH" size={16} />
        </Menu>
      </div>
      <div className="list-toolbar">
        <Segmented<View>
          label="View"
          value={view}
          onChange={(v) => setView({ view: v, groupBy: group?.id ?? null })}
          items={[
            { id: 'table', label: 'Table', icon: 'menu' },
            { id: 'board', label: 'Board', icon: 'layers' },
          ]}
        />
        {view === 'board' && selectCols.length > 0 && (
          <label className="list-ctl">
            Group by
            <span className="select sm">
              <select value={group?.id} onChange={(e) => setView({ view, groupBy: e.target.value })}>
                {selectCols.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </span>
          </label>
        )}
        <label className="input-with-icon list-search">
          <Icon name="search" size={14} />
          <input type="search" placeholder="Filter items" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Filter items" />
        </label>
        <FilterMenu columns={list.columns} filters={filters} setFilters={setFilters} nameOf={nameOf} />
        <label className="list-ctl">
          Sort
          <span className="select sm">
            <select value={sort ? `${sort.col}:${sort.dir}` : ''} onChange={(e) => setSort(e.target.value ? { col: e.target.value.split(':')[0], dir: Number(e.target.value.split(':')[1]) as 1 | -1 } : null)}>
              <option value="">Manual</option>
              {list.columns.map((c) => [
                <option key={`${c.id}:1`} value={`${c.id}:1`}>
                  {c.name} ↑
                </option>,
                <option key={`${c.id}:-1`} value={`${c.id}:-1`}>
                  {c.name} ↓
                </option>,
              ])}
            </select>
          </span>
        </label>
        <span className="muted small">
          {shown.length} of {items.length} {items.length === 1 ? 'item' : 'items'}
        </span>
      </div>

      {view === 'table' || !group ? (
        <div className="list-table-wrap">
          {view === 'board' && !group && <div className="inline-notice inset">Add a Select column to use the board view.</div>}
          <table className="list-table">
            <thead>
              <tr>
                {list.columns.map((c) => (
                  <th key={c.id} scope="col">
                    <Icon name={COL_ICON[c.type]} size={12} /> {c.name}
                  </th>
                ))}
                <th aria-label="Comments" />
              </tr>
            </thead>
            <tbody>
              {shown.map((it) => (
                <tr key={it.id}>
                  {list.columns.map((c, i) => (
                    <td key={c.id} className={i === 0 ? 'primary' : ''}>
                      <Cell col={c} value={it.values[c.id] ?? null} editable={canEdit} onChange={(v) => setCell(it, c.id, v)} />
                    </td>
                  ))}
                  <td className="list-open">
                    <button type="button" className="btn ghost sm" onClick={() => setOpen(it.id)} aria-label={`Open ${listCellText(title0, it.values[title0.id] ?? null) || 'item'}`}>
                      {it.commentCount > 0 ? (
                        <>
                          <Icon name="message" size={14} /> {it.commentCount}
                        </>
                      ) : (
                        <Icon name="arrowRight" size={14} />
                      )}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {canEdit && (
            <form
              className="list-add"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newItem.trim()) return;
                if (await addItem({ [title0.id]: newItem.trim() })) setNewItem('');
              }}
            >
              <Icon name="plus" size={14} />
              <input className="input" placeholder="Add an item" value={newItem} onChange={(e) => setNewItem(e.target.value)} aria-label="New item name" />
            </form>
          )}
          {!items.length && !canEdit && <div className="empty-inline">No items yet.</div>}
        </div>
      ) : (
        <Board list={list} group={group} items={shown} canEdit={canEdit} onOpen={setOpen} onMove={(it, v) => setCell(it, group.id, v)} onAdd={(v) => addItem({ [group.id]: v, [title0.id]: 'New item' }).then((it) => it && setOpen(it.id))} />
      )}

      {opened && <ItemDrawer list={list} item={opened} canEdit={canEdit} onClose={() => setOpen(null)} onChange={(c, v) => setCell(opened, c, v)} onDelete={() => api.deleteListItem(wid, id, opened.id).then(() => (setItems((l) => l.filter((x) => x.id !== opened.id)), setOpen(null))).catch((e) => toast(errMsg(e), 'error'))} />}
      {modal === 'share' && <ShareDialog kind="list" id={list.id} title={list.title} shares={list.shares} onClose={() => setModal(null)} onSaved={(shares) => setList({ ...list, shares })} />}
      {modal === 'columns' && (
        <ColumnsDialog
          columns={list.columns}
          onClose={() => setModal(null)}
          onSave={async (columns) => {
            const r = await api.updateList(wid, id, { columns });
            setList(r.list);
            if (r.items) setItems(r.items);
          }}
        />
      )}
    </div>
  );
}

const COL_ICON: Record<ListColumn['type'], 'edit' | 'user' | 'calendar' | 'chevronDown' | 'checkCircle' | 'hash'> = {
  text: 'edit',
  person: 'user',
  date: 'calendar',
  select: 'chevronDown',
  checkbox: 'checkCircle',
  number: 'hash',
};

export function OptionChip({ col, value }: { col: ListColumn; value: ListValue }) {
  const o = col.options?.find((x) => x.id === value);
  if (!o) return null;
  return <span className={`opt-chip c-${o.color}`}>{o.label}</span>;
}

/** One editable cell (inline in the table, and in the drawer). */
function Cell({ col, value, editable, onChange }: { col: ListColumn; value: ListValue; editable: boolean; onChange: (v: ListValue) => void }) {
  const { members, memberMap } = useWorkspace();
  const [draft, setDraft] = useState<string>(value === null ? '' : String(value));
  useEffect(() => setDraft(value === null ? '' : String(value)), [value]);
  if (!editable) {
    if (col.type === 'select') return <OptionChip col={col} value={value} />;
    if (col.type === 'checkbox') return <input type="checkbox" checked={!!value} disabled aria-label={col.name} />;
    if (col.type === 'person' && value) {
      const m = memberMap.get(String(value));
      return (
        <span className="person-cell">
          <Avatar id={String(value)} name={m?.displayName ?? '?'} url={m?.avatarUrl} size={18} /> {personName(String(value), () => m?.displayName)}
        </span>
      );
    }
    return <span>{value === null ? '' : String(value)}</span>;
  }
  const commit = () => {
    const v = draft.trim();
    const next = v === '' ? null : col.type === 'number' ? Number(v) : v;
    if (next !== value && !(col.type === 'number' && Number.isNaN(next))) onChange(next);
  };
  switch (col.type) {
    case 'checkbox':
      return <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} aria-label={col.name} />;
    case 'select':
      return (
        <span className="select sm cell-select">
          <select value={value === null ? '' : String(value)} onChange={(e) => onChange(e.target.value || null)} aria-label={col.name}>
            <option value="">—</option>
            {col.options?.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </span>
      );
    case 'person':
      return (
        <span className="select sm cell-select">
          <select value={value === null ? '' : String(value)} onChange={(e) => onChange(e.target.value || null)} aria-label={col.name}>
            <option value="">—</option>
            {members
              .filter((m) => !m.deactivated && !m.isBot)
              .map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.displayName}
                </option>
              ))}
          </select>
        </span>
      );
    case 'date':
      return <input className="cell-input" type="date" value={draft} onChange={(e) => (setDraft(e.target.value), onChange(e.target.value || null))} aria-label={col.name} />;
    default:
      return (
        <input
          className="cell-input"
          type={col.type === 'number' ? 'number' : 'text'}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          aria-label={col.name}
          placeholder={col.type === 'text' ? '' : '—'}
        />
      );
  }
}

function Board({ list, group, items, canEdit, onOpen, onMove, onAdd }: { list: List; group: ListColumn; items: ListItem[]; canEdit: boolean; onOpen: (id: string) => void; onMove: (it: ListItem, v: ListValue) => void; onAdd: (v: ListValue) => void }) {
  const { memberMap } = useWorkspace();
  const [over, setOver] = useState<string | null>(null);
  const lanes = [...(group.options ?? []).map((o) => ({ id: o.id, label: o.label, color: o.color })), { id: '', label: `No ${group.name.toLowerCase()}`, color: 'gray' }];
  const t0 = list.columns[0];
  const extra = list.columns.filter((c) => c.id !== t0.id && c.id !== group.id).slice(0, 3);
  return (
    <div className="list-board" role="list" aria-label={`Board grouped by ${group.name}`}>
      {lanes.map((lane) => {
        const cards = items.filter((it) => (it.values[group.id] ?? '') === lane.id);
        return (
          <section
            key={lane.id || 'none'}
            className={`board-lane ${over === lane.id ? 'over' : ''}`}
            aria-label={lane.label}
            onDragOver={(e) => canEdit && (e.preventDefault(), setOver(lane.id))}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              setOver(null);
              const it = items.find((x) => x.id === e.dataTransfer.getData('text/plain'));
              if (it && (it.values[group.id] ?? '') !== lane.id) onMove(it, lane.id || null);
            }}
          >
            <header>
              <span className={`opt-chip c-${lane.color}`}>{lane.label}</span>
              <span className="muted small">{cards.length}</span>
            </header>
            {cards.map((it) => (
              <button key={it.id} type="button" className="board-card" draggable={canEdit} onDragStart={(e) => e.dataTransfer.setData('text/plain', it.id)} onClick={() => onOpen(it.id)}>
                <b>{listCellText(t0, it.values[t0.id] ?? null) || 'Untitled'}</b>
                {extra.map((c) => {
                  const v = it.values[c.id];
                  if (v === undefined || v === null) return null;
                  return (
                    <span key={c.id} className="board-field muted small">
                      {c.type === 'select' ? <OptionChip col={c} value={v} /> : `${c.name}: ${listCellText(c, v, (id) => memberMap.get(id)?.displayName)}`}
                    </span>
                  );
                })}
                {it.commentCount > 0 && (
                  <span className="board-field muted small">
                    <Icon name="message" size={12} /> {it.commentCount}
                  </span>
                )}
              </button>
            ))}
            {canEdit && (
              <button type="button" className="btn ghost sm board-add" onClick={() => onAdd(lane.id || null)}>
                <Icon name="plus" size={14} /> Add item
              </button>
            )}
          </section>
        );
      })}
    </div>
  );
}

function FilterMenu({ columns, filters, setFilters, nameOf }: { columns: ListColumn[]; filters: ListFilter[]; setFilters: (f: ListFilter[]) => void; nameOf: (id: string) => string | undefined }) {
  const { members } = useWorkspace();
  const items: MenuEntry[] = [
    ...(filters.length ? [{ label: 'Clear filters', icon: 'close' as const, onSelect: () => setFilters([]) }, 'sep' as const] : []),
    ...columns
      .filter((c) => c.type === 'select' || c.type === 'person' || c.type === 'checkbox')
      .map((c) => ({
        label: c.name,
        icon: COL_ICON[c.type],
        submenu: [
          ...(c.type === 'select' ? (c.options ?? []).map((o) => ({ id: o.id, label: o.label })) : c.type === 'person' ? members.filter((m) => !m.deactivated).map((m) => ({ id: m.userId, label: m.displayName })) : [{ id: 'true', label: 'Checked' }, { id: 'false', label: 'Not checked' }]).map((o) => {
            const value: ListValue = c.type === 'checkbox' ? o.id === 'true' : o.id;
            const on = filters.some((f) => f.columnId === c.id && f.value === value);
            return {
              label: o.label,
              checked: on,
              onSelect: () => setFilters(on ? filters.filter((f) => !(f.columnId === c.id && f.value === value)) : [...filters.filter((f) => f.columnId !== c.id), { columnId: c.id, op: 'is' as const, value }]),
            };
          }),
          { label: 'Is empty', checked: filters.some((f) => f.columnId === c.id && f.op === 'empty'), onSelect: () => setFilters([...filters.filter((f) => f.columnId !== c.id), { columnId: c.id, op: 'empty' }]) },
        ],
      })),
  ];
  const label = filters.length
    ? filters
        .map((f) => {
          const c = columns.find((x) => x.id === f.columnId);
          return c ? `${c.name}: ${f.op === 'empty' ? 'empty' : listCellText(c, f.value ?? null, nameOf)}` : '';
        })
        .join(', ')
    : 'Filter';
  return (
    <Menu label="Filter by column" className={`btn sm ${filters.length ? 'on' : ''}`} items={items} width={240} tooltip={false}>
      <Icon name="filter" size={14} /> {label}
    </Menu>
  );
}

function ItemDrawer({ list, item, canEdit, onClose, onChange, onDelete }: { list: List; item: ListItem; canEdit: boolean; onClose: () => void; onChange: (col: string, v: ListValue) => void; onDelete: () => void }) {
  const { wid, memberMap } = useWorkspace();
  const toast = useToast();
  const [comments, setComments] = useState<ListComment[] | null>(null);
  const [body, setBody] = useState('');
  useEffect(() => {
    setComments(null);
    api.listItemComments(wid, list.id, item.id).then((r) => setComments(r.comments)).catch(() => setComments([]));
  }, [wid, list.id, item.id]);
  useSocketEvent('list.comment', (p) => p.itemId === item.id && setComments((l) => (l && !l.some((c) => c.id === p.comment.id) ? [...l, p.comment] : l)));
  const t0 = list.columns[0];
  return (
    <aside className="list-drawer" aria-label="Item details">
      <header className="panel-head">
        <div className="panel-title">
          <h2>{listCellText(t0, item.values[t0.id] ?? null) || 'Untitled'}</h2>
        </div>
        <div className="panel-actions">
          {canEdit && (
            <button type="button" className="icon-btn" aria-label="Delete item" data-tooltip="Delete item" onClick={onDelete}>
              <Icon name="trash" size={16} />
            </button>
          )}
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </div>
      </header>
      <div className="list-drawer-body">
        <dl className="item-fields">
          {list.columns.map((c) => (
            <div key={c.id} className="item-field">
              <dt>
                <Icon name={COL_ICON[c.type]} size={12} /> {c.name}
              </dt>
              <dd>
                <Cell col={c} value={item.values[c.id] ?? null} editable={canEdit} onChange={(v) => onChange(c.id, v)} />
              </dd>
            </div>
          ))}
        </dl>
        <h3 className="item-comments-title">Comments</h3>
        <ul className="item-comments">
          {comments === null && <li className="muted small">Loading…</li>}
          {comments?.length === 0 && <li className="muted small">No comments yet.</li>}
          {comments?.map((c) => (
            <li key={c.id}>
              <Avatar id={c.userId} name={memberMap.get(c.userId)?.displayName ?? '?'} url={memberMap.get(c.userId)?.avatarUrl} size={24} />
              <div>
                <div>
                  <b>{personName(c.userId, (x) => memberMap.get(x)?.displayName)}</b> <span className="muted small">{relLabel(c.createdAt)}</span>
                </div>
                <div className="item-comment-body">{c.body}</div>
              </div>
            </li>
          ))}
        </ul>
        <form
          className="item-comment-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!body.trim()) return;
            api
              .addListItemComment(wid, list.id, item.id, body.trim())
              .then((r) => {
                setComments((l) => (l && !l.some((x) => x.id === r.comment.id) ? [...l, r.comment] : l));
                setBody('');
              })
              .catch((er) => toast(errMsg(er), 'error'));
          }}
        >
          <textarea className="input" rows={2} placeholder="Add a comment…" value={body} onChange={(e) => setBody(e.target.value)} aria-label="Comment" />
          <button type="submit" className="btn primary sm" disabled={!body.trim()}>
            Comment
          </button>
        </form>
      </div>
    </aside>
  );
}

function ColumnsDialog({ columns: initial, onClose, onSave }: { columns: ListColumn[]; onClose: () => void; onSave: (c: ListColumn[]) => Promise<void> }) {
  const toast = useToast();
  const [cols, setCols] = useState<ListColumn[]>(initial.map((c) => ({ ...c, options: c.options ? [...c.options] : undefined })));
  const problem = validateColumns(cols);
  const upd = (i: number, patch: Partial<ListColumn>) => setCols((l) => l.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  return (
    <Modal
      title="Edit columns"
      subtitle="Removing a column or option clears its values."
      onClose={onClose}
      size="lg"
      footer={
        <>
          {problem && <span className="error-text small">{problem}</span>}
          <div className="grow" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={!!problem} onClick={() => onSave(cols).then(onClose).catch((e) => toast(errMsg(e), 'error'))}>
            Save columns
          </button>
        </>
      }
    >
      <ul className="columns-edit">
        {cols.map((c, i) => (
          <li key={c.id}>
            <div className="columns-row">
              <input className="input" value={c.name} aria-label="Column name" maxLength={80} onChange={(e) => upd(i, { name: e.target.value })} />
              <span className="select">
                <select
                  value={c.type}
                  aria-label="Column type"
                  disabled={i === 0}
                  onChange={(e) => {
                    const type = e.target.value as ListColumn['type'];
                    upd(i, { type, options: type === 'select' ? (c.options ?? [{ id: shortId(), label: 'Option 1', color: 'blue' }]) : undefined });
                  }}
                >
                  {LIST_COLUMN_TYPES.map((t) => (
                    <option key={t.type} value={t.type}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </span>
              {i > 0 && (
                <button type="button" className="icon-btn sm" aria-label={`Remove ${c.name}`} onClick={() => setCols((l) => l.filter((_, j) => j !== i))}>
                  <Icon name="trash" size={14} />
                </button>
              )}
            </div>
            {c.type === 'select' && (
              <div className="columns-options">
                {(c.options ?? []).map((o, k) => (
                  <span key={o.id} className="columns-option">
                    <span className="select sm">
                      <select aria-label="Colour" value={o.color} onChange={(e) => upd(i, { options: c.options!.map((x, j) => (j === k ? { ...x, color: e.target.value } : x)) })}>
                        {SELECT_COLORS.map((col) => (
                          <option key={col} value={col}>
                            {col}
                          </option>
                        ))}
                      </select>
                    </span>
                    <input className="input sm" value={o.label} aria-label="Option name" onChange={(e) => upd(i, { options: c.options!.map((x, j) => (j === k ? { ...x, label: e.target.value } : x)) })} />
                    <button type="button" className="icon-btn sm" aria-label={`Remove ${o.label}`} onClick={() => upd(i, { options: c.options!.filter((_, j) => j !== k) })}>
                      <Icon name="close" size={12} />
                    </button>
                  </span>
                ))}
                <button type="button" className="btn ghost sm" onClick={() => upd(i, { options: [...(c.options ?? []), { id: shortId(), label: `Option ${(c.options?.length ?? 0) + 1}`, color: 'gray' }] })}>
                  <Icon name="plus" size={12} /> Option
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <button type="button" className="btn sm" onClick={() => setCols((l) => [...l, { id: shortId(), name: `Column ${l.length + 1}`, type: 'text' }])}>
        <Icon name="plus" size={14} /> Add column
      </button>
    </Modal>
  );
}
