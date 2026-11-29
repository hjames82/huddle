import { useState } from 'react';
import { canRemoveLinkPreview, type Message } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { Icon } from './ui/Icon';
import { useToast } from './ui/Toast';

/** Preview cards for the links in a message. The author can remove one with ×. */
export function LinkPreviews({ message, onChange }: { message: Message; onChange: (m: Message) => void }) {
  const { wid, me } = useWorkspace();
  const toast = useToast();
  const [broken, setBroken] = useState<Set<string>>(new Set());
  const previews = message.previews ?? [];
  if (!previews.length) return null;
  const canRemove = canRemoveLinkPreview(me.userId, message);

  async function remove(url: string) {
    try {
      const r = await api.removeLinkPreview(wid, message.id, url);
      onChange({ ...r.message, saved: message.saved });
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  }

  return (
    <div className="unfurls">
      {previews.map((p) => (
        <div key={p.url} className="unfurl">
          <div className="unfurl-text">
            <div className="unfurl-site">{p.siteName}</div>
            <a className="unfurl-title" href={p.url} target="_blank" rel="noreferrer noopener">
              {p.title || p.url}
            </a>
            {p.description && <div className="unfurl-desc">{p.description}</div>}
          </div>
          {p.imageUrl && !broken.has(p.url) && (
            <a className="unfurl-img" href={p.url} target="_blank" rel="noreferrer noopener" tabIndex={-1} aria-hidden>
              <img
                src={p.imageUrl}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setBroken((s) => new Set(s).add(p.url))}
              />
            </a>
          )}
          {canRemove && (
            <button className="icon-btn sm unfurl-x" aria-label={`Remove preview of ${p.siteName}`} data-tooltip="Remove preview" onClick={() => remove(p.url)}>
              <Icon name="close" size={14} />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
