import nodemailer from 'nodemailer';
import { config } from '../config';

/**
 * Outgoing email. With SMTP_URL set, mail goes out over SMTP (Mailpit locally, or any
 * provider in production); otherwise emails are printed to the log so local development
 * never fails.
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

let current: Mailer = config.smtpUrl ? smtpMailer(config.smtpUrl, config.mailFrom) : consoleMailer;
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
