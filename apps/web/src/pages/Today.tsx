import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { formatWhen, INBOX_FILTERS, INBOX_SNOOZE_PRESETS, inboxFilterOf, matchesInboxFilter, type InboxFilter, type InboxItem, type InboxTarget } from '@huddle/shared';
import { useWorkspace } from '../state/workspace';
import { useInbox } from '../state/inbox';
import { useCommands } from '../state/commands';
import { Avatar } from '../components/Avatar';
import { Body } from '../components/Body';
import { Empty } from '../components/Empty';
import { SummaryView } from '../components/AiSummary';
import { TimePickerModal } from '../components/TimePicker';
import { Button, IconButton } from '../components/ui/Button';
import { Icon, type IconName } from '../components/ui/Icon';
import { MenuPopup, type MenuEntry } from '../components/ui/Menu';
import { Tabs } from '../components/ui/Tabs';
import { listTime } from '../lib/time';
import { ChannelGlyph } from '../components/shell/ChannelGlyph';
import { SplitView, useConversationPath } from '../components/shell/SplitView';
import { PhoneNavButton } from './PageHead';
import { OnboardingChecklist } from '../components/polish/OnboardingChecklist';

const KIND_ICON: Record<string, IconName> = { dm: 'message', mention: 'at', thread: 'threads', reminder: 'alarm' };
const FILTER_KEY = 'huddle.todayFilter';

export function targetPath(wid: string, t: InboxTarget): string {
  const rel = conversationRel(t);
  if (rel) return `/w/${wid}/${rel}`;
  return t.type === 'path' ? `/w/${wid}${t.path.startsWith('/') ? t.path : `/${t.path}`}` : `/w/${wid}/reminders`;
}

/** v2: a conversation target relative to the workspace (opens beside the list), or null. */
function conversationRel(t: InboxTarget): string | null {
  if (t.type === 'channel') return `c/${t.channelId}${t.messageId ? `/m/${t.messageId}` : ''}`;
  if (t.type === 'thread') return `c/${t.channelId}?thread=${t.threadId}${t.messageId ? `&focus=${t.messageId}` : ''}`;
  return null;
}

/** "Action · due Fri" / "Needs reply" / "Overdue" for action items. */
function actionChip(i: InboxItem): string {
  if (/^overdue/i.test(i.title)) return 'Overdue';
  const due = /due (\d{4}-\d{2}-\d{2})/.exec(i.subtitle)?.[1];
  const label = i.reason === 'action' ? 'Action' : 'Needs reply';
  return due ? `${label} · due ${new Date(`${due}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short' })}` : label;
}

const dayLabel = () => new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

