import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { FileItem, FileTypeFilter } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useSocketEvent } from '../state/socket';
import { Empty } from '../components/Empty';
import { FileRow } from '../components/FileRow';
import { PageHead } from './Discover';
import { Icon } from '../components/ui/Icon';
import { Tabs } from '../components/ui/Tabs';

const TYPES: [FileTypeFilter, string][] = [
  ['all', 'All types'],
  ['images', 'Images'],
  ['pdfs', 'PDFs'],
  ['docs', 'Documents'],
];

/** Every file shared in conversations you can see, newest first. */
export function FilesPage() {
  const { wid, channels, channelLabel } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const scope = params.get('scope') === 'mine' ? 'mine' : 'all';
  const type = (TYPES.some(([k]) => k === params.get('type')) ? params.get('type') : 'all') as FileTypeFilter;
  const channelId = params.get('channel') ?? '';
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [files, setFiles] = useState<FileItem[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v && v !== 'all') n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };

  // scale: keyset cursor (stable while files are shared meanwhile)
  const [cursor, setCursor] = useState<string | null>(null);
  const load = useCallback(
    async (after?: string | null) => {
      const r = await api.filesPage(wid, { scope, type, channelId: channelId || undefined, q: query || undefined, cursor: after ?? null, limit: 50 });
      setFiles((l) => (after && l ? [...l, ...r.files] : r.files));
      setHasMore(!!r.nextCursor);
      setCursor(r.nextCursor);
    },
    [wid, scope, type, channelId, query],
  );

  useEffect(() => {
    setFiles(null);
    setErr(null);
    load().catch((e) => setErr(errMsg(e)));
  }, [load]);

  // Debounce the name filter.
  useEffect(() => {
    const id = window.setTimeout(() => setQuery(q.trim()), 250);
    return () => window.clearTimeout(id);
  }, [q]);

  // Files removed elsewhere (their message deleted) drop out of the list.
  useSocketEvent('message.deleted', ({ messageId }) => setFiles((l) => l && l.filter((f) => f.messageId !== messageId)));

  const rooms = [...channels].sort((a, b) => channelLabel(a).localeCompare(channelLabel(b)));

  return (
    <div className="pane page">
      <PageHead title="Files" icon="file">
        {/* collab */}
        <Link className="btn sm" to={`/w/${wid}/canvases`}>
          <Icon name="layers" size={14} /> Canvases & lists
        </Link>
      </PageHead>
      <div className="page-sub">
        <Tabs<'all' | 'mine'>
          label="Whose files"
          value={scope}
          onChange={(v) => set('scope', v)}
          items={[
            { id: 'all', label: 'All files' },
            { id: 'mine', label: 'Shared by me' },
          ]}
        />
      </div>
      <div className="toolbar files-toolbar">
        <label className="input-with-icon grow">
          <Icon name="search" size={16} />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by file name" aria-label="Filter by file name" />
        </label>
        <select aria-label="File type" value={type} onChange={(e) => set('type', e.target.value)}>
          {TYPES.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <select aria-label="Conversation" value={channelId} onChange={(e) => set('channel', e.target.value)}>
          <option value="">All conversations</option>
          {rooms.map((c) => (
            <option key={c.id} value={c.id}>
              {c.kind === 'public' || c.kind === 'private' ? `#${c.name}` : channelLabel(c)}
            </option>
          ))}
        </select>
      </div>
      {err && <div className="error-box inset">{err}</div>}
      <div className="page-body">
        {!files ? (
          <p className="muted">Loading…</p>
        ) : files.length === 0 ? (
          <Empty icon="folder" title={scope === 'mine' ? "You haven't shared any files yet" : 'No files here yet'}>
            Files shared in conversations you can see show up here.
          </Empty>
        ) : (
          <>
            <ul className="file-list">
              {files.map((f) => (
                <FileRow key={f.attachment.id} file={f} terms={query ? [query] : []} onDeleted={(id) => setFiles((l) => l!.filter((x) => x.attachment.id !== id))} />
              ))}
            </ul>
            {hasMore && (
              <button
                className="btn sm load-more-btn"
                disabled={loadingMore}
                onClick={async () => {
                  setLoadingMore(true);
                  await load(cursor).catch((e) => setErr(errMsg(e)));
                  setLoadingMore(false);
                }}
              >
                {loadingMore ? 'Loading…' : 'Load more'}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
