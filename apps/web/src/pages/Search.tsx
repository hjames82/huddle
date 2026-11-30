import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  detectTimeZone,
  SEARCH_SORTS,
  type SearchSort,
  parseSearchQuery,
  removeSearchToken,
  tokenizeSearch,
  type Channel,
  type FileItem,
  type Member,
  type SearchResult,
  type SearchTab,
} from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { fullLabel, relLabel } from '../lib/time';
import { useWorkspace } from '../state/workspace';
import { usePeople } from '../state/people';
import { Avatar } from '../components/Avatar';
import { Empty } from '../components/Empty';
import { FileRow } from '../components/FileRow';
import { Highlight, HighlightBody } from '../components/Highlight';
import { PageHead } from './PageHead';
import { PersonTile } from './Directory';
import { loadRecent, pushRecent, saveRecent } from '../lib/recentSearches';
import { ChannelGlyph } from '../components/shell/ChannelGlyph';
import { Icon, type IconName } from '../components/ui/Icon';
import { Tabs } from '../components/ui/Tabs';
import { CollabSearchResults } from './Collab';
import { MessageRefs } from '../components/MessageRefs';
import { SplitView, useConversationPath } from '../components/shell/SplitView';

/** collab: an extra "Canvases & lists" tab next to the shared search tabs. */
type Tab = SearchTab | 'collab';

const TAB_ICONS: Record<Tab, IconName> = { messages: 'message', files: 'file', channels: 'hash', people: 'users', collab: 'layers' };

const TABS: [Tab, string][] = [
  ['messages', 'Messages'],
  ['files', 'Files'],
  ['collab', 'Canvases & lists'],
  ['channels', 'Channels'],
  ['people', 'People'],
];
const QUICK = ['has:link', 'has:file', 'has:image', 'has:reaction', 'is:thread', 'is:saved', 'to:me'];

/** A name usable in from:/in: modifiers ("from:@ada"). */
const handleOf = (m: Member) => (m.displayName.split(/\s+/)[0] || m.email.split('@')[0]).toLowerCase();

// scale: every tab pages with a cursor (nextCursor) and messages/files can sort by relevance or date.
type Results = (
  | { tab: 'messages'; results: SearchResult[]; terms: string[]; invalid: string[] }
  | { tab: 'files'; files: FileItem[]; terms: string[]; invalid: string[] }
  | { tab: 'channels'; channels: Channel[] }
  | { tab: 'people'; members: Member[] }
) & { nextCursor?: string | null };
const PAGE = 30;

/** Append the next page to what's on screen (same tab). */
function mergePage(a: Results, b: Results): Results {
  if (a.tab === 'messages' && b.tab === 'messages') return { ...a, results: [...a.results, ...b.results], nextCursor: b.nextCursor };
  if (a.tab === 'files' && b.tab === 'files') return { ...a, files: [...a.files, ...b.files], nextCursor: b.nextCursor };
  if (a.tab === 'channels' && b.tab === 'channels') return { ...a, channels: [...a.channels, ...b.channels], nextCursor: b.nextCursor };
  if (a.tab === 'people' && b.tab === 'people') return { ...a, members: [...a.members, ...b.members], nextCursor: b.nextCursor };
  return b;
}

