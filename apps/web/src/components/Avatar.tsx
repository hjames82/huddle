import { api, tokenStore } from '../lib/api';

const COLORS = ['#4f46e5', '#0891b2', '#059669', '#d97706', '#dc2626', '#7c3aed', '#db2777', '#2563eb'];

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export function Avatar({
  name,
  url,
  id,
  size = 36,
  online,
}: {
  name: string;
  url?: string | null;
  id?: string;
  size?: number;
  online?: boolean;
}) {
  // Uploaded photos live behind auth; external URLs pass through unchanged.
  const src = api.avatarSrc(url, tokenStore.get());
  const initials = name
    .split(/\s+/)
    .map((p) => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.4 }}>
      {src ? (
        <img src={src} alt="" />
      ) : (
        <span className="avatar-fallback" style={{ background: COLORS[hash(id ?? name) % COLORS.length] }}>
          {initials || '?'}
        </span>
      )}
      {online !== undefined && <span className={`presence ${online ? 'on' : 'off'}`} aria-label={online ? 'online' : 'away'} />}
    </span>
  );
}
