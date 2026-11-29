import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import * as Y from 'yjs';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import Image from '@tiptap/extension-image';
import Mention from '@tiptap/extension-mention';
import { Placeholder } from '@tiptap/extensions';
import type { SuggestionKeyDownProps, SuggestionProps } from '@tiptap/suggestion';
import { CANVAS_FRAGMENT, cursorColor } from '@huddle/shared';
import { api, errMsg, tokenStore } from '../../lib/api';
import { SocketYProvider, type SyncStatus } from '../../lib/yjsSocket';
import { useSocket } from '../../state/socket';
import { useWorkspace } from '../../state/workspace';
import { EmojiPicker } from '../EmojiPicker';
import { Avatar } from '../Avatar';
import { Icon, type IconName } from '../ui/Icon';
import { useToast } from '../ui/Toast';

interface SuggestItem {
  id: string;
  label: string;
  sub?: string;
}
interface SuggestState {
  char: string;
  items: SuggestItem[];
  index: number;
  rect: DOMRect | null;
  command: (item: SuggestItem) => void;
}

/** Canvas image: stored as a file id; the URL (with the viewer's token) is built when rendering. */
const CanvasImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      src: { default: null, renderHTML: () => ({}) },
      fileId: { default: null, parseHTML: (el) => el.getAttribute('data-file-id'), renderHTML: (a) => (a.fileId ? { 'data-file-id': a.fileId } : {}) },
      canvasId: { default: null, parseHTML: (el) => el.getAttribute('data-canvas-id'), renderHTML: (a) => (a.canvasId ? { 'data-canvas-id': a.canvasId } : {}) },
      workspaceId: { default: null, parseHTML: (el) => el.getAttribute('data-workspace-id'), renderHTML: (a) => (a.workspaceId ? { 'data-workspace-id': a.workspaceId } : {}) },
    };
  },
  renderHTML({ HTMLAttributes }) {
    const { 'data-file-id': fid, 'data-canvas-id': cid, 'data-workspace-id': wid, ...rest } = HTMLAttributes as Record<string, string>;
    const src = fid && cid && wid ? api.canvasFileUrl(wid, cid, fid, tokenStore.get()) : '';
    return ['img', { ...rest, src, 'data-file-id': fid, 'data-canvas-id': cid, 'data-workspace-id': wid, loading: 'lazy' }];
  },
});

export interface Presence {
  clientId: number;
  name: string;
  color: string;
  userId: string;
}

/**
 * Block-based collaborative editor (TipTap/ProseMirror + Yjs). Document state syncs over the
 * app's Socket.IO connection (SocketYProvider); live cursors come from Yjs awareness.
 */
