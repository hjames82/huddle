import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { findAction, validateBlocks, type AppResponse, type BlockActionsPayload, type MessageBlock, type SlashCommandPayload } from '@huddle/shared';
import { one, pool, q } from '../../db';
import { config } from '../../config';
import type { AppActor } from '../auth';
import { badRequest, notFound } from '../errors';
import { callAs } from '../internal';
import { addChannelMembers, loadMessage, type Tenant } from '../tenant';
import { allowThirdPartyApps } from '../runtimeConfig';
import { registerCommandProvider, type CommandDef } from '../../commands/registry';
import { hashSecret, newSecret } from './crypto';
import { sendOnce } from './deliveries';
import { sendEphemeral } from './api';

/**
 * Slash commands, interactive messages and response URLs.
 *
 * Both a slash command and a click on a button/select POST a signed payload to the app (3 second
 * timeout) with a `responseUrl`. The app answers in the HTTP response and/or later (30 minutes,
 * up to 5 times) by POSTing to the response URL:
 *   { text, blocks?, responseType?: 'ephemeral' | 'in_channel', replaceOriginal?, deleteOriginal? }
 * Ephemeral answers are shown only to the person who acted; in_channel answers are posted by the
 * app's bot; replaceOriginal/deleteOriginal change the message whose button was clicked.
 */

export const RESPONSE_URL = { ttlMinutes: 30, maxUses: 5 };
export const COMMAND_TIMEOUT_MS = 3000;

export interface RespondContext {
  appId: string;
  workspaceId: string;
  channelId: string;
  userId: string;
  parentId: string | null;
  messageId: string | null;
  ephemeralId: string | null;
}

export async function createResponseUrl(c: RespondContext): Promise<string> {
  const token = newSecret('hdr_');
  await q(
    `INSERT INTO app_response_urls (token_hash, app_id, workspace_id, channel_id, user_id, parent_id, message_id, ephemeral_id, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() + make_interval(mins => $9))`,
    [hashSecret(token), c.appId, c.workspaceId, c.channelId, c.userId, c.parentId, c.messageId, c.ephemeralId, RESPONSE_URL.ttlMinutes],
  );
  return `${config.apiPublicUrl}/api/v1/respond/${token}`;
}

/** Use a response URL once; null when unknown, expired or used up. */
export async function consumeResponseUrl(token: string): Promise<RespondContext | null> {
  if (!/^hdr_[A-Za-z0-9_-]{30,64}$/.test(token)) return null;
  const r = await one(
    `UPDATE app_response_urls SET uses = uses + 1 WHERE token_hash=$1 AND expires_at > now() AND uses < $2 RETURNING *`,
    [hashSecret(token), RESPONSE_URL.maxUses],
  );
  if (!r) return null;
  return { appId: r.app_id, workspaceId: r.workspace_id, channelId: r.channel_id, userId: r.user_id, parentId: r.parent_id, messageId: r.message_id, ephemeralId: r.ephemeral_id };
}

/** The installation-scoped actor used when an app answers (its bot user, bot visibility rules). */
async function botActor(appId: string, workspaceId: string): Promise<{ app: any; actor: AppActor } | null> {
  const app = await one(`SELECT a.*, i.id AS installation_id FROM apps a JOIN app_installations i ON i.app_id=a.id AND i.workspace_id=$2 AND i.status='active' WHERE a.id=$1`, [appId, workspaceId]);
  if (!app) return null;
  if (app.workspace_id !== workspaceId && !allowThirdPartyApps()) return null;
  return { app, actor: { tokenId: 'response', appId, installationId: app.installation_id, bot: true } };
}

/** Parse what an app sent back (JSON object, or plain text). null = nothing to show. */
export function parseAppResponse(body: string, contentType = ''): AppResponse | null {
  const text = body.trim();
  if (!text) return null;
  if (/json/i.test(contentType) || text.startsWith('{')) {
    try {
      const j = JSON.parse(text);
      if (!j || typeof j !== 'object') return null;
      return {
        text: typeof j.text === 'string' ? j.text : undefined,
        blocks: j.blocks,
        responseType: (j.responseType ?? j.response_type) === 'in_channel' ? 'in_channel' : 'ephemeral',
        replaceOriginal: !!(j.replaceOriginal ?? j.replace_original),
        deleteOriginal: !!(j.deleteOriginal ?? j.delete_original),
      };
    } catch {
      return null;
    }
  }
  return { text: text.slice(0, 4000), responseType: 'ephemeral' };
}

