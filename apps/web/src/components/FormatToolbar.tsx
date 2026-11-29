import { Fragment, useEffect, useRef, useState } from 'react';
import type { FormatKind } from '@huddle/shared';
import { Icon, type IconName } from './ui/Icon';

const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

/** Grouped like the approved design: text styles | link & lists | quote & code. */
const GROUPS: { kind: FormatKind; label: string; icon: IconName; keys?: string }[][] = [
  [
    { kind: 'bold', label: 'Bold', icon: 'bold', keys: `${mod}B` },
    { kind: 'italic', label: 'Italic', icon: 'italic', keys: `${mod}I` },
    { kind: 'strike', label: 'Strikethrough', icon: 'strike', keys: `${mod}Shift+X` },
  ],
  [
    { kind: 'link', label: 'Link', icon: 'link', keys: `${mod}Shift+U` },
    { kind: 'numbered', label: 'Numbered list', icon: 'listOl', keys: `${mod}Shift+7` },
    { kind: 'bullet', label: 'Bulleted list', icon: 'listUl', keys: `${mod}Shift+8` },
  ],
  [
    { kind: 'quote', label: 'Quote', icon: 'quote', keys: `${mod}Shift+9` },
    { kind: 'code', label: 'Code', icon: 'code', keys: `${mod}Shift+C` },
    { kind: 'codeblock', label: 'Code block', icon: 'codeBlock', keys: `${mod}Alt+Shift+C` },
  ],
];

/**
 * Formatting buttons above the composer. Buttons don't take focus (mousedown is prevented),
 * so the textarea keeps its selection. The link button asks for a URL inline.
 */
export function FormatToolbar({
  onFormat,
  linkOpen,
  setLinkOpen,
  linkOnly,
}: {
  onFormat: (kind: FormatKind, url?: string) => void;
  linkOpen: boolean;
  setLinkOpen: (v: boolean) => void;
  /** Formatting row hidden: only show the link field (opened with the shortcut). */
  linkOnly?: boolean;
}) {
  const [url, setUrl] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (linkOpen) {
      setUrl('');
      input.current?.focus();
    }
  }, [linkOpen]);

  return (
    <div className={`fmt-bar ${linkOnly ? 'link-only' : ''}`} role="toolbar" aria-label="Formatting">
      {!linkOnly &&
        GROUPS.map((g, gi) => (
          <Fragment key={gi}>
            {gi > 0 && <span className="fmt-sep" aria-hidden />}
            {g.map((b) => (
              <button
                key={b.kind}
                type="button"
                className={`fmt-btn ${b.kind === 'link' && linkOpen ? 'on' : ''}`}
                data-tooltip={b.keys ? `${b.label}  ${b.keys}` : b.label}
                aria-label={b.label}
                aria-keyshortcuts={b.keys?.replace('⌘', 'Meta+').replace('Ctrl+', 'Control+')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => (b.kind === 'link' ? setLinkOpen(!linkOpen) : onFormat(b.kind))}
              >
                <Icon name={b.icon} size={16} strokeWidth={b.kind === 'bold' ? 2.6 : 2} />
              </button>
            ))}
          </Fragment>
        ))}
      {linkOpen && (
        <form
          className="fmt-link"
          onSubmit={(e) => {
            e.preventDefault();
            if (url.trim()) onFormat('link', url);
            setLinkOpen(false);
          }}
        >
          <input
            ref={input}
            type="text"
            inputMode="url"
            autoComplete="off"
            placeholder="Paste a link, then Enter"
            aria-label="Link address"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setLinkOpen(false);
                onFormat('link', '');
              }
            }}
          />
          <button className="btn sm primary" disabled={!url.trim()}>
            Add
          </button>
        </form>
      )}
    </div>
  );
}
