import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { SecretStatus } from '@huddle/shared';
import { config } from '../config';
import { one, q, type Queryable } from '../db';

/**
 * Secrets at rest (API keys, SMTP URLs): AES-256-GCM, the same construction auth uses for TOTP
 * secrets (lib/totp.ts), with a key from SECRETS_KEY — or, when that isn't set, derived from
 * JWT_SECRET. Changing either one makes stored secrets unreadable (they then read as "not set"
 * and must be entered again); nothing else breaks.
 *
 * Each ciphertext is bound to where it is stored (e.g. "platform:email.brevoApiKey" or
 * "workspace:<id>:anthropic.apiKey") with GCM associated data, so a row copied to another key
 * or workspace fails to decrypt instead of being used there.
 *
 * Secrets are write-only over the API: routes return secretStatus() (set, last4, when, who),
 * never the value.
 */

export const SECRETS_KEY_MIN = 32;

function rawKeyMaterial(): { material: string; purpose: string } {
  const k = process.env.SECRETS_KEY || '';
  if (k) {
    if (k.length < SECRETS_KEY_MIN) throw new Error(`SECRETS_KEY must be at least ${SECRETS_KEY_MIN} characters`);
    return { material: k, purpose: 'huddle-secrets' };
  }
  return { material: config.jwtSecret, purpose: 'huddle-secrets-jwt' };
}

let cached: { src: string; key: Buffer } | null = null;
function key(): Buffer {
  const { material, purpose } = rawKeyMaterial();
  const src = `${purpose}:${material}`;
  if (cached?.src !== src) cached = { src, key: createHash('sha256').update(src).digest() };
  return cached.key;
}

/** Throws at startup when SECRETS_KEY is set but too short (better than failing on first use). */
export function checkSecretsKey() {
  key();
}

export function seal(plain: string, context: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  c.setAAD(Buffer.from(context, 'utf8'));
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['s1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), enc.toString('base64url')].join('.');
}

/** null when the value can't be decrypted (wrong key, tampered, or stored for another context). */
export function open(sealed: string, context: string): string | null {
  try {
    const [v, iv, tag, enc] = sealed.split('.');
    if (v !== 's1' || !iv || !tag || enc === undefined) return null;
    const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
    d.setAAD(Buffer.from(context, 'utf8'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(enc, 'base64url')), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** Last four characters to help recognise a key; nothing for short values (they'd leak too much). */
export function last4(v: string): string {
  const s = v.trim();
  return s.length >= 12 ? s.slice(-4) : '';
}

/** Stable, non-reversible id for a secret value (e.g. to cache clients per key). */
export const fingerprint = (v: string) => createHash('sha256').update(`huddle-fp:${v}`).digest('hex').slice(0, 16);

const platformCtx = (k: string) => `platform:${k}`;
const workspaceCtx = (wid: string, k: string) => `workspace:${wid}:${k}`;

const toStatus = (r: any): SecretStatus =>
  r ? { set: true, last4: r.last4 || null, updatedAt: r.updated_at, updatedBy: r.updated_by_name ?? null } : { set: false, last4: null, updatedAt: null, updatedBy: null };

// ---------------------------------------------------------------- platform secrets

/** Every platform secret, decrypted (for the in-memory runtime config). Unreadable ones are skipped. */
export async function loadPlatformSecrets(db?: Queryable): Promise<Map<string, string>> {
  const rows = await q(`SELECT key, ciphertext FROM platform_secrets`, [], db);
  const out = new Map<string, string>();
  for (const r of rows) {
    const v = open(r.ciphertext, platformCtx(r.key));
    if (v === null) console.warn(`[secrets] platform secret "${r.key}" can't be decrypted (SECRETS_KEY or JWT_SECRET changed?); enter it again in the platform console`);
    else out.set(r.key, v);
  }
  return out;
}

export async function setPlatformSecret(k: string, value: string, by: string | null, db?: Queryable) {
  await q(
    `INSERT INTO platform_secrets (key, ciphertext, last4, updated_by, updated_at) VALUES ($1,$2,$3,$4,now())
     ON CONFLICT (key) DO UPDATE SET ciphertext=EXCLUDED.ciphertext, last4=EXCLUDED.last4, updated_by=EXCLUDED.updated_by, updated_at=now()`,
    [k, seal(value, platformCtx(k)), last4(value), by],
    db,
  );
}

export async function clearPlatformSecret(k: string, db?: Queryable) {
  await q(`DELETE FROM platform_secrets WHERE key=$1`, [k], db);
}

export async function platformSecretStatuses(db?: Queryable): Promise<Map<string, SecretStatus>> {
  const rows = await q(
    `SELECT s.key, s.last4, s.updated_at, u.display_name AS updated_by_name
     FROM platform_secrets s LEFT JOIN users u ON u.id = s.updated_by`,
    [],
    db,
  );
  // A secret that can no longer be decrypted counts as not set.
  const readable = await loadPlatformSecrets(db);
  return new Map(rows.filter((r) => readable.has(r.key)).map((r) => [r.key as string, toStatus(r)]));
}

// ---------------------------------------------------------------- workspace secrets

export async function getWorkspaceSecret(wid: string, k: string, db?: Queryable): Promise<string | null> {
  const r = await one(`SELECT ciphertext FROM workspace_secrets WHERE workspace_id=$1 AND key=$2`, [wid, k], db);
  return r ? open(r.ciphertext, workspaceCtx(wid, k)) : null;
}

export async function setWorkspaceSecret(wid: string, k: string, value: string, by: string | null, db?: Queryable) {
  await q(
    `INSERT INTO workspace_secrets (workspace_id, key, ciphertext, last4, updated_by, updated_at) VALUES ($1,$2,$3,$4,$5,now())
     ON CONFLICT (workspace_id, key) DO UPDATE SET ciphertext=EXCLUDED.ciphertext, last4=EXCLUDED.last4, updated_by=EXCLUDED.updated_by, updated_at=now()`,
    [wid, k, seal(value, workspaceCtx(wid, k)), last4(value), by],
    db,
  );
}

export async function clearWorkspaceSecret(wid: string, k: string, db?: Queryable) {
  await q(`DELETE FROM workspace_secrets WHERE workspace_id=$1 AND key=$2`, [wid, k], db);
}

export async function workspaceSecretStatus(wid: string, k: string, db?: Queryable): Promise<SecretStatus> {
  const r = await one(
    `SELECT s.ciphertext, s.last4, s.updated_at, u.display_name AS updated_by_name
     FROM workspace_secrets s LEFT JOIN users u ON u.id = s.updated_by WHERE s.workspace_id=$1 AND s.key=$2`,
    [wid, k],
    db,
  );
  if (!r || open(r.ciphertext, workspaceCtx(wid, k)) === null) return toStatus(null);
  return toStatus(r);
}
