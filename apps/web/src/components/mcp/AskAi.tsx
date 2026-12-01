import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ASK_MAX_QUESTION, type AskRun, type AssistantInfo, type Channel, type Ephemeral } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { useSocketEvent } from '../../state/socket';
import { useOptionalCommands } from '../../state/commands';
import { Body } from '../Body';
import { Button, IconButton } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { Menu, type MenuEntry } from '../ui/Menu';
import { useToast } from '../ui/Toast';

/**
 * "Ask Broken AI" on the web: a button in the top bar that opens a side panel (ask, watch the
 * answer appear, share it), and the answer card for `/ask` replies in a conversation. Answers are
 * private to the asker; "Share to channel" posts them as you.
 */

const TOOL_LABELS: Record<string, string> = {
  search_messages: 'Searched messages',
  list_channels: 'Listed conversations',
  read_channel: 'Read a conversation',
  read_thread: 'Read a thread',
};
const toolLabel = (t: string) => TOOL_LABELS[t] ?? t;

/** Live info about the assistant for this workspace (refreshes when admins change settings). */
export function useAssistantInfo() {
  const { wid } = useWorkspace();
  const [info, setInfo] = useState<AssistantInfo | null>(null);
  const load = useCallback(() => api.assistantInfo(wid).then(setInfo).catch(() => setInfo(null)), [wid]);
  useEffect(() => {
    load();
  }, [load]);
  useSocketEvent('workspace.updated', (p) => {
    if (p.workspaceId === wid) load();
  });
  return info;
}

