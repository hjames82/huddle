import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { RESERVED_EMAIL_DOMAIN, type AccountDeletionPreview, type AccountDeletionResult, type DeletableWorkspace } from '@huddle/shared';
import { config } from '../config';
import { one, q, tx } from '../db';
import { emit, evictWorkspace, kickFromWorkspace, rooms } from '../realtime';
import { audit } from './audit';
import { revokeSessions } from './auth';
import { cancelWorkspaceBilling, hasLiveSubscription, moveBillingContact } from './billing';
import { accountDeletedEmail, accountDeletionCodeEmail } from './emails';
import { HttpError, badRequest } from './errors';
import { removeWorkspaceFiles } from './harden/storage';
import { deliver } from './mailer';
import { platformAudit } from './platform';
import { assertNoActiveHolds } from './scale/holds';
import { emitMember } from './control';

/**
 * Self-service account deletion (App Store guideline 5.1.1(v), Google Play account deletion policy).
 *
 * Policy:
 *  - Confirmation: the password (when the account has one), a two-factor code (when 2FA is on), or, for
 *    accounts with neither (Google / Apple / SSO / email-code sign-in only), a code emailed to the account.
 *  - Sole owner of a workspace: refused until ownership is transferred, unless the person explicitly lists
 *    that workspace to be deleted along with the account. Its paid plan (if any) is cancelled first.
 *  - Default: the user row is deleted. Sessions, devices, push tokens, API and MCP tokens, Google/Apple/SSO
 *    links, profile, avatar, drafts, reminders, saved items and memberships go with it (ON DELETE CASCADE,
 *    file bytes through storage GC triggers). Messages and files they posted in shared conversations stay
 *    for the rest of the team, shown as "Deleted user" (messages.user_id becomes NULL), as when a platform
 *    admin deletes an account; workspace retention policies still apply to them.
 *  - Legal hold: when content the person wrote is under an active hold, the row is kept (so the held content
 *    stays attributable for the workspace's legal process) but anonymised: name "Deleted user", email replaced
 *    by an unusable placeholder, password, 2FA, sign-in links, avatar and profile removed, signed out and
 *    disabled everywhere. Nothing held is deleted.
 *  - Every workspace they were in gets an "account.deleted" audit entry; the platform log gets one too; the
 *    person gets a confirmation email at the address they had.
 */

export const DELETION_CODE_TTL_MINUTES = 15;
const DELETION_CODE_MAX_ATTEMPTS = 5;

/** Workspaces where this person is the only active owner. */
export async function soleOwnedWorkspaces(uid: string): Promise<DeletableWorkspace[]> {
  const rows = await q(
    `SELECT w.id, w.name,
       (SELECT count(*)::int FROM workspace_members o JOIN users ou ON ou.id = o.user_id
         WHERE o.workspace_id = w.id AND o.deactivated_at IS NULL AND o.user_id <> $1 AND NOT ou.is_bot) AS other_members,
       EXISTS (SELECT 1 FROM legal_holds h WHERE h.workspace_id = w.id AND h.released_at IS NULL) AS held
     FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id
     WHERE wm.user_id=$1 AND wm.role='owner' AND wm.deactivated_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM workspace_members o WHERE o.workspace_id = wm.workspace_id AND o.role='owner'
                       AND o.deactivated_at IS NULL AND o.user_id <> $1)
     ORDER BY w.name`,
    [uid],
  );
  return Promise.all(
    rows.map(async (r) => ({
      id: r.id as string,
      name: r.name as string,
      otherMembers: r.other_members as number,
      paidPlan: await hasLiveSubscription(r.id),
      legalHold: !!r.held,
    })),
  );
}

/** Whether content this person wrote is covered by an active legal hold in any workspace. */
export async function underLegalHold(uid: string): Promise<boolean> {
  const r = await one(
    `SELECT EXISTS (
       SELECT 1 FROM legal_holds h WHERE h.released_at IS NULL AND (
         $1 = ANY (h.user_ids) OR EXISTS (
           SELECT 1 FROM messages m WHERE m.workspace_id = h.workspace_id AND m.user_id = $1 AND m.channel_id = ANY (h.channel_ids)
             AND (h.starts_at IS NULL OR m.created_at >= h.starts_at) AND (h.ends_at IS NULL OR m.created_at <= h.ends_at)))
     ) AS held`,
    [uid],
  );
  return !!r?.held;
}

