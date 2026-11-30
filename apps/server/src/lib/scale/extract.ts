import { one, q } from '../../db';
import { storage } from '../storage';

/**
 * scale (P1-3): text inside attachments, for search. A trigger (migration 011) queues every new
 * PDF / DOCX / TXT / Markdown attachment in `attachment_texts`; this job extracts the text in the
 * background with pure-JS parsers (unpdf for PDF, mammoth for DOCX), within size, page, length
 * and time limits. Search then matches `attachment_texts` with the attachment's own visibility.
 * Several instances can run it at once (FOR UPDATE SKIP LOCKED).
 */
export const EXTRACT_LIMITS = {
  /** Larger files are skipped. */
  maxBytes: Number(process.env.FILE_TEXT_MAX_MB || 25) * 1024 * 1024,
  /** PDF pages read. */
  maxPages: 300,
  /** Characters kept. */
  maxChars: 500_000,
  /** Per file. */
  timeoutMs: Number(process.env.FILE_TEXT_TIMEOUT_MS || 30_000),
  batch: 5,
  maxAttempts: 3,
};

export type TextKind = 'pdf' | 'docx' | 'text';

export function textKind(mime: string, filename: string): TextKind | null {
  const f = filename.toLowerCase();
  if (mime === 'application/pdf' || f.endsWith('.pdf')) return 'pdf';
  if (mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || f.endsWith('.docx')) return 'docx';
  if (/^text\/(plain|markdown|x-markdown)$/.test(mime) || /\.(txt|md|markdown)$/.test(f)) return 'text';
  return null;
}

const clean = (s: string) =>
  s
    .replace(/\u0000/g, '')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, EXTRACT_LIMITS.maxChars);

/** Extract plain text from a file's bytes. Throws on unreadable files. */
export async function extractText(kind: TextKind, buf: Buffer): Promise<string> {
  if (kind === 'text') {
    if (buf.subarray(0, 1024).includes(0)) throw new Error('not a text file');
    return clean(buf.toString('utf8'));
  }
  if (kind === 'docx') {
    const mammoth = (await import('mammoth')).default;
    const r = await mammoth.extractRawText({ buffer: buf });
    return clean(r.value);
  }
  const { getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buf), { isEvalSupported: false, disableFontFace: true } as any);
  try {
    const parts: string[] = [];
    let chars = 0;
    for (let i = 1; i <= Math.min(pdf.numPages, EXTRACT_LIMITS.maxPages) && chars < EXTRACT_LIMITS.maxChars; i++) {
      const page = await pdf.getPage(i);
      const tc = await page.getTextContent();
      const text = tc.items.map((it: any) => ('str' in it ? it.str + (it.hasEOL ? '\n' : ' ') : '')).join('');
      parts.push(text);
      chars += text.length;
      page.cleanup();
    }
    return clean(parts.join('\n'));
  } finally {
    await (pdf as any).destroy?.().catch?.(() => {});
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`took longer than ${Math.round(ms / 1000)}s`)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

/** One pass of the job: extract up to `batch` queued files. Returns how many were processed. */
export async function runTextExtraction(): Promise<number> {
  let done = 0;
  for (let i = 0; i < EXTRACT_LIMITS.batch; i++) {
    // Claim one row (attempts++ first, so a crash mid-file doesn't retry it forever).
    const job = await one(
      `UPDATE attachment_texts SET attempts = attempts + 1, updated_at = now()
       WHERE attachment_id = (SELECT attachment_id FROM attachment_texts WHERE status='pending' AND attempts < $1
                              ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING attachment_id, attempts`,
      [EXTRACT_LIMITS.maxAttempts],
    );
    if (!job) break;
    const a = await one(`SELECT id, filename, mime_type, size, storage_key FROM attachments WHERE id=$1`, [job.attachment_id]);
    if (!a) continue; // deleted meanwhile (the row cascades)
    const kind = textKind(a.mime_type, a.filename);
    if (!kind || a.size > EXTRACT_LIMITS.maxBytes) {
      await q(`UPDATE attachment_texts SET status='skipped', error=$2, updated_at=now() WHERE attachment_id=$1`, [a.id, kind ? 'too large' : 'unsupported type']);
      done++;
      continue;
    }
    try {
      const text = await withTimeout(
        storage.read(a.storage_key).then((buf) => extractText(kind, buf)),
        EXTRACT_LIMITS.timeoutMs,
      );
      await q(`UPDATE attachment_texts SET status='done', content=$2, error=NULL, updated_at=now() WHERE attachment_id=$1`, [a.id, text]);
    } catch (e: any) {
      const final = job.attempts >= EXTRACT_LIMITS.maxAttempts;
      await q(`UPDATE attachment_texts SET status=$3, error=$2, updated_at=now() WHERE attachment_id=$1`, [a.id, String(e?.message ?? e).slice(0, 300), final ? 'failed' : 'pending']);
    }
    done++;
  }
  return done;
}