export function AskAiButton() {
  const info = useAssistantInfo();
  const [open, setOpen] = useState(false);
  // Wide screens: the panel docks beside the app (content makes room) so the channel header —
  // huddle button, members, menu — stays usable; narrow screens keep the overlay.
  useEffect(() => {
    document.documentElement.classList.toggle('ask-docked', open);
    return () => document.documentElement.classList.remove('ask-docked');
  }, [open]);
  if (!info?.available) return null;
  return (
    <>
      <button type="button" className={`tb-btn tb-ask ${open ? 'is-open' : ''}`} aria-label="Ask Broken AI" aria-expanded={open} data-tooltip="Ask Broken AI" data-tooltip-below onClick={() => setOpen((v) => !v)}>
        <Icon name="bot" size={17} />
        <span className="tb-ask-label">Ask AI</span>
      </button>
      {open && createPortal(<AskPanel info={info} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function useShareTargets(run: AskRun, onShare: (c: Channel) => void): MenuEntry[] {
  const { channels, channelLabel, activeChannelId } = useWorkspace();
  const mine = channels.filter((c) => c.isMember && !c.isArchived);
  const first = [run.channelId, activeChannelId].filter((x): x is string => !!x);
  const ordered = [...first.map((id) => mine.find((c) => c.id === id)).filter((c): c is Channel => !!c), ...mine.filter((c) => !first.includes(c.id))];
  const uniq = ordered.filter((c, i) => ordered.findIndex((x) => x.id === c.id) === i).slice(0, 20);
  const name = (c: Channel) => (c.kind === 'public' || c.kind === 'private' ? `#${c.name}` : channelLabel(c));
  return uniq.length ? [{ heading: 'Share to' }, ...uniq.map((c) => ({ label: name(c), icon: (c.kind === 'private' ? 'lock' : c.kind === 'public' ? 'hash' : 'message') as any, onSelect: () => onShare(c) }))] : [{ label: 'Join a conversation first', disabled: true }];
}

function ShareButton({ run, onShared }: { run: AskRun; onShared?: () => void }) {
  const { wid } = useWorkspace();
  const toast = useToast();
  const share = async (c: Channel) => {
    try {
      await api.shareAsk(wid, run.id, { channelId: c.id, parentId: c.id === run.channelId ? run.parentId : null });
      toast('Shared', 'success');
      onShared?.();
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  };
  const items = useShareTargets(run, share);
  return (
    <Menu label="Share to channel" className="btn sm" items={items} tooltip={false} width={240}>
      <Icon name="share" size={14} /> Share to channel
    </Menu>
  );
}

function RunStatus({ run }: { run: AskRun }) {
  if (run.status !== 'running' && !run.toolsUsed.length) return null;
  return (
    <div className="ask-steps" aria-live="polite">
      {run.status === 'running' && (
        <span className="ask-thinking">
          <span className="ask-dot" aria-hidden /> {run.answer ? 'Writing…' : 'Thinking…'}
        </span>
      )}
      {run.toolsUsed.map((t) => (
        <span key={t} className="ask-step">
          <Icon name={t.includes(':') ? 'layers' : 'search'} size={12} /> {toolLabel(t)}
        </span>
      ))}
    </div>
  );
}

export function AskAnswerCard({ run, compact }: { run: AskRun; compact?: boolean }) {
  return (
    <div className={`ask-answer ${compact ? 'compact' : ''}`} data-status={run.status}>
      <RunStatus run={run} />
      {run.answer && <Body body={run.answer} />}
      {run.status === 'done' && run.incomplete && <p className="muted small">The answer was cut short.</p>}
      {(run.status === 'error' || run.status === 'refused') && (
        <div className="ask-error" role="status">
          <Icon name="warning" size={14} /> {run.error}
        </div>
      )}
    </div>
  );
}

function AskPanel({ info, onClose }: { info: AssistantInfo; onClose: () => void }) {
  const { wid, activeChannelId } = useWorkspace();
  const [runs, setRuns] = useState<AskRun[] | null>(null);
  const [q, setQ] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    api
      .askHistory(wid)
      .then((r) => setRuns([...r.runs].reverse()))
      .catch((e) => setErr(errMsg(e)));
    input.current?.focus();
  }, [wid]);
  useEffect(() => {
    const f = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.modal') && onClose();
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [onClose]);
  useSocketEvent('ask.updated', (p) => {
    if (p.workspaceId !== wid) return;
    setRuns((l) => (l ? (l.some((r) => r.id === p.run.id) ? l.map((r) => (r.id === p.run.id ? p.run : r)) : [...l, p.run]) : l));
  });
  const last = runs?.[runs.length - 1];
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [runs?.length, last?.answer.length]);

  const running = runs?.some((r) => r.status === 'running');
  async function submit() {
    const question = q.trim();
    if (!question || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const { run } = await api.ask(wid, { question, channelId: activeChannelId });
      setRuns((l) => [...(l ?? []).filter((r) => r.id !== run.id), run]);
      setQ('');
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="ask-panel" role="dialog" aria-label="Ask Broken AI">
      <div className="panel-head">
        <div className="panel-title">
          <h2>Ask Broken AI</h2>
          <span className="panel-sub">Only you see answers</span>
        </div>
        <div className="panel-actions">
          <IconButton icon="close" label="Close" onClick={onClose} />
        </div>
      </div>
      <div className="ask-list" ref={list}>
        {runs && runs.length === 0 && (
          <div className="ask-empty">
            <span className="app-tile big" aria-hidden>
              <Icon name="bot" size={22} />
            </span>
            <h3>Ask about your conversations</h3>
            <p className="muted">“What did we decide about the launch?” · “Summarize #design this week” · “Who’s working on onboarding?”</p>
            <p className="muted small">
              Broken AI only sees conversations you can see{info.remote.length ? `, plus ${info.remote.map((r) => r.name).join(', ')}` : ''}. You can also type <code>/ask</code> in any conversation.
            </p>
          </div>
        )}
        {runs?.map((r) => (
          <div key={r.id} className="ask-item">
            <div className="ask-q">{r.question}</div>
            <AskAnswerCard run={r} />
            {r.status === 'done' && (
              <div className="ask-actions">
                <ShareButton run={r} />
                <IconButton
                  size="sm"
                  icon="trash"
                  label="Delete"
                  onClick={() =>
                    api
                      .deleteAsk(wid, r.id)
                      .then(() => setRuns((l) => l?.filter((x) => x.id !== r.id) ?? l))
                      .catch((e) => setErr(errMsg(e)))
                  }
                />
              </div>
            )}
          </div>
        ))}
      </div>
      {err && <div className="error-box ask-err">{err}</div>}
      <form
        className="ask-composer"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <textarea
          ref={input}
          className="input"
          rows={2}
          maxLength={ASK_MAX_QUESTION}
          placeholder="Ask a question…"
          aria-label="Question for Broken AI"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <Button type="submit" variant="primary" icon="send" disabled={!q.trim() || busy || running}>
          Ask
        </Button>
      </form>
    </aside>
  );
}

/** The body of an `/ask` ephemeral in a conversation: live answer + Share to channel. */
export function AskEphemeral({ e }: { e: Ephemeral & { ask: NonNullable<Ephemeral['ask']> } }) {
  const cx = useOptionalCommands();
  const run: AskRun = {
    id: e.ask.runId,
    question: e.ask.question,
    answer: e.ask.status === 'running' && e.text === '_Thinking…_' ? '' : e.ask.status === 'done' || e.ask.status === 'running' ? e.text : '',
    status: e.ask.status,
    error: e.ask.status === 'error' || e.ask.status === 'refused' ? e.text : null,
    toolsUsed: [],
    incomplete: false,
    channelId: e.channelId,
    parentId: e.parentId,
    createdAt: e.createdAt,
    finishedAt: null,
  };
  return (
    <div className="ask-ephemeral">
      <div className="ask-q small">
        <Icon name="slash" size={12} /> ask {e.ask.question}
      </div>
      <AskAnswerCard run={run} compact />
      {run.status === 'done' && (
        <div className="ask-actions">
          <ShareButton run={run} onShared={() => cx?.dismissEphemeral(e.id)} />
        </div>
      )}
    </div>
  );
}
