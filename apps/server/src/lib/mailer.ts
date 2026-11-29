/**
 * Outgoing email. Phase 2 owns the real implementation (SMTP via SMTP_URL);
 * until configured, emails are logged so local development never fails.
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

let current: Mailer = consoleMailer;
export function setMailer(m: Mailer) {
  current = m;
}
export function sendMail(mail: Mail): Promise<void> {
  return current.send(mail);
}
