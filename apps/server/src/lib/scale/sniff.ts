/**
 * scale: content type from the first bytes of an upload. The client's Content-Type is only
 * trusted for types that are never rendered inline; anything that claims to be an image, video,
 * audio or PDF must look like one, or it is stored as application/octet-stream (downloads only).
 */
const startsWith = (b: Buffer, sig: number[], at = 0) => b.length >= at + sig.length && sig.every((x, i) => b[at + i] === x);
const ascii = (b: Buffer, at: number, s: string) => b.length >= at + s.length && b.toString('latin1', at, at + s.length) === s;

export function sniffMime(head: Buffer): string | null {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (ascii(head, 0, 'GIF87a') || ascii(head, 0, 'GIF89a')) return 'image/gif';
  if (ascii(head, 0, 'RIFF') && ascii(head, 8, 'WEBP')) return 'image/webp';
  if (ascii(head, 0, 'RIFF') && ascii(head, 8, 'WAVE')) return 'audio/wav';
  if (ascii(head, 0, '%PDF-')) return 'application/pdf';
  if (startsWith(head, [0x1a, 0x45, 0xdf, 0xa3])) return 'video/webm'; // Matroska/WebM (audio-only WebM too)
  if (ascii(head, 4, 'ftyp')) {
    const brand = head.toString('latin1', 8, 12);
    if (/^(M4A |M4B )/.test(brand)) return 'audio/mp4';
    if (brand === 'qt  ') return 'video/quicktime';
    return 'video/mp4';
  }
  if (ascii(head, 0, 'OggS')) return 'audio/ogg';
  if (ascii(head, 0, 'ID3') || startsWith(head, [0xff, 0xfb]) || startsWith(head, [0xff, 0xf3]) || startsWith(head, [0xff, 0xf2])) return 'audio/mpeg';
  if (startsWith(head, [0xff, 0xf1]) || startsWith(head, [0xff, 0xf9])) return 'audio/aac';
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04])) return 'application/zip';
  return null;
}

/** Types a browser would render (and so must match the bytes). */
const RENDERED = /^(image|video|audio)\//i;

const ZIP_BASED = /^application\/(zip|x-zip-compressed|vnd\.openxmlformats-officedocument\..+|vnd\.oasis\.opendocument\..+|epub\+zip|java-archive)$/i;

/**
 * The type to store: the sniffed type for media/PDF, the client's for other files when the
 * bytes don't contradict it, application/octet-stream otherwise.
 */
export function effectiveMime(declared: string | undefined, filename: string, head: Buffer): string {
  const claimed = (declared || '').toLowerCase().split(';')[0].trim();
  const sniffed = sniffMime(head);
  if (sniffed && sniffed !== 'application/zip') {
    // Matroska/MP4 containers hold audio or video; keep the client's audio/* when it says so.
    if (sniffed === 'video/webm' && claimed === 'audio/webm') return claimed;
    if (sniffed === 'video/mp4' && /^audio\/(mp4|x-m4a|aac)$/.test(claimed)) return claimed;
    return sniffed;
  }
  if (sniffed === 'application/zip') return ZIP_BASED.test(claimed) ? claimed : 'application/zip';
  if (!claimed || RENDERED.test(claimed) || claimed === 'application/pdf') {
    // Claimed to be media but isn't: never render it. Text by extension stays text.
    if (/\.(txt|md|markdown|csv|log)$/i.test(filename) && looksLikeText(head)) return /\.(md|markdown)$/i.test(filename) ? 'text/markdown' : 'text/plain';
    return 'application/octet-stream';
  }
  if (/^[\w.+-]+\/[\w.+-]+$/.test(claimed)) return claimed;
  return 'application/octet-stream';
}

function looksLikeText(head: Buffer) {
  for (const b of head.subarray(0, 1024)) if (b === 0) return false;
  return true;
}
