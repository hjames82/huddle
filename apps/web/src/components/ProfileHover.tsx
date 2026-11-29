import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useWorkspace } from '../state/workspace';
import { usePeople } from '../state/people';
import { useOptionalGiphy } from '../state/giphy';
import { Avatar } from './Avatar';
import { ProfileBanner, WorkingLine } from './FullProfile';

const OPEN_MS = 500;
const CLOSE_MS = 200;

/**
 * Compact profile card shown when hovering (or keyboard-focusing) a name or avatar:
 * banner, photo, name, title, status and the working-hours line, plus "View full profile".
 */
export function ProfileHover({ userId, children }: { userId: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const hoverable = typeof window !== 'undefined' && !!window.matchMedia?.('(hover: hover)').matches;
  const schedule = (v: boolean) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(v), v ? OPEN_MS : CLOSE_MS);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  if (!hoverable) return <>{children}</>;
  return (
    <span ref={anchor} className="profile-hover-anchor" onMouseEnter={() => schedule(true)} onMouseLeave={() => schedule(false)} onClick={() => (window.clearTimeout(timer.current), setOpen(false))}>
      {children}
      {open && <HoverCard userId={userId} anchor={anchor} onEnter={() => window.clearTimeout(timer.current)} onLeave={() => schedule(false)} onClose={() => setOpen(false)} />}
    </span>
  );
}

function HoverCard({ userId, anchor, onEnter, onLeave, onClose }: { userId: string; anchor: React.RefObject<HTMLSpanElement | null>; onEnter: () => void; onLeave: () => void; onClose: () => void }) {
  const { memberMap, online } = useWorkspace();
  const { openProfile } = usePeople();
  const g = useOptionalGiphy();
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const m = memberMap.get(userId);
  useLayoutEffect(() => {
    const r = anchor.current?.getBoundingClientRect();
    if (!r) return;
    const w = 300;
    const h = 230;
    const below = window.innerHeight - r.bottom > h + 12;
    setPos({ top: below ? r.bottom + 6 : Math.max(8, r.top - h - 6), left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) });
  }, [anchor]);
  useEffect(() => {
    const f = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [onClose]);
  if (!m || !pos) return null;
  const p = g?.profiles.get(userId);
  return createPortal(
    <div className="hover-card" role="dialog" aria-label={`${m.displayName}'s profile`} style={pos} onMouseEnter={onEnter} onMouseLeave={onLeave} onClick={(e) => e.stopPropagation()}>
      <ProfileBanner profile={p} userId={userId} className="sm" />
      <div className="hover-card-body">
        <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={56} online={online.has(m.userId)} />
        <div className="hover-card-name">
          <b>{m.displayName}</b>
          {m.pronouns && <span className="muted small"> ({m.pronouns})</span>}
        </div>
        {m.title && <div className="muted small">{m.title}</div>}
        {(m.statusEmoji || m.statusText) && (
          <div className="small">
            {m.statusEmoji} {m.statusText}
          </div>
        )}
        <WorkingLine member={m} profile={p} online={online.has(m.userId)} compact />
        <button
          type="button"
          className="btn sm block"
          onClick={() => {
            onClose();
            openProfile(userId);
          }}
        >
          View full profile
        </button>
      </div>
    </div>,
    document.body,
  );
}
