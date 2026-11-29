import { useEffect, useState } from 'react';
import { formatWhen, type SummaryResult, type SummaryScope } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useInbox } from '../state/inbox';
import { Modal } from './Modal';
import { Body } from './Body';
import { Button } from './ui/Button';
import { Icon } from './ui/Icon';

/** Sparkle-free "AI" glyph: we reuse the bulb icon so it stays in the icon set. */
const AI_ICON = 'bulb' as const;

/**
 * The summary itself (loading → text → notes). Rendered with the regular message formatter,
 * so the model's output is plain markup, never HTML.
 */
export function SummaryView({ scope, onDone }: { scope: SummaryScope; onDone?: (r: SummaryResult) => void }) {
  const { wid } = useWorkspace();
  const [res, setRes] = useState<SummaryResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const key = JSON.stringify(scope);
  useEffect(() => {
    let live = true;
    setRes(null);
    setErr(null);
    api
      .summarize(wid, scope)
      .then((r) => {
        if (!live) return;
        setRes(r);
        onDone?.(r);
      })
      .catch((e) => live && setErr(errMsg(e)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wid, key]);

  if (err) return <div className="error-box">{err}</div>;
  if (!res)
    return (
      <div className="ai-loading" role="status">
        <span className="ai-dot" />
        <span className="ai-dot" />
        <span className="ai-dot" />
        <span className="sr-only">Summarizing…</span>
        <span className="hint">Reading the conversation…</span>
      </div>
    );
  return (
    <div className={`ai-summary ${res.refused ? 'refused' : ''}`}>
      <div className="ai-summary-body msg-body">
        <Body body={res.summary} />
      </div>
      <p className="ai-summary-meta hint">
        {res.messageCount > 0 && (
          <>
            {res.messageCount} message{res.messageCount === 1 ? '' : 's'}
            {res.window === 'unread' ? ' you haven’t read' : res.window === 'recent' ? ' from the last 24 hours' : ' in this thread'}
            {res.truncated && ' (only the most recent ones)'} ·{' '}
          </>
        )}
        Summarized by Claude {formatWhen(res.generatedAt)}. AI can make mistakes — check the messages for anything important.
      </p>
    </div>
  );
}

export function SummaryDialog({ scope, title, subtitle, onClose }: { scope: SummaryScope; title: string; subtitle?: string; onClose: () => void }) {
  return (
    <Modal
      title={
        <span className="ai-title">
          <Icon name={AI_ICON} size={18} /> {title}
        </span>
      }
      subtitle={subtitle}
      onClose={onClose}
      size="md"
      footer={
        <Button variant="primary" onClick={onClose} data-autofocus>
          Done
        </Button>
      }
    >
      <SummaryView scope={scope} />
    </Modal>
  );
}

/**
 * "Summarize" button for a channel header or the thread panel. Renders nothing when AI summaries
 * aren't available (no server key, or turned off by an admin).
 */
export function SummarizeButton({ scope, title, subtitle, compact }: { scope: SummaryScope; title: string; subtitle?: string; compact?: boolean }) {
  const { ai } = useInbox();
  const [open, setOpen] = useState(false);
  if (!ai.enabled) return null;
  return (
    <>
      <button
        type="button"
        className={`btn sm ghost ai-btn ${compact ? 'icon-only' : ''}`}
        onClick={() => setOpen(true)}
        aria-label={title}
        data-tooltip={scope.scope === 'channel' ? 'Summarize unread messages (or the last 24 hours) with Claude' : 'Summarize this thread with Claude'}
      >
        <Icon name={AI_ICON} size={14} />
        {!compact && <span>Summarize</span>}
      </button>
      {open && <SummaryDialog scope={scope} title={title} subtitle={subtitle} onClose={() => setOpen(false)} />}
    </>
  );
}