function greeting(now = new Date()) {
  const h = now.getHours();
  return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

const isTyping = (el: EventTarget | null) => {
  const e = el as HTMLElement | null;
  return !!e && (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT' || e.isContentEditable);
};

/** Today: everything waiting for you, in one prioritised list. j/k, e, s, Enter. */
export function TodayPage() {
  const { wid, me, memberMap, workspace, channels } = useWorkspace();
  const convoPath = useConversationPath();
  const loc = useLocation();
  const { items, snoozed, loaded, ai, done, snooze, restore } = useInbox();
  const { tz } = useCommands();
  const nav = useNavigate();
  const [filter, setFilterState] = useState<InboxFilter>(() => {
    try {
      return (localStorage.getItem(FILTER_KEY) as InboxFilter) || 'all';
    } catch {
      return 'all';
    }
  });
  const setFilter = (f: InboxFilter) => {
    setFilterState(f);
    try {
      localStorage.setItem(FILTER_KEY, f);
    } catch {
      /* private mode */
    }
  };
  const [selected, setSelected] = useState<string | null>(null);
  const [snoozeFor, setSnoozeFor] = useState<string[] | null>(null);
  const [custom, setCustom] = useState<string[] | null>(null);
  const [catchUp, setCatchUp] = useState(0);
  const channelOf = (id: string) => channels.find((c) => c.id === id);
  /** v2 rows lead with where it happened: the space's name, or the person for DMs. */
  const titleOf = (i: InboxItem, actorName?: string) => {
    const c = i.channelId ? channelOf(i.channelId) : undefined;
    if (c && (c.kind === 'public' || c.kind === 'private')) return c.name;
    if (c && c.kind === 'dm' && actorName) return actorName;
    return i.kind === 'dm' && actorName ? actorName : i.title;
  };
  const anchor = useRef<HTMLElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLLIElement>());

  const showSnoozed = filter === 'snoozed';
  const filtered = useMemo(() => (showSnoozed ? snoozed : items.filter((i) => matchesInboxFilter(i, filter))), [items, snoozed, filter, showSnoozed]);
  /** The item whose conversation is open on the right. */
  const openId = /\/today\/c\/([^/?]+)/.exec(loc.pathname)?.[1] ?? null;
  // Reading an item clears it (its conversation gets marked read); keep it in place while it's open.
  const kept = useRef<{ item: InboxItem; index: number } | null>(null);
  const list = useMemo(() => {
    const at = filtered.findIndex((i) => i.channelId === openId);
    if (at >= 0) kept.current = { item: filtered[at], index: at };
    else if (kept.current && kept.current.item.channelId === openId && openId) {
      const { item, index } = kept.current;
      return [...filtered.slice(0, index), item, ...filtered.slice(index)];
    } else kept.current = null;
    return filtered;
  }, [filtered, openId]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: items.length, snoozed: snoozed.length };
    for (const i of items) c[inboxFilterOf(i)] = (c[inboxFilterOf(i)] ?? 0) + 1;
    return c;
  }, [items, snoozed]);

  // Keep a valid selection: when the selected item goes away, select the one that took its place.
  const lastIndex = useRef(0);
  useEffect(() => {
    if (!list.length) return setSelected(null);
    const i = selected ? list.findIndex((x) => x.key === selected) : -1;
    if (i >= 0) lastIndex.current = i;
    else setSelected(list[Math.min(lastIndex.current, list.length - 1)].key);
  }, [list, selected]);
  const current = list.find((i) => i.key === selected) ?? null;

  /** The row you opened (several items can share a conversation). */
  const [openedKey, setOpenedKey] = useState<string | null>(null);
  const isOpen = (i: InboxItem) => !!openId && i.channelId === openId && (openedKey ? openedKey === i.key : list.find((x) => x.channelId === openId)?.key === i.key);
  const open = (i: InboxItem) => {
    setOpenedKey(i.key);
    const rel = conversationRel(i.target);
    nav(rel ? convoPath(rel) : targetPath(wid, i.target));
  };
  const openSnooze = (i: InboxItem, el: HTMLElement | null) => {
    anchor.current = el ?? rowRefs.current.get(i.key) ?? null;
    setSnoozeFor([i.key]);
  };

  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (document.querySelector('.modal, [role=menu], .switcher, .modal-backdrop')) return;
      const i = list.findIndex((x) => x.key === selected);
      const move = (d: number) => {
        if (!list.length) return;
        const n = Math.max(0, Math.min(list.length - 1, (i < 0 ? 0 : i) + d));
        setSelected(list[n].key);
        lastIndex.current = n;
        rowRefs.current.get(list[n].key)?.scrollIntoView({ block: 'nearest' });
      };
      if (e.key === 'j' || e.key === 'ArrowDown') move(1);
      else if (e.key === 'k' || e.key === 'ArrowUp') move(-1);
      else if (e.key === 'e' && current && !showSnoozed) done([current.key]);
      else if (e.key === 's' && current && !showSnoozed) openSnooze(current, null);
      else if ((e.key === 'Enter' || e.key === 'o') && current && !(e.target as HTMLElement)?.closest?.('button, a')) open(current);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  });

  const snoozeMenu: MenuEntry[] = snoozeFor
    ? [
        { heading: 'Snooze until…' },
        ...INBOX_SNOOZE_PRESETS.map((p) => ({
          label: p.label,
          icon: 'clock' as const,
          hint: p.value === '1h' || p.value === '3h' ? formatWhen(p.at(new Date(), tz), new Date(), tz).replace(/^today at /i, '') : undefined,
          onSelect: () => void snooze(snoozeFor, { preset: p.value }),
        })),
        'sep',
        { label: 'Custom…', icon: 'calendar', onSelect: () => setCustom(snoozeFor) },
      ]
    : [];

  const filters = INBOX_FILTERS.filter((f) => f.value === 'all' || f.value === 'snoozed' || (counts[f.value] ?? 0) > 0 || f.value === filter).map((f) => ({
    id: f.value,
    label: f.label,
    count: f.value === 'all' ? null : counts[f.value] ?? 0,
  }));

  const first = me.displayName.split(/\s+/)[0];
  const actionCount = counts.actions ?? 0;
  return (
    <SplitView
      page="today"
      label="Today"
      emptyIcon="sun"
      emptyTitle={items.length ? `${greeting()}, ${first}` : 'All caught up'}
      emptyText={items.length ? 'Pick an item to read it in context. Clear it with E, snooze it with S.' : 'New mentions, DMs and actions will show up on the left as they come in.'}
      emptyExtra={<OnboardingChecklist onTryToday={() => document.querySelector<HTMLElement>('.today-filters [role="tab"]')?.focus()} />}
    >
    <div className="pane page today">
      <header className="lp-head">
        <div className="lp-head-row">
          <PhoneNavButton />
          <h1>Today</h1>
          <span className="grow" />
          <span className="lp-head-date">{dayLabel()}</span>
          {ai.enabled && (
            <Button size="sm" icon="bulb" className="pill" onClick={() => setCatchUp((n) => n + 1)} data-tooltip="Summarize everything unread with Claude">
              Catch me up
            </Button>
          )}
        </div>
        <p className="lp-head-sub">
          {!loaded
            ? 'Loading…'
            : items.length === 0
              ? `Nothing needs you in ${workspace.name} right now.`
              : `${items.length} ${items.length === 1 ? 'thing needs' : 'things need'} you${actionCount ? ` · ${actionCount} ${actionCount === 1 ? 'action' : 'actions'}` : ''}`}
        </p>
        <Tabs label="Filter Today" size="sm" className="pills today-filters" value={filter} onChange={setFilter} items={filters} />
      </header>
      <div className="page-body flush today-body">

        {catchUp > 0 && (
          <section className="today-catchup card" aria-label="Catch-up summary">
            <div className="today-catchup-head">
              <b>
                <Icon name="bulb" size={15} /> Your catch-up
              </b>
              <IconButton size="sm" icon="close" label="Close summary" onClick={() => setCatchUp(0)} />
            </div>
            <SummaryView key={catchUp} scope={{ scope: 'today' }} />
          </section>
        )}

        {!loaded ? (
          <p className="muted inset">Loading…</p>
        ) : list.length === 0 ? (
          showSnoozed ? (
            <Empty icon="clock" title="Nothing snoozed">
              Snooze an item (press <kbd>s</kbd>) to have it come back later.
            </Empty>
          ) : filter !== 'all' ? (
            <Empty icon="checkCircle" title="Nothing here">
              No {INBOX_FILTERS.find((f) => f.value === filter)?.label.toLowerCase()} waiting for you.
            </Empty>
          ) : (
            <div className="caught-up" role="status">
              <div className="caught-up-mark" aria-hidden>
                <Icon name="check" size={26} strokeWidth={2.6} />
              </div>
              <h3>All caught up</h3>
              <p>You've read your DMs and mentions, and dealt with your reminders. Enjoy the quiet — new things will appear here as they come in.</p>
              {snoozed.length > 0 && (
                <button type="button" className="btn sm ghost" onClick={() => setFilter('snoozed')}>
                  <Icon name="clock" size={14} /> {snoozed.length} snoozed
                </button>
              )}
            </div>
          )
        ) : (
          <ul className="today-list" role="listbox" aria-label="Waiting for you" aria-activedescendant={selected ? `today-${selected}` : undefined}>
            {list.map((i) => {
              const actor = i.actorId ? memberMap.get(i.actorId) : undefined;
              const on = i.key === selected;
              return (
                <li
                  key={i.key}
                  id={`today-${i.key}`}
                  ref={(el) => {
                    if (el) rowRefs.current.set(i.key, el);
                    else rowRefs.current.delete(i.key);
                  }}
                  role="option"
                  aria-selected={on}
                  className={`today-row ${on ? 'on' : ''} ${isOpen(i) ? 'open' : ''} kind-${inboxFilterOf(i)}`}
                  aria-current={isOpen(i) ? 'true' : undefined}
                  onClick={() => (setSelected(i.key), open(i))}
                  onMouseEnter={() => setSelected(i.key)}
                >
                  <span className="today-lead">
                    {i.channelId && channelOf(i.channelId) && channelOf(i.channelId)!.kind !== 'dm' && !(i.kind === 'dm' && actor) ? (
                      <ChannelGlyph channel={channelOf(i.channelId)!} size={36} tile presence />
                    ) : actor ? (
                      <Avatar name={actor.displayName} url={actor.avatarUrl} id={actor.userId} size={36} />
                    ) : (
                      <span className="today-tile">
                        <Icon name={KIND_ICON[i.kind] ?? 'box'} size={18} />
                      </span>
                    )}
                  </span>
                  <span className="today-main">
                    <span className="today-line">
                      <b className="today-title">{titleOf(i, actor?.displayName)}</b>
                      {inboxFilterOf(i) === 'actions' ? (
                        <span className={`chip ${i.reason === 'action' ? 'hot' : 'accent'}`}>{actionChip(i)}</span>
                      ) : i.kind === 'dm' && i.count > 0 ? (
                        <span className="chip accent">Needs reply</span>
                      ) : i.kind === 'mention' ? (
                        <span className="today-sub">· @you</span>
                      ) : (
                        <span className="today-sub">{i.subtitle}</span>
                      )}
                      {i.returnedFromSnooze && <span className="chip accent">Back from snooze</span>}
                      {i.snoozedUntil && <span className="chip">Until {formatWhen(i.snoozedUntil)}</span>}
                      <span className="grow" />
                      {i.count > 1 && <span className="badge soft">{i.count}</span>}
                      <time className="today-time" dateTime={i.activityAt}>
                        {listTime(i.activityAt)}
                      </time>
                    </span>
                    <span className="today-preview">
                      {actor && i.kind !== 'dm' && i.kind !== 'reminder' && <span className="today-who">{actor.displayName.split(/\s+/)[0]}: </span>}
                      {i.kind === 'reminder' ? i.preview : <Body body={i.preview} inert />}
                    </span>
                  </span>
                  <span className="today-actions" onClick={(e) => e.stopPropagation()}>
                    {showSnoozed ? (
                      <IconButton size="sm" icon="refresh" label="Unsnooze" onClick={() => restore([i.key])} />
                    ) : (
                      <>
                        <IconButton size="sm" icon="check" label="Done (e)" onClick={() => done([i.key])} />
                        <IconButton size="sm" icon="clock" label="Snooze (s)" onClick={(e) => openSnooze(i, e.currentTarget)} />
                      </>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {loaded && list.length > 0 && (
          <p className="today-keys" aria-hidden>
            <Icon name="check" size={15} />
            <span>
              Clear one with <kbd>E</kbd>, snooze with <kbd>S</kbd>, move with <kbd>J</kbd> <kbd>K</kbd>
            </span>
          </p>
        )}
      </div>
      {snoozeFor && anchor.current && (
        <MenuPopup anchor={anchor} items={snoozeMenu} label="Snooze" align="end" width={260} onClose={() => setSnoozeFor(null)} />
      )}
      {custom && (
        <TimePickerModal
          title="Snooze until"
          confirmLabel="Snooze"
          tz={tz}
          initial={new Date(Date.now() + 2 * 3600_000)}
          onPick={(d) => snooze(custom, { until: d.toISOString() })}
          onClose={() => setCustom(null)}
        />
      )}
    </div>
    </SplitView>
  );
}
