import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { formatWhen, type Attachment, type Member } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { encodeMentions } from '../lib/mentions';
import { formatSize } from '../lib/time';
import { useWorkspace } from '../state/workspace';
import { useSocket } from '../state/socket';
import { Avatar } from './Avatar';
import { ScheduleButton, useComposerExtras } from './ComposerExtras';

interface Props {
  channelId: string;
  parentId?: string;
  placeholder: string;
  disabled?: string | null;
  onSend: (body: string, attachmentIds: string[]) => Promise<void>;
  /** After `/leave` succeeds. */
  onLeft?: () => void;
  /** ArrowUp in an empty composer edits your last message. */
  onEditLast?: () => void;
  autoFocus?: boolean;
  initial?: { text: string; picked: Map<string, string> };
  onCancel?: () => void;
  submitLabel?: string;
  allowFiles?: boolean;
}

export function Composer({
  channelId,
  parentId,
  placeholder,
  disabled,
  onSend,
  onEditLast,
  autoFocus,
  initial,
  onCancel,
  submitLabel = 'Send',
  allowFiles = true,
  onLeft,
}: Props) {
  const { wid, members, workspace } = useWorkspace();
  const { socket } = useSocket();
  const [text, setText] = useState(initial?.text ?? '');
  const picked = useRef(new Map<string, string>(initial?.picked ?? []));
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [mention, setMention] = useState<{ query: string; start: number } | null>(null);
  const [sel, setSel] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const lastTyping = useRef(0);
  const pendingCaret = useRef<number | null>(null);
  const canUpload = allowFiles && workspace.settings.features.fileUploads;
  // Drafts, slash commands and scheduling (not for the inline edit composer).
  const extras = useComposerExtras({ channelId, parentId, enabled: !onCancel && !initial, text, setText, picked });

  useEffect(() => {
    if (autoFocus) ta.current?.focus();
  }, [autoFocus, channelId]);

  // Place the caret after an inserted mention before the next keystroke lands.
  useLayoutEffect(() => {
    if (pendingCaret.current === null || !ta.current) return;
    ta.current.focus();
    ta.current.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  }, [text]);

  // Auto-grow
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 240) + 'px';
  }, [text]);

  const suggestions: Member[] = useMemo(() => {
    if (!mention) return [];
    const ql = mention.query.toLowerCase();
    return members
      .filter((m) => !m.deactivated && (m.displayName.toLowerCase().includes(ql) || m.email.toLowerCase().startsWith(ql)))
      .slice(0, 6);
  }, [mention, members]);

  function updateMention(value: string, caret: number) {
    const before = value.slice(0, caret);
    const m = /(^|\s)@([\w.-]{0,30})$/.exec(before);
    if (m) {
      setMention({ query: m[2], start: caret - m[2].length - 1 });
      setSel(0);
    } else setMention(null);
  }

  function pick(m: Member) {
    if (!mention) return;
    const caret = ta.current?.selectionStart ?? text.length;
    const insert = `@${m.displayName} `;
    const next = text.slice(0, mention.start) + insert + text.slice(caret);
    picked.current.set(m.displayName, m.userId);
    pendingCaret.current = mention.start + insert.length;
    setText(next);
    setMention(null);
  }

  function onChange(v: string) {
    setText(v);
    setError(null);
    setNotice(null);
    updateMention(v, ta.current?.selectionStart ?? v.length);
    const now = Date.now();
    if (v && socket && now - lastTyping.current > 2500) {
      lastTyping.current = now;
      socket.emit('typing', { workspaceId: wid, channelId, parentId: parentId ?? null });
    }
  }

  async function upload(list: FileList | File[]) {
    for (const f of Array.from(list)) {
      if (f.size > workspace.settings.maxFileSizeMb * 1024 * 1024) {
        setError(`${f.name} is larger than ${workspace.settings.maxFileSizeMb} MB`);
        continue;
      }
      setUploading((n) => n + 1);
      try {
        const form = new FormData();
        form.append('file', f, f.name);
        const r = await api.uploadFile(wid, form);
        setFiles((l) => [...l, r.attachment]);
      } catch (e) {
        setError(errMsg(e));
      } finally {
        setUploading((n) => n - 1);
      }
    }
  }

  async function submit() {
    const body = encodeMentions(text.trim(), picked.current);
    if ((!body && files.length === 0) || sending || uploading) return;
    setSending(true);
    try {
      if (files.length === 0 && extras.isCommand(body)) {
        const r = await extras.runCommand(body);
        if (r.clear) {
          setText('');
          picked.current = new Map();
        }
        if (r.left) onLeft?.();
        return;
      }
      await onSend(body, files.map((f) => f.id));
      setText('');
      setFiles([]);
      picked.current = new Map();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setSending(false);
      ta.current?.focus();
    }
  }

  async function scheduleSend(at: Date) {
    const body = encodeMentions(text.trim(), picked.current);
    if (!body && files.length === 0) return;
    setError(null);
    try {
      await extras.schedule(at, body, files.map((f) => f.id));
      setText('');
      setFiles([]);
      picked.current = new Map();
      setNotice(`Scheduled for ${formatWhen(at)}. Find it in Drafts & sent.`);
    } catch (e) {
      setError(errMsg(e));
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (extras.onKeyDown(e)) return;
    if (mention && suggestions.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSel((s) => (s + 1) % suggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSel((s) => (s - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pick(suggestions[sel]);
        return;
      }
      if (e.key === 'Escape') {
        setMention(null);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    } else if (e.key === 'ArrowUp' && !text && onEditLast) {
      e.preventDefault();
      onEditLast();
    } else if (e.key === 'Escape' && onCancel) {
      onCancel();
    }
  }

  if (disabled) return <div className="composer disabled">{disabled}</div>;

  return (
    <div
      className="composer"
      onDragOver={(e) => canUpload && e.preventDefault()}
      onDrop={(e) => {
        if (!canUpload) return;
        e.preventDefault();
        if (e.dataTransfer.files.length) upload(e.dataTransfer.files);
      }}
    >
      {mention && suggestions.length > 0 && (
        <ul className="mention-menu" role="listbox">
          {suggestions.map((m, i) => (
            <li
              key={m.userId}
              role="option"
              aria-selected={i === sel}
              className={i === sel ? 'sel' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(m);
              }}
            >
              <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={22} />
              <span>{m.displayName}</span>
              <span className="muted">{m.title || m.email}</span>
            </li>
          ))}
        </ul>
      )}
      {extras.menu}
      {files.length > 0 && (
        <div className="composer-files">
          {files.map((f) => (
            <span key={f.id} className="chip">
              📎 {f.filename} <span className="muted">{formatSize(f.size)}</span>
              <button className="icon-btn sm" aria-label="Remove file" onClick={() => setFiles((l) => l.filter((x) => x.id !== f.id))}>
                ✕
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="composer-row">
        {canUpload && (
          <>
            <button className="icon-btn" title="Attach a file" aria-label="Attach a file" onClick={() => fileInput.current?.click()}>
              ＋
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files) upload(e.target.files);
                e.target.value = '';
              }}
            />
          </>
        )}
        <textarea
          ref={ta}
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          onClick={(e) => updateMention(text, e.currentTarget.selectionStart)}
          onPaste={(e) => {
            if (canUpload && e.clipboardData.files.length) {
              e.preventDefault();
              upload(e.clipboardData.files);
            }
          }}
        />
        {onCancel && (
          <button className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button className="btn primary" onClick={submit} disabled={sending || uploading > 0 || (!text.trim() && files.length === 0)}>
          {uploading ? 'Uploading…' : submitLabel}
        </button>
        {extras.enabled && (
          <ScheduleButton tz={extras.tz} disabled={sending || uploading > 0 || (!text.trim() && files.length === 0) || text.trim().startsWith('/')} onSchedule={scheduleSend} />
        )}
      </div>
      {error && <div className="composer-error">{error}</div>}
      {notice && (
        <div className="composer-notice" role="status">
          {notice}
        </div>
      )}
      {!onCancel && (
        <div className="composer-hint">
          <b>Enter</b> to send · <b>Shift+Enter</b> new line · <b>@</b> to mention · <b>/</b> for commands · **bold** _italic_ `code`
        </div>
      )}
    </div>
  );
}
