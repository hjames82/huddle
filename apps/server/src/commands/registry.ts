import type { FastifyInstance } from 'fastify';
import type { Channel, CommandInfo } from '@huddle/shared';
import type { Tenant } from '../lib/tenant';
import type { InternalResult } from '../lib/internal';

/** Everything a command handler gets. */
export interface CommandContext {
  app: FastifyInstance;
  t: Tenant;
  channel: Channel;
  parentId: string | null;
  name: string;
  /** Text after the command name, trimmed. Mentions arrive as `<@uuid>`. */
  args: string;
  /** The person's IANA time zone (falls back to UTC). */
  tz: string;
  /** Call the REST API as the person running the command (same permission checks). */
  call: <T = any>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown) => Promise<InternalResult<T>>;
}

export interface CommandResult {
  /** Shown only to the person who ran the command. */
  reply?: string;
  /** False = not understood; the client keeps the text so it can be corrected. */
  ok?: boolean;
  messageId?: string;
  left?: boolean;
}

export interface CommandDef extends Omit<CommandInfo, 'source'> {
  source?: string;
  handler: (ctx: CommandContext) => Promise<CommandResult>;
}

const builtins = new Map<string, CommandDef>();
type Provider = (t: Tenant) => Promise<CommandDef[]>;
const providers: Provider[] = [];

/** Register a command available in every workspace. */
export function registerCommand(def: CommandDef) {
  builtins.set(def.name.toLowerCase(), { ...def, source: def.source ?? 'builtin' });
}

/**
 * Register a source of per-workspace commands (e.g. installed integrations in a later phase).
 * Providers are asked on every lookup, so they can read their own tables; built-ins win on name clashes.
 */
export function registerCommandProvider(p: Provider) {
  providers.push(p);
}

export async function commandsFor(t: Tenant): Promise<CommandDef[]> {
  const extra = (await Promise.all(providers.map((p) => p(t).catch(() => [] as CommandDef[])))).flat();
  const seen = new Set(builtins.keys());
  return [...builtins.values(), ...extra.filter((c) => !seen.has(c.name.toLowerCase()))];
}

export async function findCommand(t: Tenant, name: string): Promise<CommandDef | undefined> {
  const n = name.toLowerCase();
  return builtins.get(n) ?? (await commandsFor(t)).find((c) => c.name.toLowerCase() === n);
}

export const toInfo = (c: CommandDef): CommandInfo => ({ name: c.name, usage: c.usage, description: c.description, source: c.source ?? 'builtin', ...(c.app ? { app: c.app } : {}) });
