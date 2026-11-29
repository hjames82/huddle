import { useEffect, useRef, useState } from 'react';
import type { FormatKind } from '@huddle/shared';

const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

const BUTTONS: { kind: FormatKind; label: string; icon: string; keys?: string; cls?: string }[] = [
  { kind: 'bold', label: 'Bold', icon: 'B', keys: `${mod}B`, cls: 'b' },
  { kind: 'italic', label: 'Italic', icon: 'I', keys: `${mod}I`, cls: 'i' },
  { kind: 'strike', label: 'Strikethrough', icon: 'S', keys: `${mod}Shift+X`, cls: 's' },
  { kind: 'code', label: 'Code', icon: '</>', keys: `${mod}Shift+C`, cls: 'mono' },
  { kind: 'link', label: 'Link', icon: '🔗', keys: `${mod}Shift+U` },
  { kind: 'bullet', label: 'Bulleted list', icon: '•≡', keys: `${mod}Shift+8` },
  { kind: 'numbered', label: 'Numbered list', icon: '1≡', keys: `${mod}Shift+7` },
  { kind: 'quote', label: 'Quote', icon: '❝', keys: `${mod}Shift+9` },
  { kind: 'codeblock', label: 'Code block', icon: '{ }', keys: `${mod}Alt+Shift+C`, cls: 'mono' },
];

/**
 * Formatting buttons above the composer. Buttons don't take focus (mousedown is prevented),
 * so the textarea keeps its selection. The link button asks for a URL inline.
 */
export function FormatToolbar({
  onFormat,
  linkOpen,
  setLinkOpen,
}: {
  onFormat: (kind: FormatKind, url?: string) => void;
  linkOpen: boolean;
  setLinkOpen: (v: boolean) => void;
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
    <div className="fmt-bar" role="toolbar" aria-label="Formatting">
      {BUTTONS.map((b) => (
        <button
          key={b.kind}
          type="button"
          className={`fmt-btn ${b.cls ?? ''} ${b.kind === 'link' && linkOpen ? 'on' : ''}`}
          title={b.keys ? `${b.label} (${b.keys})` : b.label}
          aria-label={b.label}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => (b.kind === 'link' ? setLinkOpen(!linkOpen) : onFormat(b.kind))}
        >
          {b.icon}
        </button>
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