async function lastPlatformAdmin(u: any): Promise<boolean> {
  if (!u.is_platform_admin) return false;
  const r = await one(`SELECT count(*)::int AS n FROM users WHERE is_platform_admin AND disabled_at IS NULL AND id<>$1`, [u.id]);
  return r.n === 0;
}

export function deletionRequirements(u: any) {
  const password = !!u.password_hash;
  const twoFactor = !!u.totp_enabled_at;
  return { password, twoFactor, emailCode: !password && !twoFactor };
}

export async function deletionPreview(u: any): Promise<AccountDeletionPreview> {
  const [sole, held, lastAdmin] = await Promise.all([soleOwnedWorkspaces(u.id), underLegalHold(u.id), lastPlatformAdmin(u)]);
  return {
    email: u.email,
    requires: deletionRequirements(u),
    soleOwnerWorkspaces: sole,
    legalHold: held,
    blocked: lastAdmin ? 'You are the only platform admin of this server. Make someone else a platform admin first.' : null,
  };
}

// ---------------------------------------------------------------- email codes

const codeHash = (uid: string, code: string) => createHmac('sha256', config.jwtSecret).update(`huddle-delete-account:${uid}:${code}`).digest('hex');

export async function sendDeletionCode(u: any): Promise<void> {
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await q(
    `INSERT INTO account_deletion_codes (user_id, code_hash, expires_at) VALUES ($1,$2, now() + make_interval(mins => $3))
     ON CONFLICT (user_id) DO UPDATE SET code_hash=EXCLUDED.code_hash, attempts=0, expires_at=EXCLUDED.expires_at, created_at=now()`,
    [u.id, codeHash(u.id, code), DELETION_CODE_TTL_MINUTES],
  );
  deliver(accountDeletionCodeEmail({ to: u.email, name: u.display_name, code, minutes: DELETION_CODE_TTL_MINUTES }));
}

/** Checks (and on success uses up) the emailed code. */
export async function checkDeletionCode(uid: string, input: string | undefined): Promise<boolean> {
  const code = String(input ?? '').replace(/\D/g, '');
  const row = await one(`SELECT * FROM account_deletion_codes WHERE user_id=$1 AND expires_at > now()`, [uid]);
  if (!row || row.attempts >= DELETION_CODE_MAX_ATTEMPTS) return false;
  const a = Buffer.from(row.code_hash);
  const b = Buffer.from(codeHash(uid, code));
  if (code.length !== 6 || a.length !== b.length || !timingSafeEqual(a, b)) {
    await q(`UPDATE account_deletion_codes SET attempts=attempts+1 WHERE user_id=$1`, [uid]);
    return false;
  }
  return !!(await one(`DELETE FROM account_deletion_codes WHERE user_id=$1 RETURNING 1`, [uid]));
}

// ---------------------------------------------------------------- deletion

/** Delete a whole workspace: end its paid plan, drop live connections, rows (cascade) and files. */
export async function deleteWorkspaceEverything(wid: string): Promise<void> {
  await assertNoActiveHolds(wid);
  emit()?.to(rooms.ws(wid)).emit('workspace.suspended', { workspaceId: wid });
  await evictWorkspace(wid);
  await q(`DELETE FROM workspaces WHERE id=$1`, [wid]);
  await removeWorkspaceFiles(wid);
}

/**
 * Check the blockers. `deleteWorkspaceIds` must name every workspace the person solely owns (and only
 * those): deleting a workspace is never implied.
 */
export async function assertCanDelete(u: any, deleteWorkspaceIds: string[]): Promise<DeletableWorkspace[]> {
  if (await lastPlatformAdmin(u)) throw badRequest('You are the only platform admin of this server. Make someone else a platform admin first.', 'last_platform_admin');
  const sole = await soleOwnedWorkspaces(u.id);
  const soleIds = new Set(sole.map((w) => w.id));
  const extra = deleteWorkspaceIds.filter((id) => !soleIds.has(id));
  if (extra.length) throw badRequest('You can only delete workspaces you are the only owner of', 'not_sole_owner');
  const missing = sole.filter((w) => !deleteWorkspaceIds.includes(w.id));
  if (missing.length)
    throw new HttpError(
      409,
      'sole_owner',
      `You are the only owner of ${missing.map((w) => w.name).join(', ')}. Make someone else an owner (Admin → Members), or choose to delete ${missing.length === 1 ? 'that workspace' : 'those workspaces'} along with your account.`,
    );
  const held = sole.filter((w) => w.legalHold);
  if (held.length)
    throw new HttpError(
      409,
      'legal_hold_active',
      `${held.map((w) => w.name).join(', ')} has content under legal hold, so it can’t be deleted. Make someone else an owner first, then delete your account.`,
    );
  return sole;
}

