import Anthropic from '@anthropic-ai/sdk';
import type { BetaMessageStreamParams } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { AiKeyCheck } from '@huddle/shared';
import { fingerprint, getWorkspaceSecret } from '../secrets';
import { serverAnthropicKey } from '../runtimeConfig';

/**
 * The one place that talks to Claude. Server-side only; keys never reach clients.
 *
 * Every workspace brings its own Anthropic API key (Admin → AI, stored encrypted in
 * workspace_secrets). Clients are built per workspace and cached by workspace + key fingerprint,
 * so workspace A's key is never used for workspace B, and a changed key takes effect at once.
 * A platform admin may let workspaces without a key fall back to the server's ANTHROPIC_API_KEY
 * (legacy installs); that is off by default.
 *
 * Tests (and anything else that must not call the real API) inject a fake with
 * `setClaudeClient(fake)` (used for every workspace, as if each had a key) or
 * `setClaudeClientFactory(key => fake)` (used only where a key is configured).
 */

/** The subset of the SDK we use, so a fake only needs these methods. */
export interface ClaudeClient {
  beta: {
    messages: {
      create(params: Anthropic.Beta.MessageCreateParamsNonStreaming, opts?: Anthropic.RequestOptions): Promise<Anthropic.Beta.BetaMessage>;
      /** mcp: streaming, for the assistant (lib/ai/assistant.ts). */
      stream?(params: BetaMessageStreamParams, opts?: Anthropic.RequestOptions): ClaudeStream;
    };
  };
  models?: {
    list(params?: Anthropic.ModelListParams, opts?: Anthropic.RequestOptions): PromiseLike<{ data: unknown[] }>;
  };
}

/** mcp: the part of the SDK's BetaMessageStream the assistant uses. */
export interface ClaudeStream {
  on(event: 'text', listener: (delta: string, snapshot: string) => void): unknown;
  finalMessage(): Promise<Anthropic.Beta.BetaMessage>;
}

export const CLAUDE_MODEL = 'claude-opus-5-5';
/** workspace_secrets key. */
export const ANTHROPIC_SECRET = 'anthropic.apiKey';

let injected: ClaudeClient | null = null;
let factory: ((apiKey: string) => ClaudeClient) | null = null;

export function setClaudeClient(c: ClaudeClient | null) {
  injected = c;
}
export function setClaudeClientFactory(f: ((apiKey: string) => ClaudeClient) | null) {
  factory = f;
  clients.clear();
}

function buildClient(apiKey: string): ClaudeClient {
  if (factory) return factory(apiKey);
  // The SDK retries 429/5xx/connection errors with backoff (2 retries by default).
  return new Anthropic({ apiKey, timeout: 60_000, maxRetries: 2 });
}

// ---------------------------------------------------------------- per-workspace keys and clients

const KEY_TTL = 30_000; // other server instances pick up a changed key within this
const keys = new Map<string, { at: number; key: string | null }>();
const clients = new Map<string, ClaudeClient>(); // `${wid}:${fingerprint}`

export interface WorkspaceKey {
  key: string | null;
  source: 'workspace' | 'server' | 'none';
}

export async function workspaceAnthropicKey(wid: string): Promise<WorkspaceKey> {
  let c = keys.get(wid);
  if (!c || Date.now() - c.at > KEY_TTL) {
    c = { at: Date.now(), key: await getWorkspaceSecret(wid, ANTHROPIC_SECRET) };
    keys.set(wid, c);
    if (keys.size > 5000) keys.delete(keys.keys().next().value!);
  }
  if (c.key) return { key: c.key, source: 'workspace' };
  const server = serverAnthropicKey();
  return server ? { key: server, source: 'server' } : { key: null, source: 'none' };
}

/** Forget a workspace's cached key and clients (call after its key changes). */
export function invalidateWorkspaceClaude(wid: string) {
  keys.delete(wid);
  for (const k of clients.keys()) if (k.startsWith(`${wid}:`)) clients.delete(k);
}

