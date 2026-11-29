import { validateBlocks, type Message, type MessageBlock } from '@huddle/shared';
import { q, type Queryable } from '../../db';
import { badRequest } from '../errors';
import { z } from '../validate';
import type { Tenant } from '../tenant';

/**
 * App messages: blocks and a per-message name/icon, accepted by the normal message routes but
 * only from calls made with a bot token (lib/apps/api.ts → callAs with the token's actor).
 * The text body is always required too: it is the fallback for notifications, search, email
 * digests and clients that don't render blocks.
 */
export const appMessageShape = {
  blocks: z.unknown().optional(),
  appProfile: z
    .object({ username: z.string().trim().min(1).max(80).optional(), iconEmoji: z.string().trim().min(1).max(16).refine((v) => !/[<>&"']/.test(v), 'invalid emoji').optional() })
    .strict()
    .optional(),
};

export interface AppMessagePlan {
  appId: string;
  blocks: MessageBlock[] | null | undefined;
  profile: { username?: string; iconEmoji?: string } | null;
  editing: boolean;
}

export function prepareAppMessage(
  t: Tenant,
  b: { blocks?: unknown; appProfile?: { username?: string; iconEmoji?: string } },
  existing?: { app_id?: string | null },
): AppMessagePlan | null {
  const appId = t.app?.bot ? t.app.appId : null;
  if (!appId) {
    if (b.blocks !== undefined || b.appProfile) throw badRequest('Only apps (bot tokens) can send blocks or a custom name', 'not_allowed');
    return null;
  }
  let blocks: MessageBlock[] | null | undefined;
  if (b.blocks !== undefined) {
    const v = validateBlocks(b.blocks);
    if (!v.ok) throw badRequest(`blocks: ${v.error}`, 'invalid_blocks');
    blocks = v.value.length ? v.value : null;
  }
  return { appId, blocks, profile: b.appProfile ?? null, editing: !!existing };
}

export async function saveAppMessage(db: Queryable, plan: AppMessagePlan | null, messageId: string) {
  if (!plan) return;
  if (plan.editing) {
    if (plan.blocks !== undefined) await q(`UPDATE messages SET blocks=$2 WHERE id=$1`, [messageId, plan.blocks ? JSON.stringify(plan.blocks) : null], db);
    return;
  }
  await q(`UPDATE messages SET app_id=$2, blocks=$3, app_profile=$4 WHERE id=$1`, [
    messageId,
    plan.appId,
    plan.blocks ? JSON.stringify(plan.blocks) : null,
    plan.profile && (plan.profile.username || plan.profile.iconEmoji) ? JSON.stringify(plan.profile) : null,
  ], db);
}

/** Fill `blocks` and `app` on hydrated messages (serialize.ts). */
export async function attachAppMeta(out: Message[], rows: any[], db?: Queryable) {
  const ids = [...new Set(rows.map((r) => r.app_id).filter(Boolean))];
  const apps = ids.length ? new Map((await q(`SELECT id, name, icon_emoji, icon_color FROM apps WHERE id = ANY($1)`, [ids], db)).map((a) => [a.id, a])) : new Map();
  out.forEach((m, i) => {
    const r = rows[i];
    if (r.blocks && !r.deleted_at) m.blocks = r.blocks; // harden: placeholders show no content
    const a = r.app_id ? apps.get(r.app_id) : null;
    if (a)
      m.app = {
        id: a.id,
        name: a.name,
        iconEmoji: a.icon_emoji,
        iconColor: a.icon_color,
        username: r.app_profile?.username ?? null,
        iconOverride: r.app_profile?.iconEmoji ?? null,
      };
  });
}
