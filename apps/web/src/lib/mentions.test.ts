import { describe, expect, it } from 'vitest';
import { encodeMentions, decodeMentions } from './mentions';

describe('mentions', () => {
  const id = '11111111-2222-3333-4444-555555555555';
  it('round-trips', () => {
    const enc = encodeMentions('hi @Ada Lovelace!', new Map([['Ada Lovelace', id]]));
    expect(enc).toBe(`hi <@${id}>!`);
    const m = new Map([[id, { displayName: 'Ada Lovelace' } as any]]);
    expect(decodeMentions(enc, m).text).toBe('hi @Ada Lovelace!');
  });
});
