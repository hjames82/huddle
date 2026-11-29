import { BUILTIN_COMMANDS, formatWhen, parseDuration, parseRemind, parseWhen, type Message } from '@huddle/shared';
import { one, q } from '../db';
import { setAvailability, setStatus } from '../lib/availability';
import { createReminder, confirmText } from '../lib/reminders';
import { commandsFor, registerCommand, type CommandContext, type CommandResult } from './registry';

/** Name, usage and description come from the shared list the clients' menus use. */
function info(name: string) {
  const c = BUILTIN_COMMANDS.find((x) => x.name === name);
  if (!c) throw new Error(`unknown builtin ${name}`);
  return { name: c.name, usage: c.usage, description: c.description };
}

const isRoom = (c: { kind: string }) => c.kind === 'public' || c.kind === 'private';
const usage = (u: string): CommandResult => ({ ok: false, reply: `Usage: \`${u}\`` });

/** `<@uuid>` tokens and `@name` words → active workspace members (people, not bots). */
async function resolvePeople(ctx: CommandContext, text: string) {
  const rows = await q<{ user_id: string; display_name: string; email: string }>(
    `SELECT wm.user_id, u.display_name, u.email FROM workspace_members wm JOIN users u ON u.id=wm.user_id
     WHERE wm.workspace_id=$1 AND wm.deactivated_at IS NULL AND NOT u.is_bot`,
    [ctx.t.workspace.id],
  );
  const found = new Map<string, string>();
  const missing: string[] = [];
  let rest = text;
  // Leading run of mentions only, so "/dm @ada see @bob's doc" sends to Ada.
  for (;;) {
    const m = /^\s*(?:<@([0-9a-f-]{36})>|@([\w.'-]+))[,\s]*/.exec(rest);
    if (!m) break;
    rest = rest.slice(m[0].length);
    if (m[1]) {
      const r = rows.find((x) => x.user_id === m[1]);
      if (r) found.set(r.user_id, r.display_name);
      else missing.push('that person');
      continue;
    }
    const w = m[2].toLowerCase();
    const r =
      rows.find((x) => x.email.split('@')[0].toLowerCase() === w) ??
      rows.find((x) => x.display_name.toLowerCase().replace(/\s+/g, '') === w) ??
      rows.find((x) => x.display_name.toLowerCase().split(/\s+/)[0] === w);
    if (r) found.set(r.user_id, r.display_name);
    else missing.push(`@${m[2]}`);
  }
  return { ids: [...found.keys()], names: [...found.values()], missing, rest: rest.trim() };
}

function where(c: { kind: string; name: string }) {
  return isRoom(c) ? `#${c.name}` : 'this conversation';
}

async function post(ctx: CommandContext, channelId: string, body: string, parentId: string | null = null): Promise<CommandResult> {
  const r = await ctx.call<{ message: Message }>('POST', `/channels/${channelId}/messages`, { body, parentId: parentId ?? undefined });
  if (!r.ok) return { ok: false, reply: `Couldn't post: ${r.error}` };
  return { messageId: r.body.message.id };
}

registerCommand({
  ...info('remind'),
  async handler(ctx) {
    if (!ctx.args || /^help$/i.test(ctx.args))
      return usage('/remind me to call Sam tomorrow at 9am');
    if (/^list$/i.test(ctx.args)) {
      const n = await one(`SELECT count(*)::int AS n FROM reminders WHERE workspace_id=$1 AND user_id=$2 AND status<>'completed'`, [ctx.t.workspace.id, ctx.t.userId]);
      return { reply: `You have ${n.n} active reminder${n.n === 1 ? '' : 's'}. Open **Reminders** in the sidebar to see and manage them.` };
    }
    const p = parseRemind(ctx.args, new Date(), ctx.tz);
    if ('error' in p) return { ok: false, reply: p.error };
    if (p.text.length > 1000) return { ok: false, reply: 'That reminder is too long (1,000 characters max).' };
    const rem = await createReminder(ctx.t.workspace.id, ctx.t.userId, { text: p.text, remindAt: p.at, recurrence: p.recurrence });
    return { reply: confirmText(rem, ctx.tz) };
  },
});

registerCommand({
  ...info('status'),
  async handler(ctx) {
    const w = ctx.t.workspace.id;
    if (!ctx.args) return usage('/status 🌴 On vacation for 4h   ·   /status clear');
    if (/^clear$/i.test(ctx.args)) {
      await setStatus(w, ctx.t.userId, '', '', null);
      return { reply: 'Your status is cleared.' };
    }
    let text = ctx.args;
    let expires: Date | null = null;
    const f = /\s+for\s+(.+)$/i.exec(text);
    const ms = f ? parseDuration(f[1]) : null;
    if (f && ms) {
      expires = new Date(Date.now() + ms);
      text = text.slice(0, f.index);
    }
    const e = /^(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|\p{Emoji_Modifier})*)\s*/u.exec(text);
    const emoji = e ? e[1] : '💬';
    text = (e ? text.slice(e[0].length) : text).trim().slice(0, 100);
    await setStatus(w, ctx.t.userId, emoji, text, expires);
    return { reply: `Status set to ${emoji} ${text}${expires ? ` until ${formatWhen(expires, new Date(), ctx.tz)}` : ''}.` };
  },
});

registerCommand({
  ...info('away'),
  async handler(ctx) {
    const r = await one(`SELECT manual_away FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [ctx.t.workspace.id, ctx.t.userId]);
    const away = !r?.manual_away;
    await setAvailability(ctx.t.workspace.id, ctx.t.userId, { manualAway: away });
    return { reply: away ? "You're now set to **away**. Type `/away` again to be active." : "You're **active** again." };
  },
});

registerCommand({
  ...info('dnd'),
  async handler(ctx) {
    const a = ctx.args.toLowerCase();
    const w = ctx.t.workspace.id;
    if (!a) return usage('/dnd 1h   ·   /dnd until tomorrow   ·   /dnd off');
    if (a === 'off' || a === 'resume' || a === 'stop') {
      await setAvailability(w, ctx.t.userId, { dndUntil: null });
      return { reply: 'Notifications resumed.' };
    }
    const now = new Date();
    const phrase = a.replace(/^(for|until)\s+/, '');
    const ms = parseDuration(phrase);
    const until = ms ? new Date(now.getTime() + ms) : (parseWhen(phrase, now, ctx.tz)?.at ?? null);
    if (!until || until <= now) return { ok: false, reply: "I couldn't tell how long. Try `/dnd 30m`, `/dnd 2 hours` or `/dnd until tomorrow`." };
    if (until.getTime() - now.getTime() > 30 * 86_400_000) return { ok: false, reply: 'You can pause notifications for up to 30 days.' };
    await setAvailability(w, ctx.t.userId, { dndUntil: until });
    return { reply: `🔕 Notifications paused until ${formatWhen(until, now, ctx.tz)}. Type \`/dnd off\` to resume.` };
  },
});

registerCommand({
  ...info('invite'),
  async handler(ctx) {
    if (!isRoom(ctx.channel)) return { ok: false, reply: 'People can only be added to channels, not direct messages.' };
    const p = await resolvePeople(ctx, ctx.args);
    if (!p.ids.length) return p.missing.length ? { ok: false, reply: `I couldn't find ${p.missing.join(', ')}.` } : usage('/invite @person');
    const before = new Set((await q(`SELECT user_id FROM channel_members WHERE channel_id=$1`, [ctx.channel.id])).map((r) => r.user_id));
    const fresh = p.ids.filter((id) => !before.has(id));
    if (!fresh.length) return { reply: `${p.names.join(', ')} ${p.names.length === 1 ? 'is' : 'are'} already in ${where(ctx.channel)}.` };
    const r = await ctx.call('POST', `/channels/${ctx.channel.id}/members`, { userIds: fresh });
    if (!r.ok) return { ok: false, reply: `Couldn't add them: ${r.error}` };
    const names = p.ids.filter((id) => fresh.includes(id)).map((id) => p.names[p.ids.indexOf(id)]);
    return { reply: `Added ${names.join(', ')} to ${where(ctx.channel)}.${p.missing.length ? ` (Couldn't find ${p.missing.join(', ')}.)` : ''}` };
  },
});

registerCommand({
  ...info('topic'),
  async handler(ctx) {
    if (!ctx.args) return usage('/topic Launch week 🚀   ·   /topic clear');
    const topic = /^clear$/i.test(ctx.args) ? '' : ctx.args.slice(0, 250);
    const r = await ctx.call('PATCH', `/channels/${ctx.channel.id}`, { topic });
    if (!r.ok) return { ok: false, reply: `Couldn't change the topic: ${r.error}` };
    return { reply: topic ? `Topic set to “${topic}”.` : 'Topic cleared.' };
  },
});

registerCommand({
  ...info('mute'),
  async handler(ctx) {
    const muted = !ctx.channel.muted;
    const r = await ctx.call('PATCH', `/channels/${ctx.channel.id}/prefs`, { muted });
    if (!r.ok) return { ok: false, reply: r.error };
    return { reply: muted ? `🔕 Muted ${where(ctx.channel)}. Type \`/mute\` again to unmute.` : `🔔 Unmuted ${where(ctx.channel)}.` };
  },
});

registerCommand({
  ...info('leave'),
  async handler(ctx) {
    const r = await ctx.call('POST', `/channels/${ctx.channel.id}/leave`);
    if (!r.ok) return { ok: false, reply: r.error };
    return { reply: `You left ${where(ctx.channel)}.`, left: true };
  },
});

registerCommand({
  ...info('dm'),
  async handler(ctx) {
    const p = await resolvePeople(ctx, ctx.args);
    if (!p.ids.length) return p.missing.length ? { ok: false, reply: `I couldn't find ${p.missing.join(', ')}.` } : usage('/dm @person Hey, got a minute?');
    if (!p.rest) return usage('/dm @person Hey, got a minute?');
    const dm = await ctx.call<{ channel: { id: string } }>('POST', '/dms', { userIds: p.ids });
    if (!dm.ok) return { ok: false, reply: dm.error };
    const sent = await post(ctx, dm.body.channel.id, p.rest);
    if (sent.ok === false) return sent;
    return { reply: `Sent to ${p.names.join(', ')}.` };
  },
});

registerCommand({
  ...info('msg'),
  async handler(ctx) {
    // `#name`, or a `<#id>` channel link as the composer encodes it.
    const m = /^(?:#([\w-]+)|<#([0-9a-f-]{36})>)\s+([\s\S]+)$/.exec(ctx.args);
    if (!m) return usage('/msg #general Deploy is done ✅');
    const ch = await one(
      `SELECT id, name FROM channels WHERE workspace_id=$1 AND kind IN ('public','private') AND (name=$2 OR id::text=$3)`,
      [ctx.t.workspace.id, m[1]?.toLowerCase() ?? null, m[2] ?? null],
    );
    const shown = m[1] ? `#${m[1]}` : 'that channel';
    if (!ch) return { ok: false, reply: `I couldn't find ${shown}.` };
    const r = await ctx.call<{ message: Message }>('POST', `/channels/${ch.id}/messages`, { body: m[3].trim() });
    // Don't reveal that a private channel exists to people who can't see it.
    if (r.status === 404) return { ok: false, reply: `I couldn't find ${shown}.` };
    if (!r.ok) return { ok: false, reply: `Couldn't post in #${ch.name}: ${r.error}` };
    return { reply: `Posted in #${ch.name}.` };
  },
});

registerCommand({
  ...info('me'),
  async handler(ctx) {
    const a = ctx.args.replace(/_/g, ' ').trim();
    if (!a) return usage('/me is grabbing coffee');
    return post(ctx, ctx.channel.id, `_${a}_`, ctx.parentId);
  },
});

registerCommand({
  ...info('shrug'),
  async handler(ctx) {
    return post(ctx, ctx.channel.id, `${ctx.args} ¯\\_(ツ)_/¯`.trim(), ctx.parentId);
  },
});

registerCommand({
  ...info('help'),
  async handler(ctx) {
    const list = await commandsFor(ctx.t);
    return { reply: ['Here’s what you can do:', ...list.map((c) => `\`${c.usage}\` — ${c.description}`)].join('\n') };
  },
});
