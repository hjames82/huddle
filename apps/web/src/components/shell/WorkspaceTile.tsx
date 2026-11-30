import { api } from '../../lib/api';

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((p) => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase() || '?';

/** A workspace's icon: its uploaded picture, or initials on the look's accent (rounded square). */
export function WorkspaceTile({ name, iconUrl, size = 30 }: { name: string; iconUrl?: string | null; size?: number }) {
  const src = iconUrl ? api.avatarSrc(iconUrl) : null;
  return (
    <span className="ws-tile" style={{ width: size, height: size, borderRadius: Math.round(size * 0.3), fontSize: Math.round(size * 0.4) }} aria-hidden>
      {src ? <img src={src} alt="" /> : initials(name)}
    </span>
  );
}
