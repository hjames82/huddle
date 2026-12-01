import pg from 'pg';
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_PLATFORM_POLICIES,
  GIF_RATINGS,
  SIGN_IN_METHODS,
  type SignInMethod,
  type EmailProvider,
  type GifRating,
  type PlatformPolicies,
  type ValueSource,
} from '@huddle/shared';
import { config } from '../config';
import { q, type Queryable } from '../db';
import { clearPlatformSecret, loadPlatformSecrets, setPlatformSecret } from './secrets';

/**
 * Runtime configuration: values set in the platform console (database) win over the .env, so
 * existing installs keep working and nothing needs a restart.
 *
 * Everything is held in memory and read synchronously. It is reloaded right after a change on
 * this instance, and other instances hear about it through Postgres LISTEN/NOTIFY (with a 30s
 * poll as a safety net, e.g. if the listening connection drops).
 */

export const SECRET_KEYS = ['email.brevoApiKey', 'email.smtpUrl', 'giphy.apiKey', 'google.clientSecret', 'apple.privateKey', 'livekit.apiSecret', 'storage.secretAccessKey', 'apns.privateKey'] as const;
export type SecretKey = (typeof SECRET_KEYS)[number];

export interface SettingValues {
  'email.provider': EmailProvider;
  'email.from': string;
  'giphy.enabled': boolean;
  'giphy.defaultRating': GifRating;
  'google.clientId': string;
  'apple.servicesId': string;
  'apple.teamId': string;
  'apple.keyId': string;
  'apple.bundleIds': string[];
  'ai.allowServerKey': boolean;
  // ios: direct APNs push (the .p8 key is in SECRET_KEYS)
  'apns.teamId': string;
  'apns.keyId': string;
  'apns.bundleId': string;
  // huddles: LiveKit (the API secret is in SECRET_KEYS)
  'livekit.url': string;
  'livekit.apiUrl': string;
  'livekit.apiKey': string;
  /** apps: apps built in one workspace may be installed in others (OAuth). */
  'apps.allowThirdParty': boolean;
  // scale: file storage (S3-compatible) and quotas; the secret access key is in SECRET_KEYS (see lib/scale/storageConfig.ts)
  'storage.driver': 'local' | 's3';
  'storage.endpoint': string;
  'storage.region': string;
  'storage.bucket': string;
  'storage.accessKeyId': string;
  'storage.prefix': string;
  'storage.forcePathStyle': boolean;
  'storage.presignedDownloads': boolean;
  'storage.defaultQuotaMb': number;
  /** comingsoon: the website shows Coming Soon to visitors (Platform → Overview → Website). Unset: COMING_SOON. */
  'site.comingSoon': boolean;
  policies: Partial<PlatformPolicies>;
}
export type SettingKey = keyof SettingValues;

const CHANNEL = 'huddle_runtime_config';
const POLL_MS = 30_000;
const instance = randomUUID();

let settings: Partial<SettingValues> = {};
let secrets = new Map<string, string>();
let loaded = false;
const listeners = new Set<() => void>();

/** Called after every reload (e.g. to rebuild the mailer). Returns an unsubscribe function. */
export function onRuntimeConfigChange(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function reloadRuntimeConfig(db?: Queryable) {
  const rows = await q<{ key: string; value: unknown }>(`SELECT key, value FROM platform_settings`, [], db);
  const next: Record<string, unknown> = {};
  for (const r of rows) next[r.key] = r.value;
  const nextSecrets = await loadPlatformSecrets(db);
  settings = next as Partial<SettingValues>;
  secrets = nextSecrets;
  loaded = true;
  for (const fn of listeners) {
    try {
      fn();
    } catch (e) {
      console.error('[runtime config] listener failed', e);
    }
  }
}

export const runtimeConfigLoaded = () => loaded;

async function changed() {
  await reloadRuntimeConfig();
  await q(`SELECT pg_notify($1, $2)`, [CHANNEL, instance]).catch(() => {});
}

/** Save non-secret settings (null removes the value, falling back to .env / defaults). */
export async function saveSettings(patch: { [K in SettingKey]?: SettingValues[K] | null }, by: string | null) {
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (v === null) await q(`DELETE FROM platform_settings WHERE key=$1`, [k]);
    else
      await q(
        `INSERT INTO platform_settings (key, value, updated_by, updated_at) VALUES ($1,$2::jsonb,$3,now())
         ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`,
        [k, JSON.stringify(v), by],
      );
  }
  await changed();
}

/** Save (string) or clear (null) secrets. */
export async function saveSecrets(patch: { [K in SecretKey]?: string | null }, by: string | null) {
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (v === null || v === '') await clearPlatformSecret(k);
    else await setPlatformSecret(k, v, by);
  }
  await changed();
}

/**
 * Keep this instance in sync with changes made on others. Returns a stop function.
 * Safe to call once per process; tests don't need it (changes on one instance apply immediately).
 */
