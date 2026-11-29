import type Anthropic from '@anthropic-ai/sdk';
import type { ClaudeClient, ClaudeStream } from './claude';

/**
 * A stand-in for Claude for local development and browser tests only (HUDDLE_FAKE_CLAUDE=1, never
 * honoured when NODE_ENV=production). It exercises the real assistant loop: the first turn calls
 * the search_messages tool with the question's longest word, the second turn answers from the tool
 * result. Summaries get a fixed text. It never calls the network.
 */

type Msg = Anthropic.Beta.BetaMessage;

function message(content: any[], stop: Anthropic.Beta.BetaStopReason): Msg {
  return {
    id: `msg_fake_${Math.random().toString(36).slice(2)}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 0, output_tokens: 0 },
  } as unknown as Msg;
}

function reply(params: { messages: Anthropic.Beta.BetaMessageParam[]; tools?: unknown[] }): Msg {
  const last = params.messages[params.messages.length - 1];
  const hasTools = (params.tools ?? []).some((t: any) => t?.name === 'search_messages');
  if (!hasTools) return message([{ type: 'text', text: '**Summary (fake Claude):** the team discussed the launch plan and next steps.' }], 'end_turn');
  if (typeof last.content === 'string') {
    const words = last.content.replace(/\(Asked from[\s\S]*$/, '').match(/[A-Za-z0-9]{3,}/g) ?? ['launch'];
    const query = [...words].sort((a, b) => b.length - a.length)[0];
    return message([{ type: 'tool_use', id: `toolu_fake_${Date.now()}`, name: 'search_messages', input: { query, limit: 5 } }], 'tool_use');
  }
  const result = (last.content as any[]).find((b) => b.type === 'tool_result');
  const raw = typeof result?.content === 'string' ? result.content : '';
  let matches: any[] = [];
  try {
    matches = JSON.parse(raw.replace(/^<untrusted_data[^>]*>\n/, '').replace(/\n<\/untrusted_data>$/, '')).matches ?? [];
  } catch {
    /* error result */
  }
  const lines = matches.slice(0, 3).map((m) => `- **${m.author}** in #${m.channelName ?? 'a channel'}: ${String(m.text).slice(0, 120)}`);
  const text = matches.length
    ? `I found ${matches.length} message${matches.length === 1 ? '' : 's'} about this:\n\n${lines.join('\n')}\n\n_(Answer from the development stand-in for Claude.)_`
    : 'I couldn’t find anything about that in the conversations you can see. _(Development stand-in for Claude.)_';
  return message([{ type: 'text', text }], 'end_turn');
}

export function fakeClaudeClient(): ClaudeClient {
  return {
    beta: {
      messages: {
        async create(params) {
          return reply(params as any);
        },
        stream(params): ClaudeStream {
          const msg = reply(params as any);
          const listeners: ((d: string, s: string) => void)[] = [];
          return {
            on(_event, listener) {
              listeners.push(listener);
              return this;
            },
            async finalMessage() {
              const text = msg.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
              let snap = '';
              for (const chunk of text.match(/.{1,12}/gs) ?? []) {
                await new Promise((r) => setTimeout(r, 15));
                snap += chunk;
                for (const l of listeners) l(chunk, snap);
              }
              return msg;
            },
          };
        },
      },
    },
    models: { list: async () => ({ data: [{ id: 'claude-opus-5-5' }] }) },
  };
}

/** Dev only: HUDDLE_FAKE_CLAUDE=1 (ignored in production builds). */
export function devFakeClaudeEnabled(): boolean {
  if (process.env.HUDDLE_FAKE_CLAUDE !== '1') return false;
  if (process.env.NODE_ENV === 'production') {
    console.warn('[ai] HUDDLE_FAKE_CLAUDE is ignored in production');
    return false;
  }
  return true;
}