/** Act on an app's answer. Throws a 4xx HttpError for invalid answers. */
export async function applyAppResponse(app: FastifyInstance, c: RespondContext, r: AppResponse) {
  const bot = await botActor(c.appId, c.workspaceId);
  if (!bot) throw notFound('App is not installed');
  const as = (method: 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) => callAs(app, bot.app.bot_user_id, method, `/w/${c.workspaceId}${url}`, body, bot.actor);

  if (r.deleteOriginal) {
    if (c.messageId) {
      const res = await as('DELETE', `/messages/${c.messageId}`);
      if (!res.ok) throw badRequest(res.error, 'cannot_delete');
    }
    return { deleted: true };
  }
  const text = (r.text ?? '').trim();
  if (!text) throw badRequest('text is required (it is the fallback for blocks)', 'no_text');
  let blocks: MessageBlock[] | undefined;
  if (r.blocks !== undefined) {
    const v = validateBlocks(r.blocks);
    if (!v.ok) throw badRequest(`blocks: ${v.error}`, 'invalid_blocks');
    blocks = v.value;
  }
  if (r.replaceOriginal && c.messageId) {
    const res = await as('PATCH', `/messages/${c.messageId}`, { body: text, ...(blocks !== undefined ? { blocks } : {}) });
    if (!res.ok) throw badRequest(res.error, 'cannot_update');
    return { messageId: c.messageId };
  }
  if (r.responseType === 'in_channel') {
    const ch = await one(`SELECT kind FROM channels WHERE id=$1 AND workspace_id=$2`, [c.channelId, c.workspaceId]);
    const botIn = await one(`SELECT 1 FROM channel_members WHERE channel_id=$1 AND user_id=$2`, [c.channelId, bot.app.bot_user_id]);
    // A public channel: the app joins it to answer, like a person posting in a channel they preview.
    if (!botIn && ch?.kind === 'public') await addChannelMembers(pool, c.workspaceId, c.channelId, [bot.app.bot_user_id]);
    if (botIn || ch?.kind === 'public') {
      const res = await as('POST', `/channels/${c.channelId}/messages`, { body: text, parentId: c.parentId ?? undefined, ...(blocks?.length ? { blocks } : {}) });
      if (!res.ok) throw badRequest(res.error, 'cannot_post');
      return { messageId: res.body.message.id };
    }
    await sendEphemeral(c.appId, c.workspaceId, c.channelId, c.userId, c.parentId, `Add **${bot.app.name}** to this conversation so it can post here. Its answer, just for you:\n${text}`, blocks);
    return {};
  }
  const e = await sendEphemeral(c.appId, c.workspaceId, c.channelId, c.userId, c.parentId, text, blocks);
  return { ephemeralId: e.id };
}

// ---------------------------------------------------------------- slash commands

let registered = false;
export function registerAppCommands() {
  if (registered) return;
  registered = true;
  registerCommandProvider(async (t: Tenant): Promise<CommandDef[]> => {
    const rows = await q(
      `SELECT c.*, a.name AS app_name, a.icon_emoji, a.icon_color, a.workspace_id AS app_workspace_id
       FROM app_commands c JOIN apps a ON a.id = c.app_id
       JOIN app_installations i ON i.app_id = a.id AND i.workspace_id = $1 AND i.status = 'active' AND 'commands' = ANY(i.scopes)
       ORDER BY c.command, i.created_at`,
      [t.workspace.id],
    );
    const third = allowThirdPartyApps();
    const seen = new Set<string>();
    return rows
      .filter((r) => (third || r.app_workspace_id === t.workspace.id) && !seen.has(r.command) && seen.add(r.command))
      .map((r) => ({
        name: r.command,
        usage: `/${r.command}${r.usage_hint ? ` ${r.usage_hint}` : ''}`,
        description: r.description || `A command from ${r.app_name}`,
        source: 'app',
        app: { id: r.app_id, name: r.app_name, iconEmoji: r.icon_emoji, iconColor: r.icon_color },
        handler: async (ctx) => {
          const app = await one(`SELECT * FROM apps WHERE id=$1`, [r.app_id]);
          const user = await one(`SELECT display_name FROM users WHERE id=$1`, [ctx.t.userId]);
          const responseUrl = await createResponseUrl({ appId: app.id, workspaceId: ctx.t.workspace.id, channelId: ctx.channel.id, userId: ctx.t.userId, parentId: ctx.parentId, messageId: null, ephemeralId: null });
          const payload: SlashCommandPayload = {
            type: 'slash_command',
            appId: app.id,
            workspaceId: ctx.t.workspace.id,
            channelId: ctx.channel.id,
            channelName: ctx.channel.name,
            userId: ctx.t.userId,
            userName: user?.display_name ?? '',
            command: `/${r.command}`,
            text: ctx.args,
            responseUrl,
            triggerId: randomUUID(),
            threadId: ctx.parentId,
          };
          const res = await sendOnce(app, ctx.t.workspace.id, 'command', `/${r.command}`, r.url, payload, COMMAND_TIMEOUT_MS);
          if (!res.ok) return { ok: true, reply: `\`/${r.command}\` didn’t work: **${app.name}** didn’t respond${res.error ? ` (${res.error})` : ''}.` };
          const answer = parseAppResponse(res.body, (res as any).contentType);
          if (!answer) return { ok: true };
          const fastify = ctx.app;
          try {
            const out = await applyAppResponse(fastify, { appId: app.id, workspaceId: ctx.t.workspace.id, channelId: ctx.channel.id, userId: ctx.t.userId, parentId: ctx.parentId, messageId: null, ephemeralId: null }, answer);
            return { ok: true, messageId: (out as any).messageId };
          } catch (e) {
            return { ok: true, reply: `**${app.name}** sent an answer Huddle couldn’t show: ${(e as Error).message}` };
          }
        },
      }));
  });
}

