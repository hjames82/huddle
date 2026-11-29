/**
 * Notification settings from the environment. Everything has a working default so a local
 * install notifies out of the box; see DEPLOY.md → "Notifications" for production setup.
 */
import { emailConfigured } from '../runtimeConfig';

const env = process.env;

export const notifyConfig = {
  /** Expo push service (mobile). No credentials needed; EXPO_ACCESS_TOKEN only if you enabled push security. */
  expoPushUrl: env.EXPO_PUSH_URL || 'https://exp.host/--/api/v2/push/send',
  expoReceiptsUrl: env.EXPO_RECEIPTS_URL || 'https://exp.host/--/api/v2/push/getReceipts',
  expoAccessToken: env.EXPO_ACCESS_TOKEN || null,
  /** Set PUSH_DISABLED=1 to never contact push services (e.g. air-gapped installs). */
  pushDisabled: env.PUSH_DISABLED === '1' || env.PUSH_DISABLED === 'true',
  /** Web push VAPID keys. When unset, a key pair is generated on first use and stored in the database. */
  vapidPublicKey: env.VAPID_PUBLIC_KEY || null,
  vapidPrivateKey: env.VAPID_PRIVATE_KEY || null,
  /** Contact for push services: a mailto: or https: URL. */
  vapidSubject: env.VAPID_SUBJECT || null,
  /** Extra browser push service hosts to allow (comma-separated), beyond the well-known ones. */
  webPushExtraHosts: (env.WEB_PUSH_ALLOWED_HOSTS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  /** Emails are really sent only when delivery is configured (runtime config, same as lib/mailer.ts); otherwise they're logged. */
  get emailConfigured() {
    return emailConfigured();
  },
};