export function startRuntimeConfigSync(): () => void {
  let client: pg.Client | null = null;
  let stopped = false;
  let retry: NodeJS.Timeout | undefined;
  const reload = () => reloadRuntimeConfig().catch((e) => console.error('[runtime config] reload failed', e?.message ?? e));
  const connect = async () => {
    if (stopped) return;
    const c = new pg.Client({ connectionString: config.databaseUrl });
    c.on('error', () => {
      c.end().catch(() => {});
      if (client === c) client = null;
      if (!stopped) retry = setTimeout(connect, 5000);
    });
    c.on('notification', (n) => {
      if (n.channel === CHANNEL && n.payload !== instance) reload();
    });
    try {
      await c.connect();
      await c.query(`LISTEN ${CHANNEL}`);
      client = c;
      reload(); // anything missed while disconnected
    } catch {
      c.end().catch(() => {});
      if (!stopped) retry = setTimeout(connect, 5000);
    }
  };
  connect();
  const poll = setInterval(reload, POLL_MS);
  poll.unref?.();
  return () => {
    stopped = true;
    clearInterval(poll);
    clearTimeout(retry);
    client?.end().catch(() => {});
  };
}

// ---------------------------------------------------------------- typed getters

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

function pick(dbValue: unknown, envValue: string | null | undefined): { value: string; source: ValueSource } {
  if (nonEmpty(dbValue)) return { value: dbValue, source: 'db' };
  if (nonEmpty(envValue)) return { value: envValue, source: 'env' };
  return { value: '', source: 'none' };
}

const secret = (k: SecretKey) => secrets.get(k);

export interface MailRuntime {
  /** What sendMail uses right now. */
  active: 'brevo' | 'smtp' | 'console';
  provider: EmailProvider | null;
  brevoApiKey: { value: string; source: ValueSource };
  smtpUrl: { value: string; source: ValueSource };
  from: { value: string; source: ValueSource };
}

export function mailRuntime(): MailRuntime {
  const brevoApiKey = pick(secret('email.brevoApiKey'), config.brevoApiKey);
  const smtpUrl = pick(secret('email.smtpUrl'), config.smtpUrl);
  const fromPick = pick(settings['email.from'], process.env.MAIL_FROM);
  const from = fromPick.source === 'none' ? { value: config.mailFrom, source: 'none' as ValueSource } : fromPick;
  const provider = (['brevo', 'smtp', 'off'] as const).find((p) => p === settings['email.provider']) ?? null;
  let active: MailRuntime['active'];
  if (provider === 'off') active = 'console';
  else if (provider === 'brevo') active = brevoApiKey.value ? 'brevo' : 'console';
  else if (provider === 'smtp') active = smtpUrl.value ? 'smtp' : 'console';
  // Automatic (the .env behaviour): a Brevo key wins, then SMTP, then the log.
  else active = brevoApiKey.value ? 'brevo' : smtpUrl.value ? 'smtp' : 'console';
  return { active, provider, brevoApiKey, smtpUrl, from };
}

/** Real email delivery is set up (used by notify and control to explain what's missing). */
export const emailConfigured = () => mailRuntime().active !== 'console';

export function giphyRuntime() {
  // GIPHY_API_KEY is read on every call (not at import) so tests can point it at a mock.
  const apiKey = pick(secret('giphy.apiKey'), process.env.GIPHY_API_KEY);
  const rating = GIF_RATINGS.find((r) => r.id === settings['giphy.defaultRating'])?.id ?? 'pg';
  return { apiKey, enabled: settings['giphy.enabled'] !== false, defaultRating: rating as GifRating };
}

export function googleRuntime() {
  // config.google is read here (not process.env) so tests can swap it.
  const clientId = pick(settings['google.clientId'], config.google.clientId);
  const clientSecret = pick(secret('google.clientSecret'), config.google.clientSecret);
  return {
    clientId,
    clientSecret,
    authUrl: config.google.authUrl,
    tokenUrl: config.google.tokenUrl,
    configured: !!(clientId.value && clientSecret.value),
  };
}

export function platformPolicies(): PlatformPolicies {
  const p = (settings.policies ?? {}) as Partial<PlatformPolicies>;
  const merged = { ...DEFAULT_PLATFORM_POLICIES, ...p };
  // signin: unknown/empty lists fall back to every method (never lock the whole server out).
  const methods = (merged.signInMethods ?? []).filter((m) => SIGN_IN_METHODS.includes(m));
  return { ...merged, signInMethods: methods.length ? SIGN_IN_METHODS.filter((m) => methods.includes(m)) : [...SIGN_IN_METHODS] };
}

/** signin: the platform policy allows this sign-in method (it may still need configuring). */
export const signInMethodEnabled = (m: SignInMethod) => platformPolicies().signInMethods.includes(m);