// ---------------------------------------------------------------- interactions

/** workflows: an in-process handler for clicks on a built-in app's buttons; null = not mine. */
export type InternalActionHandler = (t: Tenant, a: { appId: string; actionId: string; value: string | null; messageId: string | null }) => Promise<({ ok: boolean; error?: string } & Record<string, unknown>) | null>;
const internalActionHandlers: InternalActionHandler[] = [];
export function registerInternalActionHandler(h: InternalActionHandler) {
  if (!internalActionHandlers.includes(h)) internalActionHandlers.push(h);
}

export async function handleBlockAction(
  app: FastifyInstance,
  t: Tenant,
  b: { messageId?: string; ephemeralId?: string; actionId: string; blockId?: string | null; value?: string | null },
) {
  let appId: string;
  let channelId: string;
  let parentId: string | null = null;
  let blocks: MessageBlock[] = [];
  let message: BlockActionsPayload['message'] = null;
  let container: BlockActionsPayload['container'];
  if (b.messageId) {
    const { msg } = await loadMessage(t, b.messageId);
    if (!msg.app_id) throw badRequest('This message has no actions', 'no_app');
    appId = msg.app_id;
    channelId = msg.channel_id;
    parentId = msg.parent_id;
    blocks = msg.blocks ?? [];
    message = { id: msg.id, text: msg.body, blocks, userId: msg.user_id, createdAt: msg.created_at };
    container = { type: 'message', messageId: msg.id, channelId };
  } else if (b.ephemeralId) {
    const e = await one(`SELECT * FROM app_ephemerals WHERE id=$1 AND workspace_id=$2 AND user_id=$3 AND expires_at > now()`, [b.ephemeralId, t.workspace.id, t.userId]).catch(() => null);
    if (!e) throw notFound('This message has expired');
    appId = e.app_id;
    channelId = e.channel_id;
    parentId = e.parent_id;
    blocks = e.blocks ?? [];
    container = { type: 'ephemeral', ephemeralId: e.id, channelId };
  } else throw badRequest('messageId or ephemeralId is required');

  const el = findAction(blocks, b.actionId, b.blockId);
  if (!el) throw notFound('That button is no longer there');
  let value: string | null = null;
  let selectedOption = null;
  if (el.type === 'button') value = el.value ?? null;
  else {
    selectedOption = el.options.find((o) => o.value === b.value) ?? null;
    if (!selectedOption) throw badRequest('Pick one of the options');
    value = selectedOption.value;
  }
  // workflows: built-in handlers (e.g. Workflow Builder's buttons) answer without an HTTP round trip.
  for (const h of internalActionHandlers) {
    const r = await h(t, { appId, actionId: el.actionId, value, messageId: b.messageId ?? null });
    if (r) return r;
  }
  const bot = await botActor(appId, t.workspace.id);
  if (!bot) throw notFound('This app is no longer installed');
  if (!bot.app.interactivity_url) throw badRequest(`${bot.app.name} isn’t set up for buttons yet`, 'no_interactivity');
  const [user, channel] = await Promise.all([
    one(`SELECT display_name FROM users WHERE id=$1`, [t.userId]),
    one(`SELECT name FROM channels WHERE id=$1`, [channelId]),
  ]);
  const ctx: RespondContext = { appId, workspaceId: t.workspace.id, channelId, userId: t.userId, parentId, messageId: b.messageId ?? null, ephemeralId: b.ephemeralId ?? null };
  const payload: BlockActionsPayload = {
    type: 'block_actions',
    appId,
    workspaceId: t.workspace.id,
    user: { id: t.userId, name: user?.display_name ?? '' },
    channel: { id: channelId, name: channel?.name ?? '' },
    container,
    message,
    actions: [{ actionId: el.actionId, blockId: b.blockId ?? null, type: el.type, value, selectedOption, actionTs: String(Date.now() / 1000) }],
    responseUrl: await createResponseUrl(ctx),
    triggerId: randomUUID(),
  };
  const res = await sendOnce(bot.app, t.workspace.id, 'interaction', 'block_actions', bot.app.interactivity_url, payload);
  if (!res.ok) return { ok: false, error: `${bot.app.name} didn’t respond${res.error ? ` (${res.error})` : ''}` };
  const answer = parseAppResponse(res.body, (res as any).contentType);
  if (answer?.text || answer?.deleteOriginal) {
    try {
      await applyAppResponse(app, ctx, answer);
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }
  return { ok: true };
}