export async function deleteAccount(u: any, toDelete: DeletableWorkspace[]): Promise<AccountDeletionResult> {
  const uid = u.id as string;
  // 1. Paid plans first: if Stripe refuses, nothing has been deleted yet.
  for (const w of toDelete) await cancelWorkspaceBilling(w.id);

  // 2. Workspaces deleted along with the account.
  for (const w of toDelete) await deleteWorkspaceEverything(w.id);

  const held = await underLegalHold(uid);
  const mode: AccountDeletionResult['mode'] = held ? 'anonymised' : 'deleted';
  const memberships = await q<{ workspace_id: string; role: string }>(
    `SELECT workspace_id, role FROM workspace_members WHERE user_id=$1 AND deactivated_at IS NULL`,
    [uid],
  );
  for (const m of memberships) {
    await audit(m.workspace_id, uid, 'account.deleted', { type: 'user', id: uid }, { name: u.display_name, mode });
    if (m.role === 'owner') await moveBillingContact(m.workspace_id, uid);
  }

  // 3. Signed out everywhere (live sockets dropped), then out of every workspace's live rooms.
  await revokeSessions(uid);
  const chans = await q<{ workspace_id: string; channel_id: string }>(`SELECT workspace_id, channel_id FROM channel_members WHERE user_id=$1`, [uid]);
  for (const m of memberships) kickFromWorkspace(uid, m.workspace_id, chans.filter((c) => c.workspace_id === m.workspace_id).map((c) => c.channel_id));

  if (mode === 'deleted') {
    await q(`DELETE FROM users WHERE id=$1`, [uid]);
  } else {
    await anonymise(uid);
    for (const m of memberships) await emitMember(m.workspace_id, uid).catch(() => null);
  }

  await platformAudit(null, 'user.self_deleted', { type: 'user', id: uid }, { mode, workspacesDeleted: toDelete.length });
  deliver(accountDeletedEmail({ to: u.email, name: u.display_name, mode, workspaces: toDelete.map((w) => w.name) }));
  return { mode, deletedWorkspaces: toDelete.map((w) => w.name) };
}

/** Legal hold: keep the row (and everything held), remove who it was and every way into it. */
async function anonymise(uid: string) {
  await tx(async (c) => {
    const old = await one(`SELECT avatar_key FROM users WHERE id=$1 FOR UPDATE`, [uid], c);
    await q(
      `UPDATE users SET email=$2, display_name='Deleted user', password_hash=NULL, avatar_url=NULL, avatar_key=NULL,
         google_sub=NULL, apple_sub=NULL, apple_email=NULL, apple_private_email=false,
         totp_secret=NULL, totp_pending_secret=NULL, totp_enabled_at=NULL, email_verified_at=NULL,
         phone='', pronouns='', timezone=NULL, ui_prefs='{}'::jsonb, is_platform_admin=false,
         disabled_at=now(), disabled_reason='Deleted by its owner', account_deleted_at=now()
       WHERE id=$1`,
      [uid, `deleted-${uid}@deleted.${RESERVED_EMAIL_DOMAIN}`],
      c,
    );
    if (old?.avatar_key) await q(`INSERT INTO storage_gc (storage_key, reason) VALUES ($1,'avatar')`, [old.avatar_key], c);
    // Personal data and credentials that hold nothing the team or a legal hold needs.
    for (const table of [
      'sessions',
      'email_tokens',
      'recovery_codes',
      'login_codes',
      'push_devices',
      'web_push_subscriptions',
      'notification_prefs',
      'notify_activity',
      'notify_events',
      'api_tokens',
      'app_oauth_codes',
      'mcp_grants',
      'sso_identities',
      'scim_users',
      'drafts',
      'saved_items',
      'scheduled_messages',
      'reminders',
      'sidebar_sections',
      'sidebar_items',
      'sidebar_prefs',
      'thread_follows',
      'inbox_state',
      'member_profiles',
      'profile_field_values',
      'onboarding_checklists',
      'ai_ask_runs',
      'user_group_members',
      'account_deletion_codes',
    ])
      await q(`DELETE FROM ${table} WHERE user_id=$1`, [uid], c);
    await q(`DELETE FROM oauth_states WHERE link_user_id=$1`, [uid], c);
    await q(
      `UPDATE workspace_members SET deactivated_at=COALESCE(deactivated_at, now()), title='', status_text='', status_emoji='', client_company=''
       WHERE user_id=$1`,
      [uid],
      c,
    );
  });
}