/** signin: Sign in with Apple. Console values win over APPLE_* in the .env. */
export function appleRuntime() {
  // config.apple is read here (not process.env) so tests can swap it.
  const servicesId = pick(settings['apple.servicesId'], config.apple.servicesId);
  const teamId = pick(settings['apple.teamId'], config.apple.teamId);
  const keyId = pick(settings['apple.keyId'], config.apple.keyId);
  const privateKey = pick(secret('apple.privateKey'), config.apple.privateKey);
  const dbBundles = settings['apple.bundleIds'];
  const envBundles = config.apple.bundleIds.split(',').map((s) => s.trim()).filter(Boolean);
  const bundleIds =
    Array.isArray(dbBundles) && dbBundles.length
      ? { value: dbBundles, source: 'db' as ValueSource }
      : envBundles.length
        ? { value: envBundles, source: 'env' as ValueSource }
        : { value: [] as string[], source: 'none' as ValueSource };
  return {
    servicesId,
    teamId,
    keyId,
    privateKey,
    bundleIds,
    authUrl: config.apple.authUrl,
    tokenUrl: config.apple.tokenUrl,
    keysUrl: config.apple.keysUrl,
    usePkce: config.apple.usePkce,
    configured: !!(servicesId.value && teamId.value && keyId.value && privateKey.value),
    nativeConfigured: bundleIds.value.length > 0,
  };
}

/** Legacy: the server-wide ANTHROPIC_API_KEY, when a platform admin allows workspaces to use it. */
export function serverAnthropicKey(): string | null {
  if (settings['ai.allowServerKey'] !== true) return null;
  return process.env.ANTHROPIC_API_KEY || null;
}
export const serverAnthropicKeyPresent = () => !!process.env.ANTHROPIC_API_KEY;
export const allowServerAnthropicKey = () => settings['ai.allowServerKey'] === true;
/** apps: platform-wide switch for third-party (cross-workspace) apps. Default on. */
/** comingsoon: whether the public website is offline (Coming Soon). The console's switch wins over COMING_SOON. */
export function comingSoonRuntime(): { value: boolean; source: 'db' | 'env' } {
  const v = settings['site.comingSoon'];
  return typeof v === 'boolean' ? { value: v, source: 'db' } : { value: config.comingSoon, source: 'env' };
}

export const allowThirdPartyApps = () => settings['apps.allowThirdParty'] !== false;

/**
 * huddles: the LiveKit media server. Console values win over LIVEKIT_* in the .env.
 * `url` is what clients connect to (wss://…); `apiUrl` is where this server calls LiveKit's API
 * (LIVEKIT_API_URL, e.g. http://livekit:7880 inside Docker), defaulting to `url` with ws→http.
 */
export function livekitRuntime() {
  // Read from process.env on every call (not at import) so tests can point it at a fake.
  const url = pick(settings['livekit.url'], process.env.LIVEKIT_URL);
  const apiKey = pick(settings['livekit.apiKey'], process.env.LIVEKIT_API_KEY);
  const apiSecret = pick(secret('livekit.apiSecret'), process.env.LIVEKIT_API_SECRET);
  const apiUrlPick = pick(settings['livekit.apiUrl'], process.env.LIVEKIT_API_URL);
  const apiUrl = apiUrlPick.value ? apiUrlPick : { value: url.value.replace(/^ws(s?):/, 'http$1:'), source: 'none' as ValueSource };
  return { url, apiUrl, apiKey, apiSecret, configured: !!(url.value && apiKey.value && apiSecret.value) };
}

/**
 * ios: Apple Push Notification service for iOS builds that register native device tokens.
 * Console values win over APNS_* in the .env. APNS_HOST / APNS_SANDBOX_HOST exist for tests.
 */
export function apnsRuntime() {
  // Read from process.env on every call (not at import) so tests can point it at a fake.
  const teamId = pick(settings['apns.teamId'], process.env.APNS_TEAM_ID);
  const keyId = pick(settings['apns.keyId'], process.env.APNS_KEY_ID);
  const bundleId = pick(settings['apns.bundleId'], process.env.APNS_BUNDLE_ID);
  const privateKey = pick(secret('apns.privateKey'), process.env.APNS_PRIVATE_KEY);
  return {
    teamId,
    keyId,
    bundleId,
    privateKey,
    host: process.env.APNS_HOST || 'https://api.push.apple.com',
    sandboxHost: process.env.APNS_SANDBOX_HOST || 'https://api.sandbox.push.apple.com',
    configured: !!(teamId.value && keyId.value && bundleId.value && privateKey.value),
  };
}

/** scale: raw console values for lib/scale/storageConfig.ts (which applies the .env fallbacks). */
export const settingValue = <K extends SettingKey>(k: K): SettingValues[K] | undefined => settings[k] as SettingValues[K] | undefined;
export const secretValue = (k: SecretKey): string | undefined => secret(k);

/** Tests only: forget everything loaded from the database. */
export function resetRuntimeConfigForTests() {
  settings = {};
  secrets = new Map();
}
