import Anthropic from '@anthropic-ai/sdk';
import { config } from '../../config';

/**
 * The one place that talks to Claude. Server-side only; the key never reaches clients.
 *
 * Tests (and anything else that must not call the real API) inject a fake with
 * `setClaudeClient(fake)`; `null` goes back to the real client (or none, if no key is set).
 */

/** The subset of the SDK we use, so a fake only needs this one method. */
export interface ClaudeClient {
  beta: {
    messages: {
      create(params: Anthropic.Beta.MessageCreateParamsNonStreaming, opts?: Anthropic.RequestOptions): Promise<Anthropic.Beta.BetaMessage>;
    };
  };
}

export const CLAUDE_MODEL = 'claude-opus-5-5';

let injected: ClaudeClient | null = null;
let real: ClaudeClient | null = null;

export function setClaudeClient(c: ClaudeClient | null) {
  injected = c;
}

export function claudeClient(): ClaudeClient | null {
  if (injected) return injected;
  if (!config.anthropicApiKey) return null;
  // The SDK retries 429/5xx/connection errors with backoff (2 retries by default).
  real ??= new Anthropic({ apiKey: config.anthropicApiKey, timeout: 60_000, maxRetries: 2 });
  return real;
}

export const claudeConfigured = () => claudeClient() !== null;

export type ClaudeOutcome =
  | { ok: true; text: string; incomplete: boolean }
  | { ok: false; reason: 'refusal' }
  | { ok: false; reason: 'error'; status: number; message: string };

/**
 * One low-effort, single-turn request with server-side refusal fallbacks. Always checks
 * `stop_reason`; never throws for API errors (they become friendly outcomes).
 */
export async function askClaude(system: string, user: string, maxTokens = 4000): Promise<ClaudeOutcome> {
  const client = claudeClient();
  if (!client) return { ok: false, reason: 'error', status: 503, message: 'AI summaries are not set up on this server.' };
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
      console.error('Claude API key was rejected', e.status);
      return { ok: false, reason: 'error', status: 503, message: 'AI summaries are not set up correctly on this server.' };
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
