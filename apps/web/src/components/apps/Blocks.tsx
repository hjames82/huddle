import { useState } from 'react';
import type { ButtonElement, MessageBlock, StaticSelectElement, TextObject } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { Body } from '../Body';
import { useToast } from '../ui/Toast';
import { openWorkflowForm } from '../workflows/WorkflowForm';

/**
 * Block Kit-lite renderer for app messages and app ephemerals. Everything is rendered as React
 * text (markdown goes through <Body>, never HTML); images are https only (validated server-side).
 * Buttons and selects send a block action to the app through the server.
 */
export function MessageBlocks({ blocks, messageId, ephemeralId, interactive = true }: { blocks: MessageBlock[]; messageId?: string; ephemeralId?: string; interactive?: boolean }) {
  const { wid } = useWorkspace();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  async function act(actionId: string, blockId: string | undefined, value?: string) {
    setBusy(actionId);
    try {
      const r = await api.appAction(wid, { messageId, ephemeralId, actionId, blockId: blockId ?? null, value: value ?? null });
      if (!r.ok) toast(r.error ?? 'The app didn’t respond', 'error');
      else if (r.workflowForm) openWorkflowForm(r.workflowForm); // workflows: a "Fill out form" button
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(null);
    }
  }

  const text = (t: TextObject) => (t.type === 'plain_text' ? <span className="blk-plain">{t.text}</span> : <Body body={t.text} />);
  const button = (b: ButtonElement, blockId?: string) =>
    b.url ? (
      <a key={b.actionId} className={`btn sm blk-btn ${b.style ?? ''}`} href={b.url} target="_blank" rel="noreferrer noopener" onClick={() => interactive && void act(b.actionId, blockId, b.value)}>
        {b.text}
      </a>
    ) : (
      <button key={b.actionId} type="button" className={`btn sm blk-btn ${b.style === 'primary' ? 'primary' : b.style === 'danger' ? 'danger' : ''}`} disabled={!interactive || busy !== null} onClick={() => act(b.actionId, blockId, b.value)}>
        {busy === b.actionId ? '…' : b.text}
      </button>
    );
  const select = (s: StaticSelectElement, blockId?: string) => (
    <span key={s.actionId} className="select blk-select">
      <select
        aria-label={s.placeholder ?? 'Choose an option'}
        disabled={!interactive || busy !== null}
        defaultValue={s.initialOption?.value ?? ''}
        onChange={(e) => e.target.value && act(s.actionId, blockId, e.target.value)}
      >
        <option value="" disabled>
          {s.placeholder ?? 'Choose…'}
        </option>
        {s.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.text}
          </option>
        ))}
      </select>
    </span>
  );

  return (
    <div className="blocks">
      {blocks.map((b, i) => {
        const key = b.blockId ?? `b${i}`;
        switch (b.type) {
          case 'header':
            return (
              <div key={key} className="blk-header" role="heading" aria-level={3}>
                {b.text}
              </div>
            );
          case 'divider':
            return <hr key={key} className="blk-divider" />;
          case 'image':
            return (
              <figure key={key} className="blk-image">
                {b.title && <figcaption>{b.title}</figcaption>}
                <img src={b.imageUrl} alt={b.altText} loading="lazy" referrerPolicy="no-referrer" />
              </figure>
            );
          case 'context':
            return (
              <div key={key} className="blk-context">
                {b.elements.map((e, j) => ('imageUrl' in e ? <img key={j} src={e.imageUrl} alt={e.altText} referrerPolicy="no-referrer" /> : <span key={j}>{text(e)}</span>))}
              </div>
            );
          case 'actions':
            return (
              <div key={key} className="blk-actions">
                {b.elements.map((e) => (e.type === 'button' ? button(e, b.blockId) : select(e, b.blockId)))}
              </div>
            );
          case 'section':
            return (
              <div key={key} className="blk-section">
                <div className="blk-section-main">
                  {b.text && <div className="blk-text">{text(b.text)}</div>}
                  {b.fields && (
                    <div className="blk-fields">
                      {b.fields.map((f, j) => (
                        <div key={j}>{text(f)}</div>
                      ))}
                    </div>
                  )}
                </div>
                {b.accessory?.type === 'button' && <div className="blk-accessory">{button(b.accessory, b.blockId)}</div>}
                {b.accessory?.type === 'image' && <img className="blk-thumb" src={b.accessory.imageUrl} alt={b.accessory.altText} referrerPolicy="no-referrer" />}
              </div>
            );
          default:
            return null;
        }
      })}
    </div>
  );
}

/** The app's icon (emoji tile) used next to app messages, commands and lists. */
export function AppIcon({ emoji, color, size = 20 }: { emoji?: string | null; color?: string | null; size?: number }) {
  return (
    <span className="app-icon" style={{ width: size, height: size, fontSize: Math.round(size * 0.6), background: color ?? undefined }} aria-hidden>
      {emoji || '🤖'}
    </span>
  );
}
