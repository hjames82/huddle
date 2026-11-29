import { fileKind } from '@huddle/shared';

/** Label and colour for a file-type tile ("PDF" on red, "XLS" on green…). */
export function fileBadge(filename: string, mimeType: string): { label: string; color: string } {
  const ext = (/\.([a-z0-9]{1,5})$/i.exec(filename)?.[1] ?? '').toLowerCase();
  const kind = fileKind(mimeType, filename);
  const label = (ext || kind).slice(0, 4).toUpperCase();
  if (kind === 'pdf') return { label: 'PDF', color: '#D93036' };
  if (kind === 'image') return { label, color: '#0E7C86' };
  if (/^(xlsx?|csv|numbers|ods)$/.test(ext)) return { label, color: '#1F7A5C' };
  if (/^(pptx?|key|odp)$/.test(ext)) return { label, color: '#C2410C' };
  if (/^(zip|gz|tgz|rar|7z|tar)$/.test(ext)) return { label, color: '#B45309' };
  if (/^(mp4|mov|webm|mp3|wav|m4a)$/.test(ext) || /^(audio|video)\//.test(mimeType)) return { label, color: '#A21CAF' };
  if (kind === 'doc') return { label, color: '#1D4ED8' };
  return { label: label || 'FILE', color: '#475569' };
}
