import { useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import {
  canAddCustomEmoji,
  EMOJI_CATEGORIES,
  emojiInCategory,
  emojiName,
  emojiTokenName,
  searchEmoji,
  type CustomEmoji,
} from '@huddle/shared';
import { useEmoji } from '../state/emoji';
import { useWorkspace } from '../state/workspace';
import { Popover } from './Popover';
import { EmojiGlyph } from './Emoji';
import { AddEmojiModal } from './AddEmojiModal';
import { Icon, type IconName } from './ui/Icon';

interface Item {
  /** Value handed to onPick: a character, or `:name:` for custom emoji. */
  value: string;
  name: string;
  custom?: CustomEmoji;
}

interface Section {
  id: string;
  label: string;
  icon: IconName;
  items: Item[];
}

const CATEGORY_ICONS: Record<string, IconName> = {
  smileys: 'smile',
  people: 'user',
  nature: 'leaf',
  food: 'coffee',
  travel: 'plane',
  activities: 'ball',
  objects: 'bulb',
  symbols: 'heart',
  flags: 'flag',
};

const COLS = 8;

/**
 * Searchable emoji picker with categories, recently used and custom workspace emoji.
 * Keyboard: type to search, ↓ into the grid, arrows to move, Enter to pick, Esc to close.
 */
export function EmojiPicker({
  anchor,
  onPick,
  onClose,
  align,
  title = 'Emoji',
}: {
  anchor: RefObject<HTMLElement | null>;
  onPick: (value: string) => void;
  onClose: () => void;
  align?: 'start' | 'end';
  title?: string;
}) {
  const { custom, customByName, recent, noteUsed } = useEmoji();
  const { me, workspace } = useWorkspace();
  const [query, setQuery] = useState('');
  const [hover, setHover] = useState<Item | null>(null);
  const [adding, setAdding] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const canAdd = canAddCustomEmoji(me.role, workspace.settings);

  const sections: Section[] = useMemo(() => {
    const toItem = (value: string): Item | null => {
      const n = emojiTokenName(value);
      if (n) {
        const c = customByName.get(n);
        return c ? { value, name: n, custom: c } : null;
      }
      return { value, name: emojiName(value) ?? value };
    };
    const q = query.trim().toLowerCase().replace(/^:|:$/g, '');
    if (q) {
      const customHits = custom.filter((c) => c.name.includes(q)).map((c) => ({ value: `:${c.name}:`, name: c.name, custom: c }));
      const std = searchEmoji(q, 120).map((e) => ({ value: e.emoji, name: e.names[0] }));
      return [{ id: 'results', label: 'Search results', icon: 'search', items: [...customHits, ...std] }];
    }
    const out: Section[] = [];
    const rec = recent.map(toItem).filter((x): x is Item => !!x);
    if (rec.length) out.push({ id: 'recent', label: 'Recently used', icon: 'clock', items: rec });
    if (custom.length) out.push({ id: 'custom', label: workspace.name, icon: 'star', items: custom.map((c) => ({ value: `:${c.name}:`, name: c.name, custom: c })) });
    for (const c of EMOJI_CATEGORIES) {
      out.push({ id: c.id, label: c.label, icon: CATEGORY_ICONS[c.id] ?? 'smile', items: emojiInCategory(c.id).map((e) => ({ value: e.emoji, name: e.names[0] })) });
    }
    return out;
  }, [query, custom, customByName, recent, workspace.name]);

  function pick(it: Item) {
    noteUsed(it.value);
    onPick(it.value);
  }

  function buttons(): HTMLButtonElement[] {
    return Array.from(scroller.current?.querySelectorAll<HTMLButtonElement>('button.ep-e') ?? []);
  }

  function onGridKey(e: KeyboardEvent<HTMLDivElement>) {
    const list = buttons();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    if (i === -1) return;
    const move = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLS, ArrowUp: -COLS }[e.key];
    if (move === undefined) return;
    e.preventDefault();
    const j = i + move;
    if (j < 0) document.getElementById('ep-search')?.focus();
    else list[Math.min(j, list.length - 1)]?.focus();
  }

  const total = sections.reduce((n, s) => n + s.items.length, 0);

  // The add dialog replaces the popover (clicks in it would otherwise close the picker).
  if (adding) return <AddEmojiModal onClose={() => (setAdding(false), onClose())} />;

  return (
    <>
      <Popover anchor={anchor} onClose={onClose} width={352} height={420} align={align} label={title}>
        <div className="ep">
          <div className="ep-top">
            <input
              id="ep-search"
              type="search"
              className="ep-search"
              autoFocus
              placeholder="Search emoji"
              aria-label="Search emoji"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  buttons()[0]?.focus();
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  const first = sections[0]?.items[0];
                  if (first) pick(first);
                }
              }}
            />
          </div>
          {!query && (
            <nav className="ep-cats" aria-label="Emoji categories">
              {sections.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="ep-cat"
                  data-tooltip={s.label}
                  aria-label={s.label}
                  onClick={() => document.getElementById(`ep-sec-${s.id}`)?.scrollIntoView({ block: 'start' })}
                >
                  <Icon name={s.icon} size={16} />
                </button>
              ))}
            </nav>
          )}
          <div className="ep-scroll" ref={scroller} onKeyDown={onGridKey}>
            {total === 0 && <p className="ep-empty muted">No emoji match “{query}”</p>}
            {sections.map((s) =>
              s.items.length ? (
                <section key={s.id} id={`ep-sec-${s.id}`} aria-label={s.label}>
                  <h4 className="ep-head">{s.label}</h4>
                  <div className="ep-grid" role="group">
                    {s.items.map((it) => (
                      <button
                        key={it.value}
                        type="button"
                        className="ep-e"
                        aria-label={`:${it.name}:`}
                        title={`:${it.name}:`}
                        onClick={() => pick(it)}
                        onMouseEnter={() => setHover(it)}
                        onFocus={() => setHover(it)}
                      >
                        <EmojiGlyph value={it.value} />
                      </button>
                    ))}
                  </div>
                </section>
              ) : null,
            )}
          </div>
          <div className="ep-foot">
            {hover ? (
              <>
                <span className="ep-preview" aria-hidden>
                  <EmojiGlyph value={hover.value} />
                </span>
                <span className="ep-name">:{hover.name}:</span>
              </>
            ) : (
              <span className="muted small">Pick an emoji</span>
            )}
            <span className="grow" />
            {canAdd && (
              <button type="button" className="btn ghost sm" onClick={() => setAdding(true)}>
                Add emoji
              </button>
            )}
          </div>
        </div>
      </Popover>
    </>
  );
}
