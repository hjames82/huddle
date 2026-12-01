import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mergeSettings, DEFAULT_WORKSPACE_SETTINGS, senderAllowed, type ChannelEmail } from '@huddle/shared';
import { one, q } from '../../db';
import { storage } from '../storage';
import { uploadCapMb } from '../platform';
import { mailRuntime } from '../runtimeConfig';
import { hit } from '../ratelimit';
import { botPost, defuseTokens, type BotAttachment } from './post';
import { htmlToText, truncate } from './text';
import { dataioConfig, emailInAvailable } from './core';

/**
 * Email into channels.
 *
 * Each channel can get an address <channel>.<token>@INBOUND_EMAIL_DOMAIN. Mail for that domain is
 * received by Brevo (Inbound Parsing, MX records on a subdomain) or anything that can POST JSON or
 * raw MIME, at /api/inbound/email/<INBOUND_EMAIL_SECRET>. Each email becomes a message from the
 * "Email" bot showing the sender and subject. Text is preferred over HTML; HTML is reduced to plain
 * text (never rendered), and mention/@channel tokens are defused. Attachments follow the workspace's
 * upload rules. A channel can be limited to sender domains.
 */

export interface InboundAttachment {
  filename: string;
  contentType: string;
  /** Raw bytes, or a fetcher (Brevo hands out download tokens). */
  data?: Buffer;
  fetch?: () => Promise<Buffer | null>;
  size?: number;
}

export interface InboundEmail {
  from: { name: string; address: string };
  to: string[];
  subject: string;
  text: string;
  html: string;
  attachments: InboundAttachment[];
  /** Spam score where the provider gives one. */
  spamScore?: number | null;
}

export type InboundResult = { to: string; status: 'posted' | 'rejected'; reason?: string; messageId?: string };

/** Blocked even when uploads are allowed: things that run when opened. */
const BLOCKED_EXT = /\.(exe|msi|bat|cmd|com|scr|pif|vbs|vbe|js|jse|wsf|wsh|ps1|jar|apk|app|dmg|lnk|hta|cpl|reg|iso|img)$/i;
const MAX_ATTACHMENTS = 10;

export function secretMatches(given: string) {
  const want = dataioConfig.inboundSecret;
  if (!emailInAvailable() || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function newEmailToken() {
  // 10 base32-ish characters: ~50 bits, unguessable enough for an address with a sender allow-list option.
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  return [...randomBytes(10)].map((b) => alphabet[b % alphabet.length]).join('');
}

const localName = (name: string) => name.replace(/[^a-z0-9-]/gi, '').toLowerCase().slice(0, 30) || 'channel';
export function channelAddress(channelName: string, token: string) {
  return emailInAvailable() ? `${localName(channelName)}.${token}@${dataioConfig.inboundDomain}` : null;
}

export function toChannelEmail(r: any, channelName: string): ChannelEmail {
  return {
    channelId: r.channel_id,
    address: channelAddress(channelName, r.token),
    enabled: r.enabled,
    allowedDomains: r.allowed_domains ?? [],
    createdAt: r.created_at,
    lastReceivedAt: r.last_received_at,
  };
}

/** "Name <a@b>" / "a@b" → parts. */
export function parseAddress(s: string): { name: string; address: string } {
  const v = decodeHeader(s ?? '').trim();
  const m = /^(.*?)<([^<>\s]+@[^<>\s]+)>\s*$/.exec(v);
  if (m) return { name: m[1].trim().replace(/^"|"$/g, ''), address: m[2].toLowerCase() };
  const bare = /([^\s<>,;"]+@[^\s<>,;"]+)/.exec(v);
  return { name: '', address: (bare?.[1] ?? '').toLowerCase() };
}

/** Token = the part after the last "." of the local part, on our inbound domain. */
function tokenFor(address: string): string | null {
  const a = address.trim().toLowerCase();
  const at = a.lastIndexOf('@');
  if (at < 1 || a.slice(at + 1) !== dataioConfig.inboundDomain) return null;
  const local = a.slice(0, at).split('+')[0];
  const tok = local.slice(local.lastIndexOf('.') + 1);
  return /^[a-z0-9]{6,32}$/.test(tok) ? tok : null;
}

// ---------------------------------------------------------------- MIME

/** RFC 2047 encoded words in headers (=?utf-8?B?…?= / =?iso-8859-1?Q?…?=). */
export function decodeHeader(v: string): string {
  return v.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=(\s+(?==\?))?/gi, (_a, cs: string, enc: string, data: string) => {
    const bytes = enc.toLowerCase() === 'b' ? Buffer.from(data, 'base64') : qpDecode(data.replace(/_/g, ' '));
    return decodeCharset(bytes, cs);
  });
}

function decodeCharset(b: Buffer, cs = 'utf-8') {
  try {
    return new TextDecoder(cs.trim().toLowerCase()).decode(b);
  } catch {
    return b.toString('utf8');
  }
}

function qpDecode(s: string): Buffer {
  const out: number[] = [];
  const src = s.replace(/=\r?\n/g, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '=' && /^[0-9a-f]{2}$/i.test(src.slice(i + 1, i + 3))) {
      out.push(parseInt(src.slice(i + 1, i + 3), 16));
      i += 2;
    } else out.push(...Buffer.from(c, 'utf8'));
  }
  return Buffer.from(out);
}

