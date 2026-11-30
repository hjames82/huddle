import { CHANNEL_COLORS } from '@huddle/shared';
import { useOptionalCommands } from '../state/commands';
import { api } from '../lib/api';
import { useFileKey } from '../lib/useFileKey';

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export function initialsOf(name: string) {
  return (
    name
      .split(/\s+/)
      .map((p) => p[0])
      .filter(Boolean)
      .slice(0, 2)
      .join('')
      .toUpperCase() || '?'
  );
}

/** Stable colour for someone without a photo (white text passes 4.5:1 on every entry). */
export const avatarColor = (key: string) => CHANNEL_COLORS[hash(key) % CHANNEL_COLORS.length];

/**
 * Rounded-square avatar. Pass `online` to show presence: a green dot when active, a hollow
 * ring when away, and a small "z" when notifications are paused (DND).
 */
export function Avatar({
  name,
  url,
  id,
  size = 36,
  online,
  label,
}: {
  name: string;
  url?: string | null;
  id?: string;
  size?: number;
  online?: boolean;
  /** Accessible name; avatars are decorative unless given one. */
  label?: string;
}) {
  // Manual away and Do Not Disturb come from the commands feature.
  const p = useOptionalCommands()?.presence(id ?? '', !!online);
  const active = p ? p.active : !!online;
  // Uploaded photos live behind auth (signed URLs, scale); external URLs pass through unchanged.
  useFileKey();
  const src = api.avatarSrc(url);
  const radius = size >= 72 ? 12 : size >= 32 ? 8 : size >= 24 ? 6 : 5;
  const dot = size >= 32 ? 12 : size >= 24 ? 10 : 8;
  return (
    <span
      className="avatar"
      style={{ width: size, height: size, fontSize: Math.round(size * (size <= 24 ? 0.45 : 0.39)), borderRadius: radius, ['--dot' as string]: `${dot}px` }}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {src ? (
        <img src={src} alt="" style={{ borderRadius: radius }} />
      ) : (
        <span className="avatar-fallback" style={{ background: avatarColor(id ?? name), borderRadius: radius }}>
          {initialsOf(name)}
        </span>
      )}
      {online !== undefined && !p?.bot && <span className={`presence ${active ? 'on' : 'off'} ${p?.dnd ? 'dnd' : ''}`} title={p?.label ?? (online ? 'Active' : 'Away')} />}
      {online !== undefined && p?.dnd && (
        <span className="presence-dnd" aria-hidden>
          z
        </span>
      )}
    </span>
  );
}