export async function claudeClientFor(wid: string): Promise<ClaudeClient | null> {
  if (injected) return injected;
  const { key } = await workspaceAnthropicKey(wid);
  if (!key) return null;
  const id = `${wid}:${fingerprint(key)}`;
  let client = clients.get(id);
  if (!client) {
    // A new key for this workspace: drop clients built for its old one.
    for (const k of clients.keys()) if (k.startsWith(`${wid}:`)) clients.delete(k);
    client = buildClient(key);
    clients.set(id, client);
    if (clients.size > 2000) clients.delete(clients.keys().next().value!);
  }
  return client;
}

export const claudeConfiguredFor = async (wid: string) => (await claudeClientFor(wid)) !== null;

// ---------------------------------------------------------------- requests

export type ClaudeOutcome =
  | { ok: true; text: string; incomplete: boolean }
  | { ok: false; reason: 'refusal' }
  | { ok: false; reason: 'error'; status: number; message: string };

/**
 * One low-effort, single-turn request with server-side refusal fallbacks, using the workspace's
 * own key. Always checks `stop_reason`; never throws for API errors (they become friendly outcomes).
 */
export async function askClaude(wid: string, system: string, user: string, maxTokens = 4000): Promise<ClaudeOutcome> {
  const client = await claudeClientFor(wid);
  if (!client) return { ok: false, reason: 'error', status: 503, message: 'AI summaries are not set up in this workspace.' };
  try {
    const res = await client.beta.messages.create({
      model: CLAUDE_MODEL,
      max_tokens: maxTokens,
      // Opus 5.5 always thinks adaptively; effort is the only control. Summaries are routine work.
      output_config: { effort: 'low' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system,
      messages: [{ role: 'user', content: user }],
    });
    if (res.stop_reason === 'refusal') return { ok: false, reason: 'refusal' };
    const text = res.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();
    if (!text) return { ok: false, reason: 'error', status: 502, message: 'Claude returned an empty summary. Try again.' };
    return { ok: true, text, incomplete: res.stop_reason === 'max_tokens' };
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return { ok: false, reason: 'error', status: 503, message: 'Claude is busy right now. Try again in a minute.' };
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
      console.error('Claude API key was rejected for a workspace', e.status);
      return { ok: false, reason: 'error', status: 503, message: 'This workspace’s Anthropic API key was rejected. An admin can check it in Admin → AI.' };
    }
    if (e instanceof Anthropic.BadRequestError) {
      console.error('Claude rejected the request', e.message);
      return { ok: false, reason: 'error', status: 502, message: 'Claude could not summarize this conversation.' };
    }
    if (e instanceof Anthropic.APIConnectionError) return { ok: false, reason: 'error', status: 503, message: 'Could not reach Claude. Try again shortly.' };
    if (e instanceof Anthropic.APIError) {
      console.error('Claude API error', e.status, e.message);
      return { ok: false, reason: 'error', status: 502, message: 'Claude had a problem. Try again shortly.' };
    }
    throw e;
  }
}

/**
 * "Verify key": one cheap Models API call (list, a single model) that costs no tokens.
 * Uses a throwaway client, so an unsaved key never ends up in the cache.
 */
export async function verifyAnthropicKey(apiKey: string): Promise<AiKeyCheck> {
  const client = factory ? factory(apiKey) : new Anthropic({ apiKey, timeout: 15_000, maxRetries: 0 });
  if (!client.models) return { ok: false, message: 'Key checks are not available.' };
  try {
    const page = await client.models.list({ limit: 1 });
    return { ok: true, message: page.data.length ? 'The key works.' : 'The key works, but it can’t see any models.' };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { ok: false, message: 'Anthropic rejected this API key (invalid or revoked).' };
    if (e instanceof Anthropic.PermissionDeniedError) return { ok: false, message: 'This key isn’t allowed to use the API (permission denied).' };
    if (e instanceof Anthropic.RateLimitError) return { ok: false, message: 'Anthropic is rate-limiting this key right now. Try again in a minute.' };
    if (e instanceof Anthropic.APIConnectionError) return { ok: false, message: 'Could not reach Anthropic from the server.' };
    if (e instanceof Anthropic.APIError) return { ok: false, message: `Anthropic returned an error (HTTP ${e.status ?? '?'}).` };
    return { ok: false, message: 'The key could not be checked.' };
  }
}