interface Part {
  headers: Map<string, string>;
  body: Buffer;
}

function splitHeaders(raw: Buffer): Part {
  const s = raw.toString('latin1');
  const m = /\r?\n\r?\n/.exec(s);
  const headEnd = m ? m.index : s.length;
  const bodyStart = m ? m.index + m[0].length : s.length;
  const headers = new Map<string, string>();
  const lines = s.slice(0, headEnd).replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/);
  for (const l of lines) {
    const i = l.indexOf(':');
    if (i > 0) {
      const k = l.slice(0, i).trim().toLowerCase();
      if (!headers.has(k)) headers.set(k, Buffer.from(l.slice(i + 1).trim(), 'latin1').toString('utf8'));
    }
  }
  return { headers, body: raw.subarray(Buffer.byteLength(s.slice(0, bodyStart), 'latin1')) };
}

function param(header: string, name: string) {
  const m = new RegExp(`${name}\\*?=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i').exec(header);
  if (!m) return null;
  const v = m[1] ?? m[2];
  const ext = /^([\w-]+)''(.*)$/.exec(v); // RFC 2231
  return ext ? decodeURIComponent(ext[2]) : decodeHeader(v);
}

function decodeBody(p: Part): Buffer {
  const enc = (p.headers.get('content-transfer-encoding') ?? '').toLowerCase();
  if (enc === 'base64') return Buffer.from(p.body.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (enc === 'quoted-printable') return qpDecode(p.body.toString('latin1'));
  return p.body;
}

/** A small MIME parser: nested multiparts, base64/quoted-printable, charsets, attachments. */
export function parseMime(raw: Buffer): InboundEmail {
  const top = splitHeaders(raw);
  const out: InboundEmail = {
    from: parseAddress(top.headers.get('from') ?? ''),
    to: [...(top.headers.get('to') ?? '').split(','), ...(top.headers.get('cc') ?? '').split(','), top.headers.get('delivered-to') ?? '', top.headers.get('x-original-to') ?? '']
      .map((a) => parseAddress(a).address)
      .filter(Boolean),
    subject: decodeHeader(top.headers.get('subject') ?? ''),
    text: '',
    html: '',
    attachments: [],
  };
  const walk = (p: Part, depth: number) => {
    if (depth > 8) return;
    const type = (p.headers.get('content-type') ?? 'text/plain').toLowerCase();
    const disp = p.headers.get('content-disposition') ?? '';
    if (type.startsWith('multipart/')) {
      const boundary = param(p.headers.get('content-type') ?? '', 'boundary');
      if (!boundary) return;
      const body = p.body.toString('latin1');
      const parts = body.split(new RegExp(`\\r?\\n?--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?[ \\t]*\\r?\\n?`));
      for (const chunk of parts.slice(1, 200)) {
        if (!chunk.trim()) continue;
        walk(splitHeaders(Buffer.from(chunk, 'latin1')), depth + 1);
      }
      return;
    }
    const filename = param(disp, 'filename') ?? param(p.headers.get('content-type') ?? '', 'name');
    const charset = param(p.headers.get('content-type') ?? '', 'charset') ?? 'utf-8';
    if (filename || /^attachment/i.test(disp) || (!type.startsWith('text/') && !type.startsWith('message/'))) {
      const data = decodeBody(p);
      out.attachments.push({ filename: filename || 'attachment', contentType: type.split(';')[0].trim(), data, size: data.length });
      return;
    }
    if (type.startsWith('text/html') && !out.html) out.html = decodeCharset(decodeBody(p), charset);
    else if (type.startsWith('text/plain') && !out.text) out.text = decodeCharset(decodeBody(p), charset);
  };
  walk(top, 0);
  return out;
}

// ---------------------------------------------------------------- webhook payloads

/** Brevo Inbound Parsing webhook: { items: [{ From, To, Subject, RawTextBody, RawHtmlBody, ExtractedMarkdownMessage, Attachments }] }. */
function fromBrevo(item: any): InboundEmail {
  const addr = (a: any) => ({ name: String(a?.Name ?? ''), address: String(a?.Address ?? '').toLowerCase() });
  const key = mailRuntime().brevoApiKey.value;
  const base = (process.env.BREVO_INBOUND_ATTACHMENTS_URL || 'https://api.brevo.com/v3/inbound/attachments').replace(/\/$/, '');
  return {
    from: addr(item.From),
    to: [...(Array.isArray(item.To) ? item.To : []), ...(Array.isArray(item.Cc) ? item.Cc : [])].map((a: any) => addr(a).address).filter(Boolean),
    subject: String(item.Subject ?? ''),
    text: String(item.RawTextBody ?? item.ExtractedMarkdownMessage ?? ''),
    html: String(item.RawHtmlBody ?? ''),
    spamScore: typeof item.SpamScore === 'number' ? item.SpamScore : null,
    attachments: (Array.isArray(item.Attachments) ? item.Attachments : []).map((a: any) => ({
      filename: String(a?.Name ?? 'attachment'),
      contentType: String(a?.ContentType ?? 'application/octet-stream'),
      size: Number(a?.ContentLength ?? 0) || undefined,
      // Brevo keeps attachments; they're downloaded with the account's API key (a fixed host, not user input).
      fetch:
        key && typeof a?.DownloadToken === 'string' && /^[\w.-]+$/.test(a.DownloadToken)
          ? async () => {
              const r = await fetch(`${base}/${encodeURIComponent(a.DownloadToken)}`, { headers: { 'api-key': key }, signal: AbortSignal.timeout(20_000) });
              return r.ok ? Buffer.from(await r.arrayBuffer()) : null;
            }
          : undefined,
    })),
  };
}

/** Generic JSON: { from, to, subject, text, html, attachments: [{ filename, contentType, content (base64) }] } or { raw: "<MIME>" }. */
function fromGeneric(b: any): InboundEmail {
  if (typeof b.raw === 'string') return parseMime(Buffer.from(b.raw, 'utf8'));
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(',') : []);
  return {
    from: typeof b.from === 'object' && b.from ? { name: String(b.from.name ?? ''), address: String(b.from.address ?? b.from.email ?? '').toLowerCase() } : parseAddress(String(b.from ?? '')),
    to: [...list(b.to), ...list(b.cc), ...list(b.recipient)].map((a) => parseAddress(a).address).filter(Boolean),
    subject: String(b.subject ?? ''),
    text: String(b.text ?? b.plain ?? ''),
    html: String(b.html ?? ''),
    attachments: (Array.isArray(b.attachments) ? b.attachments : []).map((a: any) => {
      const data = typeof a?.content === 'string' ? Buffer.from(a.content, 'base64') : undefined;
      return { filename: String(a?.filename ?? a?.name ?? 'attachment'), contentType: String(a?.contentType ?? a?.type ?? 'application/octet-stream'), data, size: data?.length };
    }),
  };
}

/** Turn whatever arrived into emails. */
export function parseInbound(contentType: string, body: unknown): InboundEmail[] {
  if (Buffer.isBuffer(body) || typeof body === 'string') return [parseMime(Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8'))];
  const b = body as any;
  if (!b || typeof b !== 'object') return [];
  if (Array.isArray(b.items)) return b.items.slice(0, 50).map(fromBrevo);
  if (Array.isArray(b)) return b.slice(0, 50).map(fromGeneric);
  return [fromGeneric(b)];
}

// ---------------------------------------------------------------- delivery

function messageBody(mail: InboundEmail) {
  const text = mail.text.trim() ? mail.text.replace(/\r\n?/g, '\n') : htmlToText(mail.html);
  const sender = mail.from.name ? `${mail.from.name} (${mail.from.address})` : mail.from.address;
  const subject = truncate(mail.subject || '(no subject)', 250);
  const parts = [`📧 *${defuseTokens(subject).replace(/\*/g, '')}*`, `From ${defuseTokens(sender)}`, '', defuseTokens(text.trim()).slice(0, 38_000)];
  return parts.join('\n').trim();
}

/** Deliver one email to every Broken channel address it was sent to. */
export async function deliverInbound(mail: InboundEmail): Promise<InboundResult[]> {
  const results: InboundResult[] = [];
  const tokens = [...new Set(mail.to.map(tokenFor).filter((t): t is string => !!t))].slice(0, 5);
  if (!tokens.length) return [{ to: mail.to.join(', '), status: 'rejected', reason: 'no_channel_address' }];
  for (const token of tokens) {
    const row = await one(
      `SELECT e.*, c.name AS channel_name, c.is_archived, w.settings, w.suspended_at FROM dataio_channel_emails e
       JOIN channels c ON c.id = e.channel_id AND c.workspace_id = e.workspace_id
       JOIN workspaces w ON w.id = e.workspace_id WHERE e.token=$1`,
      [token],
    );
    const to = `${token}@${dataioConfig.inboundDomain}`;
    if (!row) {
      results.push({ to, status: 'rejected', reason: 'unknown_address' });
      continue;
    }
    const settings = mergeSettings(DEFAULT_WORKSPACE_SETTINGS, row.settings);
    if (!settings.emailToChannels || !row.enabled || row.is_archived || row.suspended_at) {
      results.push({ to, status: 'rejected', reason: 'disabled' });
      continue;
    }
    if (!mail.from.address || !senderAllowed(mail.from.address, row.allowed_domains ?? [])) {
      results.push({ to, status: 'rejected', reason: 'sender_not_allowed' });
      continue;
    }
    if (typeof mail.spamScore === 'number' && mail.spamScore >= 5) {
      results.push({ to, status: 'rejected', reason: 'spam' });
      continue;
    }
    try {
      hit(`dataio:email:${row.channel_id}`, { max: 60, windowMs: 60 * 60_000 });
    } catch {
      results.push({ to, status: 'rejected', reason: 'rate_limited' });
      continue;
    }
    const files: BotAttachment[] = [];
    const skipped: string[] = [];
    if (mail.attachments.length) {
      const maxBytes = Math.min(settings.maxFileSizeMb, uploadCapMb()) * 1024 * 1024;
      for (const a of mail.attachments.slice(0, MAX_ATTACHMENTS)) {
        const name = a.filename.replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 200) || 'attachment';
        if (!settings.features.fileUploads || BLOCKED_EXT.test(name) || (a.size && a.size > maxBytes)) {
          skipped.push(name);
          continue;
        }
        const data = a.data ?? (a.fetch ? await a.fetch().catch(() => null) : null);
        if (!data || !data.length || data.length > maxBytes) {
          skipped.push(name);
          continue;
        }
        files.push({ filename: name, mimeType: /^[\w.+-]+\/[\w.+-]+$/.test(a.contentType) ? a.contentType : 'application/octet-stream', size: data.length, storageKey: await storage.put(row.workspace_id, data) });
      }
      skipped.push(...mail.attachments.slice(MAX_ATTACHMENTS).map((a) => a.filename));
    }
    let body = messageBody(mail);
    if (skipped.length) body += `\n\n_${skipped.length} attachment${skipped.length === 1 ? ' was' : 's were'} not added (${defuseTokens(skipped.slice(0, 5).join(', '))}): not allowed here or too large._`;
    const m = await botPost(row.workspace_id, row.channel_id, 'email', body, files);
    await q(`UPDATE dataio_channel_emails SET last_received_at=now() WHERE channel_id=$1`, [row.channel_id]);
    results.push({ to, status: 'posted', messageId: m.id });
  }
  return results;
}