export function SearchPage() {
  const { wid, channels, members, me } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const term = params.get('q') ?? '';
  const tab = (TABS.some(([k]) => k === params.get('tab')) ? params.get('tab') : 'messages') as Tab;
  const sort = (SEARCH_SORTS.some((x) => x.id === params.get('sort')) ? params.get('sort') : 'relevance') as SearchSort;
  const [more, setMore] = useState(false);
  const [q, setQ] = useState(term);
  const [data, setData] = useState<Results | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>(() => loadRecent(wid));

  useEffect(() => setQ(term), [term]);

  useEffect(() => {
    if (!term || tab === 'collab') {
      setData(null);
      return;
    }
    let live = true;
    setErr(null);
    setLoading(true);
    api
      .searchPage(wid, tab as SearchTab, term, { tz: detectTimeZone() ?? undefined, sort, limit: PAGE })
      .then((r) => live && setData({ tab, ...(r as any) }))
      .catch((e) => live && setErr(errMsg(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [wid, term, tab, sort]);

  async function loadMore() {
    if (!data?.nextCursor || more) return;
    setMore(true);
    try {
      const r = await api.searchPage(wid, tab as SearchTab, term, { tz: detectTimeZone() ?? undefined, sort, limit: PAGE, cursor: data.nextCursor });
      setData((d) => (d ? mergePage(d, { tab, ...(r as any) }) : d));
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setMore(false);
    }
  }

  function run(next: string, nextTab: Tab = tab) {
    const v = next.trim();
    if (!v) {
      setParams({});
      return;
    }
    setParams({ q: v, tab: nextTab, ...(sort !== 'relevance' ? { sort } : {}) });
    setRecent(pushRecent(wid, v));
  }
  const addModifier = (mod: string) => run(`${term || q} ${mod}`.trim());

  const chips = useMemo(() => tokenizeSearch(term).filter((t) => t.key), [term]);
  const parsed = useMemo(() => parseSearchQuery(term), [term]);
  const rooms = channels.filter((c) => c.kind === 'public' || c.kind === 'private').sort((a, b) => a.name.localeCompare(b.name));
  const people = members.filter((m) => !m.deactivated && m.userId !== me.userId);

  return (
    <SplitView page="search" label="Search" wide emptyIcon="search" emptyTitle={term ? 'Search results' : 'Search'} emptyText={term ? 'Pick a result to read it in its conversation.' : 'Type what you’re looking for. Results open here, in context.'}>
    <div className="pane page">
      <PageHead title={term ? `Results for “${term}”` : 'Search'} icon="search" />
      <form
        className="search-bar"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          run(q);
        }}
      >
        <label className="input-with-icon grow">
          <Icon name="search" size={16} />
          <input
            autoFocus={!term}
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search — try: launch from:@ada in:#design has:file after:2026-01-01"
            aria-label="Search"
          />
        </label>
        <button className="btn primary">Search</button>
      </form>

      <div className="search-filters" aria-label="Filters">
        {chips.map((c) => (
          <span key={c.raw} className="chip filter-chip on">
            {c.raw}
            <button type="button" className="icon-btn sm" aria-label={`Remove filter ${c.raw}`} onClick={() => run(removeSearchToken(term, c.raw))}>
              <Icon name="close" size={12} strokeWidth={2.6} />
            </button>
          </span>
        ))}
        <select aria-label="From a person" value="" onChange={(e) => e.target.value && addModifier(`from:@${e.target.value}`)}>
          <option value="">From…</option>
          <option value="me">Me</option>
          {people.map((m) => (
            <option key={m.userId} value={handleOf(m)}>
              {m.displayName}
            </option>
          ))}
        </select>
        <select aria-label="In a channel" value="" onChange={(e) => e.target.value && addModifier(`in:${e.target.value}`)}>
          <option value="">In…</option>
          {rooms.map((c) => (
            <option key={c.id} value={`#${c.name}`}>
              #{c.name}
            </option>
          ))}
          {people.map((m) => (
            <option key={m.userId} value={`@${handleOf(m)}`}>
              DM with {m.displayName}
            </option>
          ))}
        </select>
        <label className="date-filter">
          After <input type="date" onChange={(e) => e.target.value && addModifier(`after:${e.target.value}`)} />
        </label>
        <label className="date-filter">
          Before <input type="date" onChange={(e) => e.target.value && addModifier(`before:${e.target.value}`)} />
        </label>
        {QUICK.filter((m) => !chips.some((c) => c.raw === m)).map((m) => (
          <button key={m} type="button" className="chip filter-chip" onClick={() => addModifier(m)}>
            <Icon name="plus" size={12} strokeWidth={2.6} /> {m}
          </button>
        ))}
      </div>

      {term && (
        <div className="spread-row search-tabs-row">
          <Tabs<Tab> label="Result types" className="search-tabs" value={tab} onChange={(k) => setParams({ q: term, tab: k, ...(sort !== 'relevance' ? { sort } : {}) })} items={TABS.map(([id, label]) => ({ id, label, icon: TAB_ICONS[id] }))} />
          {(tab === 'messages' || tab === 'files') && (
            <label className="search-sort muted small">
              Sort
              <select aria-label="Sort results" value={sort} onChange={(e) => setParams({ q: term, tab, ...(e.target.value !== 'relevance' ? { sort: e.target.value } : {}) })}>
                {SEARCH_SORTS.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {err && <div className="error-box">{err}</div>}
      {parsed.invalid.length > 0 && (
        <div className="hint search-warn">
          Didn't understand {parsed.invalid.map((x) => `“${x}”`).join(', ')} — dates look like 2026-03-31, and has: takes link, file, image, reaction or pin.
        </div>
      )}

      <div className="page-body">
        {!term ? (
          <SearchHome recent={recent} onPick={(r) => run(r)} onClear={() => (setRecent([]), saveRecent(wid, []))} />
        ) : tab === 'collab' ? (
          <CollabSearchResults term={term} />
        ) : loading && !data ? (
          <p className="muted">Searching…</p>
        ) : data && data.tab === tab ? (
          <>
            <TabResults data={data} onChange={setData} />
            {data.nextCursor && (
              <div className="load-more">
                <button className="btn" onClick={loadMore} disabled={more}>
                  {more ? 'Loading…' : 'Show more results'}
                </button>
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
    </SplitView>
  );
}

function SearchHome({ recent, onPick, onClear }: { recent: string[]; onPick: (q: string) => void; onClear: () => void }) {
  return (
    <div className="search-home">
      {recent.length > 0 && (
        <section>
          <div className="spread-row">
            <h3>Recent searches</h3>
            <button className="btn ghost sm" onClick={onClear}>
              Clear
            </button>
          </div>
          <ul className="recent-list">
            {recent.map((r) => (
              <li key={r}>
                <button type="button" onClick={() => onPick(r)}>
                  <Icon name="clock" /> {r}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h3>Search tips</h3>
        <dl className="search-tips">
          <dt>from:@ada · from:me</dt>
          <dd>Messages sent by someone</dd>
          <dt>in:#design · in:@ada</dt>
          <dd>In a channel, or your DM with someone</dd>
          <dt>to:me · with:@ada</dt>
          <dd>Sent to you directly, or DMs with someone</dd>
          <dt>has:link · has:file · has:image · has:reaction</dt>
          <dd>Messages with links, files, images or reactions</dd>
          <dt>is:thread · is:saved</dt>
          <dd>Thread messages, or things you saved</dd>
          <dt>before: · after: · on:2026-03-31</dt>
          <dd>By date (also today and yesterday)</dd>
          <dt>during:2026-03 · during:march</dt>
          <dd>A whole month or year</dd>
          <dt>"exact phrase" · -word</dt>
          <dd>Match a phrase, or leave a word out</dd>
        </dl>
      </section>
    </div>
  );
}

function TabResults({ data, onChange }: { data: Results; onChange: (r: Results) => void }) {
  if (data.tab === 'messages') {
    if (!data.results.length) return <Empty icon="search" title="No messages found">Try fewer words, or remove a filter.</Empty>;
    return (
      <>
        <p className="muted small search-count">
          {data.results.length}
          {data.nextCursor ? '+' : ''} {data.results.length === 1 ? 'result' : 'results'}
        </p>
        <ul className="search-results">
          {data.results.map((r) => (
            <MessageHit key={r.message.id} r={r} terms={data.terms} />
          ))}
        </ul>
      </>
    );
  }
  if (data.tab === 'files') {
    if (!data.files.length) return <Empty icon="folder" title="No files found">Search matches file names, the message they were shared with, and the text inside PDF, Word, text and Markdown files.</Empty>;
    return (
      <ul className="file-list">
        {data.files.map((f) => (
          <FileRow key={f.attachment.id} file={f} terms={data.terms} onDeleted={(id) => onChange({ ...data, files: data.files.filter((x) => x.attachment.id !== id) })} />
        ))}
      </ul>
    );
  }
  if (data.tab === 'channels') return <ChannelHits channels={data.channels} />;
  return <PeopleHits members={data.members} />;
}

function MessageHit({ r, terms }: { r: SearchResult; terms: string[] }) {
  const { memberMap, channels, channelLabel } = useWorkspace();
  const { openProfile } = usePeople();
  const nav = useNavigate();
  const m = r.message;
  const author = memberMap.get(m.userId);
  const ch = channels.find((c) => c.id === m.channelId);
  const where = ch ? (ch.kind === 'public' || ch.kind === 'private' ? `#${ch.name}` : channelLabel(ch)) : /^[0-9a-f-]{36}/.test(r.channelName) ? 'Direct message' : `#${r.channelName}`;
  // Permalinks jump to the message (replies open their thread focused on it).
  const convoPath = useConversationPath();
  const loc = useLocation();
  const open = () => nav(convoPath(`c/${m.channelId}/m/${m.id}`));
  const isOpen = loc.pathname.endsWith(`/m/${m.id}`);
  return (
    <li className={`search-hit ${isOpen ? 'open' : ''}`} aria-current={isOpen ? 'true' : undefined}>
      <div className="search-hit-ctx muted small">
        {where}
        {m.parentId ? ' · in a thread' : m.replyCount ? ` · ${m.replyCount} ${m.replyCount === 1 ? 'reply' : 'replies'}` : ''}
      </div>
      <div className="search-hit-main">
        <button type="button" className="avatar-btn" onClick={() => openProfile(m.userId)} aria-label={`View ${author?.displayName ?? 'author'}'s profile`}>
          <Avatar name={author?.displayName ?? '?'} url={author?.avatarUrl} id={m.userId} size={32} />
        </button>
        <div className="grow">
          <div className="msg-head">
            <button type="button" className="msg-author" onClick={() => openProfile(m.userId)}>
              {author?.displayName ?? 'Former member'}
            </button>
            <span className="msg-time" title={fullLabel(m.createdAt)}>
              {relLabel(m.createdAt)}
            </span>
          </div>
          <button type="button" className="search-hit-body" onClick={open} aria-label={`Open message in ${where}`}>
            <HighlightBody body={m.body} terms={terms} />
            {m.attachments.length > 0 && (
              <span className="search-hit-files">
                {m.attachments.map((a) => (
                  <span key={a.id} className="chip">
                    <Icon name="paperclip" size={12} /> <Highlight text={a.filename} terms={terms} />
                  </span>
                ))}
              </span>
            )}
          </button>
          {m.sharedMessageId && <MessageRefs m={{ ...m, unfurls: [] }} />}
        </div>
      </div>
    </li>
  );
}

function ChannelHits({ channels }: { channels: Channel[] }) {
  const nav = useNavigate();
  const convoPath = useConversationPath();
  if (!channels.length) return <Empty icon="hash" title="No channels match" />;
  return (
    <ul className="browse-list">
      {channels.map((c) => (
        <li key={c.id} onClick={() => nav(convoPath(`c/${c.id}`))}>
          <ChannelGlyph channel={c} size={20} />
          <div className="grow">
            <b className="browse-name">{c.name}</b> {c.isArchived && <span className="tag">Archived</span>}
            <div className="muted small">
              {c.isMember && (
                <span className="joined">
                  <Icon name="check" size={12} strokeWidth={3} /> Joined ·{' '}
                </span>
              )}
              {c.memberCount} {c.memberCount === 1 ? 'member' : 'members'}
              {(c.topic || c.description) && ` · ${c.topic || c.description}`}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

function PeopleHits({ members }: { members: Member[] }) {
  if (!members.length) return <Empty icon="user" title="No one matches" />;
  return (
    <ul className="people-grid">
      {members.map((m) => (
        <PersonTile key={m.userId} m={m} online={m.online} />
      ))}
    </ul>
  );
}
