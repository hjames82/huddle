import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Attachment, Message } from '@huddle/shared';
import { api } from '../lib/api';
import { fullLabel } from '../lib/time';
import { useWorkspace } from '../state/workspace';
import { Icon } from './ui/Icon';
import { useFileKey } from '../lib/useFileKey';

export const IMAGE_RE = /^image\/(png|jpe?g|gif|webp)$/;

export interface LightboxImage {
  attachment: Attachment;
  message: Pick<Message, 'id' | 'userId' | 'createdAt'>;
}

/** Image attachments of a list of messages, oldest first. */
export function imagesOf(messages: Message[]): LightboxImage[] {
  return messages.flatMap((m) => m.attachments.filter((a) => IMAGE_RE.test(a.mimeType)).map((a) => ({ attachment: a, message: m })));
}

const Ctx = createContext<{ open: (attachmentId: string) => void } | null>(null);

/** Lets any image in `images` open a shared viewer that can step through all of them. */
export function LightboxProvider({ images, children }: { images: LightboxImage[]; children: ReactNode }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const value = useMemo(() => ({ open: setOpenId }), []);
  const index = openId ? images.findIndex((i) => i.attachment.id === openId) : -1;
  return (
    <Ctx.Provider value={value}>
      {children}
      {index !== -1 && <Lightbox images={images} index={index} onIndex={(i) => setOpenId(images[i].attachment.id)} onClose={() => setOpenId(null)} />}
    </Ctx.Provider>
  );
}

export function useLightbox() {
  return useContext(Ctx);
}

async function download(url: string, filename: string) {
  try {
    // The API is often on another origin, where <a download> is ignored — fetch it as a blob.
    const res = await fetch(url);
    if (!res.ok) throw new Error(String(res.status));
    const blobUrl = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

/** Full-screen image viewer: Esc closes, ←/→ move between images, with download. */
export function Lightbox({ images, index, onIndex, onClose }: { images: LightboxImage[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const { memberMap } = useWorkspace();
  const closeBtn = useRef<HTMLButtonElement>(null);
  const cur = images[index];
  useFileKey(); // scale
  const url = api.fileUrl(cur.attachment);
  const hasPrev = index > 0;
  const hasNext = index < images.length - 1;
  const prev = useCallback(() => hasPrev && onIndex(index - 1), [hasPrev, index, onIndex]);
  const next = useCallback(() => hasNext && onIndex(index + 1), [hasNext, index, onIndex]);

  useEffect(() => {
    const returnTo = document.activeElement as HTMLElement | null;
    closeBtn.current?.focus();
    return () => returnTo?.focus?.();
  }, []);

  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowLeft') prev();
      else if (e.key === 'ArrowRight') next();
    };
    window.addEventListener('keydown', f, true);
    return () => window.removeEventListener('keydown', f, true);
  }, [onClose, prev, next]);

  const author = memberMap.get(cur.message.userId)?.displayName ?? 'Someone';
  return createPortal(
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={`Image viewer: ${cur.attachment.filename}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <header className="lightbox-bar">
        <div className="lightbox-meta">
          <b>{cur.attachment.filename}</b>
          <span>
            {author} · {fullLabel(cur.message.createdAt)}
            {images.length > 1 && ` · ${index + 1} of ${images.length}`}
          </span>
        </div>
        <button className="lightbox-btn" onClick={() => download(url, cur.attachment.filename)} aria-label="Download" data-tooltip="Download" data-tooltip-below>
          <Icon name="download" size={18} />
        </button>
        <a className="lightbox-btn" href={url} target="_blank" rel="noreferrer noopener" aria-label="Open in new tab" data-tooltip="Open in new tab" data-tooltip-below>
          <Icon name="external" size={18} />
        </a>
        <button ref={closeBtn} className="lightbox-btn" onClick={onClose} aria-label="Close (Esc)" data-tooltip="Close" data-tooltip-below>
          <Icon name="close" size={18} />
        </button>
      </header>
      <div className="lightbox-stage" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        {hasPrev && (
          <button className="lightbox-nav prev" onClick={prev} aria-label="Previous image">
            <Icon name="chevronLeft" size={22} />
          </button>
        )}
        <img key={cur.attachment.id} src={url} alt={cur.attachment.filename} />
        {hasNext && (
          <button className="lightbox-nav next" onClick={next} aria-label="Next image">
            <Icon name="chevronRight" size={22} />
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}
