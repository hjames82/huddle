import nodemailer from 'nodemailer';
import { config } from '../config';

/**
 * Outgoing email, picked from configuration:
 *   BREVO_API_KEY set → Brevo's transactional email API (HTTPS, works on DigitalOcean);
 *   else SMTP_URL set → SMTP (Mailpit locally, or any provider);
 *   else → printed to the log, so local development never fails.
 */
export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

export const consoleMailer: Mailer = {
  async send(mail) {
    console.log(`[mail] to=${mail.to} subject=${JSON.stringify(mail.subject)}\n${mail.text}`);
  },
};

/** SMTP via nodemailer. `url` like smtp://user:pass@host:587 or smtps://user:pass@host:465. */
export function smtpMailer(url: string, from: string): Mailer {
  const transport = nodemailer.createTransport(url);
  return {
    async send(mail) {
      await transport.sendMail({ from, to: mail.to, subject: mail.subject, text: mail.text, html: mail.html });
    },
  };
}

/** Parse `Name <email@x>` or a bare address. */
export function parseFrom(from: string): { name?: string; email: string } {
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(from);
  if (m) return m[1] ? { name: m[1].replace(/^"|"$/g, ''), email: m[2].trim() } : { email: m[2].trim() };
  return { email: from.trim() };
}

/** Brevo (formerly Sendinblue) transactional email API. */
export function brevoMailer(apiKey: string, from: string, url = config.brevoApiUrl, fetchImpl: typeof fetch = fetch): Mailer {
  const sender = parseFrom(from);
  return {
    async send(mail) {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'api-key': apiKey, accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          sender,
          to: [{ email: mail.to }],
          subject: mail.subject,
          textContent: mail.text,
          ...(mail.html ? { htmlContent: mail.html } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        // Brevo returns {code, message}; never include the API key in errors.
        const body = await res.text().catch(() => '');
        throw new Error(`Brevo rejected the email (HTTP ${res.status}): ${body.slice(0, 300)}`);
      }
    },
  };
}

export function mailerFromConfig(): Mailer {
  if (config.brevoApiKey) return brevoMailer(config.brevoApiKey, config.mailFrom);
  if (config.smtpUrl) return smtpMailer(config.smtpUrl, config.mailFrom);
  return consoleMailer;
}

let current: Mailer = mailerFromConfig();
export function setMailer(m: Mailer) {
  current = m;
}
export function sendMail(mail: Mail): Promise<void> {
  return current.send(mail);
}

/** Send without making the caller wait or fail on delivery problems (they're logged). */
export function deliver(mail: Mail): void {
  try {
    current.send(mail).catch((e) => console.error(`[mail] could not send "${mail.subject}" to ${mail.to}:`, e?.message ?? e));
  } catch (e: any) {
    console.error(`[mail] could not send "${mail.subject}" to ${mail.to}:`, e?.message ?? e);
  }
}
