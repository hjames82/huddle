import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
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
import { PageHead } from './Discover';
import { OnboardingChecklist } from '../components/polish/OnboardingChecklist';

const KIND_ICON: Record<string, IconName> = { dm: 'message', mention: 'at', thread: 'threads', reminder: 'alarm' };
const FILTER_KEY = 'huddle.todayFilter';

export function targetPath(wid: string, t: InboxTarget): string {
  switch (t.type) {
    case 'channel':
      return `/w/${wid}/c/${t.channelId}${t.messageId ? `/m/${t.messageId}` : ''}`;
    case 'thread':
      return `/w/${wid}/c/${t.channelId}?thread=${t.threadId}${t.messageId ? `&focus=${t.messageId}` : ''}`;
    case 'reminders':
      return `/w/${wid}/reminders`;
    case 'path':
      return `/w/${wid}${t.path.startsWith('/') ? t.path : `/${t.path}`}`;
  }
}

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
  const { wid, me, memberMap, workspace } = useWorkspace();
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
  const anchor = useRef<HTMLElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLLIElement>());

  const showSnoozed = filter === 'snoozed';
  const list = useMemo(() => (showSnoozed ? snoozed : items.filter((i) => matchesInboxFilter(i, filter))), [items, snoozed, filter, showSnoozed]);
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

  const open = (i: InboxItem) => nav(targetPath(wid, i.target));
  const openSnooze = (i: InboxItem, el: HTMLElement | null) => {
    anchor.current = el ?? rowRefs.current.get(i.key) ?? null;
    setSnoozeFor([i.key]);
  };

  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (document.querySelector('.modal, [role=menu]')) return;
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
  return (
    <div className="pane page today">
      <PageHead title="Today" icon="sun">
        {ai.enabled && (
          <Button size="sm" icon="bulb" onClick={() => setCatchUp((n) => n + 1)} data-tooltip="Summarize everything unread with Claude">
            Catch me up
          </Button>
        )}
      </PageHead>
      <div className="page-body flush today-body">
        <div className="today-intro">
          <p className="today-greeting">
            {greeting()}, {first}.{' '}
            <span className="today-status">
              {!loaded ? '' : items.length === 0 ? 'Nothing needs you right now.' : `${items.length} ${items.length === 1 ? 'thing is' : 'things are'} waiting for you in ${workspace.name}.`}
            </span>
          </p>
          <Tabs label="Filter Today" size="sm" className="today-filters" value={filter} onChange={setFilter} items={filters} />
        </div>

        <OnboardingChecklist onTryToday={() => document.querySelector<HTMLElement>('.today-filters [role="tab"]')?.focus()} />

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
                  className={`today-row ${on ? 'on' : ''} kind-${inboxFilterOf(i)}`}
                  onClick={() => (setSelected(i.key), open(i))}
                  onMouseEnter={() => setSelected(i.key)}
                >
                  <span className="today-lead">
                    {actor ? (
                      <Avatar name={actor.displayName} url={actor.avatarUrl} id={actor.userId} size={36} />
                    ) : (
                      <span className="today-tile">
                        <Icon name={KIND_ICON[i.kind] ?? 'box'} size={18} />
                      </span>
                    )}
                    {actor && (
                      <span className="today-kind" aria-hidden>
                        <Icon name={KIND_ICON[i.kind] ?? 'dot'} size={10} strokeWidth={2.6} />
                      </span>
                    )}
                  </span>
                  <span className="today-main">
                    <span className="today-line">
                      <b className="today-title">{actor && i.kind !== 'dm' ? actor.displayName : i.title}</b>
                      <span className="today-sub">
                        {i.subtitle}
                      </span>
                      {i.returnedFromSnooze && <span className="tag accent">Back from snooze</span>}
                      {i.snoozedUntil && <span className="tag">Until {formatWhen(i.snoozedUntil)}</span>}
                      <span className="grow" />
                      {i.count > 1 && <span className="badge soft">{i.count}</span>}
                      <time className="today-time" dateTime={i.activityAt}>
                        {listTime(i.activityAt)}
                      </time>
                    </span>
                    <span className="today-preview">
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
          <p className="today-keys hint" aria-hidden>
            <kbd>j</kbd> <kbd>k</kbd> move · <kbd>e</kbd> done · <kbd>s</kbd> snooze · <kbd>Enter</kbd> open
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
  );
}
