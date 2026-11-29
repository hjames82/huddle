import nodemailer from 'nodemailer';
import { config } from '../config';
import { mailRuntime, onRuntimeConfigChange } from './runtimeConfig';

/**
 * Outgoing email, picked from the runtime configuration (Platform console → Integrations, else .env):
 *   Brevo key set → Brevo's transactional email API (HTTPS, works on DigitalOcean);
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
      }).catch((e: any) => {
        throw new Error(`Could not reach Brevo (${e?.cause?.code ?? e?.name ?? 'network error'})`);
      });
      if (!res.ok) {
        // Brevo returns {code, message}; never include the API key in errors.
        const body = await res.text().catch(() => '');
        throw new Error(`Brevo rejected the email (HTTP ${res.status}): ${body.slice(0, 300)}`);
      }
    },
  };
}

/** The mailer for the current runtime configuration (console settings first, then .env). */
export function mailerFromConfig(): Mailer {
  const m = mailRuntime();
  if (m.active === 'brevo') return brevoMailer(m.brevoApiKey.value, m.from.value, config.brevoApiUrl);
  if (m.active === 'smtp') return smtpMailer(m.smtpUrl.value, m.from.value);
  return consoleMailer;
}

/**
 * Hot reload: the mailer is rebuilt whenever the email settings change (on this instance right
 * away, on others via runtime config sync). No restart needed.
 */
let built: { sig: string; mailer: Mailer } | null = null;
function runtimeMailer(): Mailer {
  const m = mailRuntime();
  const sig = JSON.stringify([m.active, m.brevoApiKey.value, m.smtpUrl.value, m.from.value, config.brevoApiUrl]);
  if (built?.sig !== sig) built = { sig, mailer: mailerFromConfig() };
  return built.mailer;
}
onRuntimeConfigChange(() => {
  built = null;
});

/** Tests (and tools) can replace delivery; null goes back to the configured mailer. */
let override: Mailer | null = null;
export function setMailer(m: Mailer | null) {
  override = m;
}
const current = () => override ?? runtimeMailer();

export function sendMail(mail: Mail): Promise<void> {
  return current().send(mail);
}

/** Send without making the caller wait or fail on delivery problems (they're logged). */
export function deliver(mail: Mail): void {
  try {
    current()
      .send(mail)
      .catch((e) => console.error(`[mail] could not send "${mail.subject}" to ${mail.to}:`, e?.message ?? e));
  } catch (e: any) {
    console.error(`[mail] could not send "${mail.subject}" to ${mail.to}:`, e?.message ?? e);
  }
}