export function CanvasEditor({
  canvasId,
  readOnly,
  onStatus,
  onPresence,
  header,
}: {
  canvasId: string;
  readOnly: boolean;
  onStatus?: (s: SyncStatus, error: string | null, canEdit: boolean) => void;
  onPresence?: (p: Presence[]) => void;
  header?: ReactNode;
}) {
  const { wid, me, members, channels } = useWorkspace();
  const { socket } = useSocket();
  const nav = useNavigate();
  const toast = useToast();
  const doc = useMemo(() => new Y.Doc(), [canvasId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [provider, setProvider] = useState<SocketYProvider | null>(null);
  const [status, setStatus] = useState<SyncStatus>('connecting');
  const [canEdit, setCanEdit] = useState(false);
  const [suggest, setSuggest] = useState<SuggestState | null>(null);
  const suggestRef = useRef<SuggestState | null>(null);
  suggestRef.current = suggest;
  const data = useRef({ members, channels });
  data.current = { members, channels };

  useEffect(() => {
    if (!socket) return;
    const p = new SocketYProvider(doc, socket, wid, canvasId);
    // 'user' belongs to the caret extension; our presence list uses its own field.
    p.awareness.setLocalStateField('huddle', { name: me.displayName, color: cursorColor(me.userId), userId: me.userId });
    const sync = () => {
      setStatus(p.status);
      setCanEdit(p.canEdit);
      onStatus?.(p.status, p.error, p.canEdit);
    };
    const off = p.onChange(sync);
    const pres = () => {
      const list: Presence[] = [];
      p.awareness.getStates().forEach((st, clientId) => {
        const u = (st as { huddle?: { name: string; color: string; userId: string } }).huddle;
        if (u) list.push({ clientId, ...u });
      });
      onPresence?.(list);
    };
    p.awareness.on('change', pres);
    pres();
    setProvider(p);
    return () => {
      off();
      p.awareness.off('change', pres);
      p.destroy();
      setProvider(null);
    };
  }, [socket, doc, wid, canvasId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => doc.destroy(), [doc]);

  const suggestion = (char: string, items: (q: string) => SuggestItem[]) => ({
    char,
    allowSpaces: false,
    items: ({ query }: { query: string }) => items(query.toLowerCase()).slice(0, 8),
    render: () => {
      const show = (p: SuggestionProps<SuggestItem>) =>
        setSuggest((prev) => ({ char, items: p.items, index: prev && prev.char === char ? Math.min(prev.index, Math.max(0, p.items.length - 1)) : 0, rect: p.clientRect?.() ?? null, command: (it) => p.command(it) }));
      return {
        onStart: show,
        onUpdate: show,
        onKeyDown: ({ event }: SuggestionKeyDownProps) => {
          const s = suggestRef.current;
          if (!s || !s.items.length) return false;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const d = event.key === 'ArrowDown' ? 1 : -1;
            setSuggest({ ...s, index: (s.index + d + s.items.length) % s.items.length });
            return true;
          }
          if (event.key === 'Enter' || event.key === 'Tab') {
            s.command(s.items[s.index]);
            return true;
          }
          if (event.key === 'Escape') {
            setSuggest(null);
            return true;
          }
          return false;
        },
        onExit: () => setSuggest(null),
      };
    },
  });

  const editor = useEditor(
    {
      editable: false,
      extensions: [
        StarterKit.configure({ undoRedo: false, link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' } } }),
        TaskList,
        TaskItem.configure({ nested: true }),
        TableKit.configure({ table: { resizable: false } }),
        CanvasImage,
        Placeholder.configure({ placeholder: ({ node }) => (node.type.name === 'heading' ? 'Heading' : 'Write something, or type @ to mention someone and # for a channel…') }),
        Mention.configure({
          HTMLAttributes: { class: 'mention' },
          suggestions: [
            suggestion('@', (q) =>
              data.current.members
                .filter((m) => !m.deactivated && (m.displayName.toLowerCase().includes(q) || m.email.toLowerCase().startsWith(q)))
                .map((m) => ({ id: m.userId, label: m.displayName, sub: m.title })),
            ),
            suggestion('#', (q) =>
              data.current.channels
                .filter((c) => (c.kind === 'public' || c.kind === 'private') && c.name.toLowerCase().includes(q))
                .map((c) => ({ id: c.id, label: c.name })),
            ),
          ],
        }),
        Collaboration.configure({ document: doc, field: CANVAS_FRAGMENT }),
        ...(provider ? [CollaborationCaret.configure({ provider, user: { name: me.displayName, color: cursorColor(me.userId) } })] : []),
      ],
      editorProps: { attributes: { class: 'canvas-prose', 'aria-label': 'Canvas' } },
    },
    [doc, provider],
  );

  const editable = !readOnly && canEdit && status !== 'error';
  useEffect(() => {
    editor?.setEditable(editable);
  }, [editor, editable]);

  // #channel links open the channel; @mentions open nothing (profile cards live elsewhere).
  const onClick = (e: React.MouseEvent) => {
    const el = (e.target as HTMLElement).closest('[data-type="mention"]') as HTMLElement | null;
    if (el?.getAttribute('data-mention-suggestion-char') === '#' && el.dataset.id) nav(`/w/${wid}/c/${el.dataset.id}`);
  };

  async function insertImage(file: File) {
    if (!editor) return;
    try {
      const form = new FormData();
      form.append('file', file);
      const { attachment } = await api.uploadFile(wid, form);
      const { fileId } = await api.attachCanvasFile(wid, canvasId, attachment.id);
      editor.chain().focus().insertContent({ type: 'image', attrs: { fileId, canvasId, workspaceId: wid, alt: file.name } }).run();
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  }

  return (
    <div className="canvas-editor" onClick={onClick}>
      {editor && editable && <CanvasToolbar editor={editor} onImage={insertImage} />}
      {header}
      <EditorContent editor={editor} className="canvas-content" />
      {suggest && suggest.items.length > 0 && suggest.rect && <SuggestPopup s={suggest} onPick={(it) => suggest.command(it)} />}
    </div>
  );
}

function SuggestPopup({ s, onPick }: { s: SuggestState; onPick: (it: SuggestItem) => void }) {
  const style = { top: (s.rect?.bottom ?? 0) + 4, left: s.rect?.left ?? 0 };
  return createPortal(
    <ul className="mention-menu canvas-suggest" role="listbox" style={style}>
      {s.items.map((it, i) => (
        <li key={it.id} role="option" aria-selected={i === s.index} className={i === s.index ? 'sel' : ''} onMouseDown={(e) => (e.preventDefault(), onPick(it))}>
          {s.char === '@' ? <Avatar id={it.id} name={it.label} size={20} /> : <Icon name="hash" size={14} />}
          <span className="mm-name">{it.label}</span>
          {it.sub && <span className="muted">{it.sub}</span>}
        </li>
      ))}
    </ul>,
    document.body,
  );
}

function ToolBtn({ icon, label, active, onClick, children }: { icon?: IconName; label: string; active?: boolean; onClick: () => void; children?: ReactNode }) {
  return (
    <button type="button" className={`cb-btn ${active ? 'on' : ''}`} aria-label={label} aria-pressed={active} data-tooltip={label} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      {icon ? <Icon name={icon} size={16} /> : children}
    </button>
  );
}

function CanvasToolbar({ editor, onImage }: { editor: Editor; onImage: (f: File) => void }) {
  const st = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      h1: e.isActive('heading', { level: 1 }),
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      strike: e.isActive('strike'),
      code: e.isActive('code'),
      link: e.isActive('link'),
      ul: e.isActive('bulletList'),
      ol: e.isActive('orderedList'),
      task: e.isActive('taskList'),
      quote: e.isActive('blockquote'),
      pre: e.isActive('codeBlock'),
      table: e.isActive('table'),
    }),
  });
  const [emoji, setEmoji] = useState(false);
  const emojiBtn = useRef<HTMLSpanElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const c = () => editor.chain().focus();
  const setLink = () => {
    if (st.link) return c().unsetLink().run();
    const href = window.prompt('Link address', 'https://');
    if (!href) return;
    if (!/^(https?:|mailto:)/i.test(href.trim())) return;
    c().extendMarkRange('link').setLink({ href: href.trim() }).run();
  };
  return (
    <div className="canvas-toolbar" role="toolbar" aria-label="Formatting">
      <ToolBtn label="Heading 1" active={st.h1} onClick={() => c().toggleHeading({ level: 1 }).run()}>
        <b>H1</b>
      </ToolBtn>
      <ToolBtn label="Heading 2" active={st.h2} onClick={() => c().toggleHeading({ level: 2 }).run()}>
        <b>H2</b>
      </ToolBtn>
      <ToolBtn label="Heading 3" active={st.h3} onClick={() => c().toggleHeading({ level: 3 }).run()}>
        <b>H3</b>
      </ToolBtn>
      <span className="canvas-tool-sep" aria-hidden />
      <ToolBtn icon="bold" label="Bold" active={st.bold} onClick={() => c().toggleBold().run()} />
      <ToolBtn icon="italic" label="Italic" active={st.italic} onClick={() => c().toggleItalic().run()} />
      <ToolBtn icon="strike" label="Strikethrough" active={st.strike} onClick={() => c().toggleStrike().run()} />
      <ToolBtn icon="code" label="Code" active={st.code} onClick={() => c().toggleCode().run()} />
      <ToolBtn icon="link" label={st.link ? 'Remove link' : 'Link'} active={st.link} onClick={setLink} />
      <span className="canvas-tool-sep" aria-hidden />
      <ToolBtn icon="listUl" label="Bulleted list" active={st.ul} onClick={() => c().toggleBulletList().run()} />
      <ToolBtn icon="listOl" label="Numbered list" active={st.ol} onClick={() => c().toggleOrderedList().run()} />
      <ToolBtn icon="checkCircle" label="Checklist" active={st.task} onClick={() => c().toggleTaskList().run()} />
      <ToolBtn icon="quote" label="Quote" active={st.quote} onClick={() => c().toggleBlockquote().run()} />
      <ToolBtn icon="codeBlock" label="Code block" active={st.pre} onClick={() => c().toggleCodeBlock().run()} />
      <ToolBtn icon="minus" label="Divider" onClick={() => c().setHorizontalRule().run()} />
      <span className="canvas-tool-sep" aria-hidden />
      <ToolBtn icon="image" label="Image" onClick={() => file.current?.click()} />
      <input
        ref={file}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onImage(f);
          e.target.value = '';
        }}
      />
      {st.table ? (
        <>
          <ToolBtn icon="plus" label="Add row" onClick={() => c().addRowAfter().run()} />
          <ToolBtn icon="minus" label="Delete row" onClick={() => c().deleteRow().run()} />
          <ToolBtn icon="trash" label="Delete table" onClick={() => c().deleteTable().run()} />
        </>
      ) : (
        <ToolBtn icon="layers" label="Table" onClick={() => c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} />
      )}
      <span ref={emojiBtn}>
        <ToolBtn icon="emoji" label="Emoji" onClick={() => setEmoji((v) => !v)} />
      </span>
      {emoji && (
        <EmojiPicker
          anchor={emojiBtn}
          onPick={(v) => {
            c().insertContent(v).run();
            setEmoji(false);
          }}
          onClose={() => setEmoji(false)}
          title="Insert emoji"
        />
      )}
    </div>
  );
}
