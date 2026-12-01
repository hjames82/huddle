import type { Mail } from '../mailer';

/** Escape text for HTML email bodies. Every dynamic value goes through this. */
export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export interface EmailContent {
  to: string;
  subject: string;
  /** Short heading at the top. */
  heading: string;
  /** Plain-text paragraphs (escaped for HTML). */
  paragraphs: string[];
  button?: { label: string; url: string };
  /** signin: a one-time code shown large above the button. */
  code?: { label: string; value: string };
  /** signin: a second, smaller link after the button (e.g. open in the app). */
  secondary?: { label: string; url: string };
  /** Small print under the button. */
  footer?: string;
}

/**
 * One simple, neutral layout for every email: a heading, a few paragraphs, one button,
 * and the link spelled out for clients that block buttons. Inline styles only.
 */
export function render(c: EmailContent): Mail {
  const text = [
    c.heading,
    '',
    ...c.paragraphs.flatMap((p) => [p, '']),
    ...(c.code ? [`${c.code.label}: ${c.code.value}`, ''] : []),
    ...(c.button ? [`${c.button.label}: ${c.button.url}`, ''] : []),
    ...(c.secondary ? [`${c.secondary.label}: ${c.secondary.url}`, ''] : []),
    ...(c.footer ? [c.footer, ''] : []),
    '— Broken',
  ].join('\n');

  const p = (t: string) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.55;color:#2b2f36">${esc(t)}</p>`;
  const button = c.button
    ? `<p style="margin:24px 0"><a href="${esc(c.button.url)}" style="display:inline-block;background:#3b5bdb;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:8px">${esc(c.button.label)}</a></p>
       <p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#6b7280">Or paste this link into your browser:<br><a href="${esc(c.button.url)}" style="color:#3b5bdb;word-break:break-all">${esc(c.button.url)}</a></p>`
    : '';
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f4f5f7">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;padding:32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<tr><td>
<div style="font-weight:800;font-size:18px;color:#3b5bdb;margin-bottom:24px">Broken</div>
<h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#111827">${esc(c.heading)}</h1>
${c.paragraphs.map(p).join('\n')}
${c.code ? `<p style="margin:8px 0 4px;font-size:13px;color:#6b7280">${esc(c.code.label)}</p><p style="margin:0 0 8px;font-size:30px;letter-spacing:6px;font-weight:700;font-family:ui-monospace,Menlo,Consolas,monospace;color:#111827">${esc(c.code.value)}</p>` : ''}
${button}
${c.secondary ? `<p style="margin:0 0 16px;font-size:14px"><a href="${esc(c.secondary.url)}" style="color:#3b5bdb">${esc(c.secondary.label)}</a></p>` : ''}
${c.footer ? `<p style="margin:24px 0 0;font-size:12px;line-height:1.5;color:#9ca3af">${esc(c.footer)}</p>` : ''}
</td></tr></table>
</td></tr></table>
</body></html>`;
  return { to: c.to, subject: c.subject, text, html };
}
