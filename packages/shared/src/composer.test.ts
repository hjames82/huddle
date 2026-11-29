import { describe, expect, it } from 'vitest';
import { DEFAULT_WORKSPACE_SETTINGS as D, mergeSettings } from './types';
import { parseBody } from './format';
import { parseBodyWithGroups } from './people';
import {
  activeChannelQuery,
  activeEmojiQuery,
  allEmoji,
  applyFormat,
  canAddCustomEmoji,
  canDeleteCustomEmoji,
  decodeChannelLinks,
  emojiByName,
  emojiName,
  emojiTokenName,
  encodeChannelLinks,
  extractChannelLinks,
  extractUrls,
  messageToPlain,
  parseInline,
  parseMessage,
  pushRecentEmoji,
  replaceTrigger,
  searchEmoji,
  shortcutFormat,
  type Inline,
} from './composer';

const U = '11111111-2222-3333-4444-555555555555';
const C = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const txt = (text: string): Inline => ({ type: 'text', text });
const para = (src: string) => {
  const b = parseMessage(src);
  expect(b).toHaveLength(1);
  expect(b[0].type).toBe('paragraph');
  return (b[0] as { children: Inline[] }).children;
};

describe('inline formatting', () => {
  it('bold with single and double asterisks', () => {
    expect(parseInline('*hi*')).toEqual([{ type: 'bold', children: [txt('hi')] }]);
    expect(parseInline('**hi there**')).toEqual([{ type: 'bold', children: [txt('hi there')] }]);
    expect(parseInline('a *b* c')).toEqual([txt('a '), { type: 'bold', children: [txt('b')] }, txt(' c')]);
  });
  it('italic and strike', () => {
    expect(parseInline('_it_')).toEqual([{ type: 'italic', children: [txt('it')] }]);
    expect(parseInline('~gone~')).toEqual([{ type: 'strike', children: [txt('gone')] }]);
  });
  it('nests formatting', () => {
    expect(parseInline('*bold _and italic_*')).toEqual([
      { type: 'bold', children: [txt('bold '), { type: 'italic', children: [txt('and italic')] }] },
    ]);
  });
  it('requires word boundaries and non-space edges', () => {
    expect(parseInline('snake_case_name')).toEqual([txt('snake_case_name')]);
    expect(parseInline('2*3*4')).toEqual([txt('2*3*4')]);
    expect(parseInline('* not bold *')).toEqual([txt('* not bold *')]);
    expect(parseInline('a * b')).toEqual([txt('a * b')]);
    expect(parseInline('**')).toEqual([txt('**')]);
    expect(parseInline('~~')).toEqual([txt('~~')]);
  });
  it('unclosed markers stay literal', () => {
    expect(parseInline('*open')).toEqual([txt('*open')]);
    expect(parseInline('_a and *b')).toEqual([txt('_a and *b')]);
  });
  it('does not span lines', () => {
    expect(parseInline('*a\nb*')).toEqual([txt('*a'), { type: 'br' }, txt('b*')]);
  });
  it('inline code is literal', () => {
    expect(parseInline('run `npm *i*` now')).toEqual([txt('run '), { type: 'code', text: 'npm *i*' }, txt(' now')]);
    expect(parseInline('`` and')).toEqual([txt('`` and')]);
    expect(parseInline('a ` b')).toEqual([txt('a ` b')]);
    // a backtick span inside emphasis doesn't end it early
    expect(parseInline('*a `*` b*')).toEqual([{ type: 'bold', children: [txt('a '), { type: 'code', text: '*' }, txt(' b')] }]);
  });
  it('links, with trailing punctuation trimmed', () => {
    expect(parseInline('see https://example.com/a?b=1.')).toEqual([txt('see '), { type: 'link', url: 'https://example.com/a?b=1' }, txt('.')]);
    expect(parseInline('(https://ex.com/x)')).toEqual([txt('('), { type: 'link', url: 'https://ex.com/x' }, txt(')')]);
    expect(parseInline('https://en.wikipedia.org/wiki/Foo_(bar)')).toEqual([{ type: 'link', url: 'https://en.wikipedia.org/wiki/Foo_(bar)' }]);
    expect(parseInline('[docs](https://ex.com/d)')).toEqual([{ type: 'link', url: 'https://ex.com/d', label: 'docs' }]);
    expect(parseInline('javascript:alert(1)')).toEqual([txt('javascript:alert(1)')]);
    expect(parseInline('[x](javascript:alert(1))')).toEqual([txt('[x](javascript:alert(1))')]);
  });
  it('underscores in URLs are not italic', () => {
    expect(parseInline('_see https://x.io/a_b_c_')).toEqual([{ type: 'italic', children: [txt('see '), { type: 'link', url: 'https://x.io/a_b_c' }] }]);
  });
  it('mentions, broadcasts, channels and emoji', () => {
    expect(parseInline(`hi <@${U}> in <#${C}> @here :tada:`)).toEqual([
      txt('hi '),
      { type: 'mention', userId: U },
      txt(' in '),
      { type: 'channel', channelId: C },
      txt(' '),
      { type: 'broadcast', text: '@here' },
      txt(' '),
      { type: 'emoji', name: 'tada' },
    ]);
    expect(parseInline('email@here.com')).toEqual([txt('email@here.com')]);
  });
  it('does not treat times or ratios as emoji', () => {
    expect(parseInline('at 10:30:45')).toEqual([txt('at 10:30:45')]);
    expect(parseInline(':+1: ok')).toEqual([{ type: 'emoji', name: '+1' }, txt(' ok')]);
  });
  it('stays fast and shallow on hostile input', () => {
    const t0 = Date.now();
    parseInline('*a '.repeat(20000));
    parseInline('_'.repeat(40000));
    parseMessage('> '.repeat(5000) + 'x');
    parseInline('*'.repeat(100) + 'x' + '*'.repeat(100));
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

describe('blocks', () => {
  it('plain paragraphs keep line breaks', () => {
    expect(parseMessage('one\ntwo')).toEqual([{ type: 'paragraph', children: [txt('one'), { type: 'br' }, txt('two')] }]);
    expect(parseMessage('a\n\nb').map((b) => b.type)).toEqual(['paragraph', 'paragraph']);
    expect(parseMessage('')).toEqual([]);
  });
  it('fenced code blocks', () => {
    expect(parseMessage('before\n```\nconst *x* = 1;\n```\nafter')).toEqual([
      { type: 'paragraph', children: [txt('before')] },
      { type: 'code', text: 'const *x* = 1;' },
      { type: 'paragraph', children: [txt('after')] },
    ]);
    expect(parseMessage('```inline```')).toEqual([{ type: 'code', text: 'inline' }]);
    expect(parseMessage('```\n> not a quote\n- nor list\n```')).toEqual([{ type: 'code', text: '> not a quote\n- nor list' }]);
    // unclosed fence stays literal
    expect(para('``` nope')).toEqual([txt('``` nope')]);
  });
  it('quotes, including >>> for the rest', () => {
    expect(parseMessage('> quoted *b*\n> more\nafter')).toEqual([
      { type: 'quote', children: [{ type: 'paragraph', children: [txt('quoted '), { type: 'bold', children: [txt('b')] }, { type: 'br' }, txt('more')] }] },
      { type: 'paragraph', children: [txt('after')] },
    ]);
    expect(parseMessage('&gt; escaped')[0].type).toBe('quote');
    const rest = parseMessage('intro\n>>> all\nof this');
    expect(rest[1]).toEqual({ type: 'quote', children: [{ type: 'paragraph', children: [txt('all'), { type: 'br' }, txt('of this')] }] });
    expect(parseMessage('> - item')).toEqual([{ type: 'quote', children: [{ type: 'list', ordered: false, start: 1, items: [[txt('item')]] }] }]);
  });
  it('bulleted lists', () => {
    expect(parseMessage('- one\n• two\n* three')).toEqual([{ type: 'list', ordered: false, start: 1, items: [[txt('one')], [txt('two')], [txt('three')]] }]);
    expect(parseMessage('*not a list*')[0].type).toBe('paragraph');
    expect(parseMessage('-1 degrees')[0].type).toBe('paragraph');
  });
  it('numbered lists keep their start number', () => {
    expect(parseMessage('3. c\n4) d')).toEqual([{ type: 'list', ordered: true, start: 3, items: [[txt('c')], [txt('d')]] }]);
    const mixed = parseMessage('Todo:\n1. _a_\n2. b\nthanks');
    expect(mixed.map((b) => b.type)).toEqual(['paragraph', 'list', 'paragraph']);
  });
  it('round-trips to plain text', () => {
    const body = `*Hi* <@${U}>\n- one\n- two\n> quote\n\`\`\`\ncode\n\`\`\``;
    expect(messageToPlain(body, { userName: () => 'Ada' })).toBe('Hi @Ada\n• one\n• two\nquote\ncode');
    expect(messageToPlain(`<#${C}> :smile:`, { emoji: emojiByName })).toBe('#private-channel 😄');
  });
  it('extracts URLs outside code, de-duplicated', () => {
    const body = 'a https://a.com b https://a.com `https://code.com`\n```\nhttps://block.com\n```\n> https://q.com\n- [x](https://l.com)';
    expect(extractUrls(body)).toEqual(['https://a.com', 'https://q.com', 'https://l.com']);
    expect(extractUrls(body, 2)).toEqual(['https://a.com', 'https://q.com']);
    expect(extractChannelLinks(`<#${C}> and <#${C}>`)).toEqual([C]);
  });
});

describe('parseBody stays backward compatible', () => {
  it('returns the legacy flat segments', () => {
    const segs = parseBody(`**hey** <@${U}> see https://x.io and \`code\` @here`);
    expect(segs.map((s) => s.type)).toEqual(['bold', 'text', 'mention', 'text', 'link', 'text', 'code', 'text', 'broadcast']);
    expect(parseBody('_it_')).toEqual([{ type: 'italic', text: 'it' }]);
  });
  it('flattens new syntax into text', () => {
    expect(parseBody('a ~b~ :smile: <#' + C + '>\nc')).toEqual([{ type: 'text', text: 'a b 😄 #private-channel\nc' }]);
    expect(parseBody('*a _b_*')).toEqual([{ type: 'bold', text: 'a b' }]);
  });
});

describe('integration with other features', () => {
  const G = '99999999-8888-7777-6666-555555555555';
  it('keeps the /shrug output literal (escaped underscore never opens italics)', () => {
    const shrug = '¯\\_(ツ)_/¯';
    expect(parseInline(shrug)).toEqual([txt(shrug)]);
    expect(parseInline(`hi ${shrug}`)).toEqual([txt(`hi ${shrug}`)]);
    expect(parseInline('a \\_b_ c')).toEqual([txt('a \\_b_ c')]);
    expect(parseInline('_a\\_ b_')).toEqual([{ type: 'italic', children: [txt('a\\_ b')] }]);
    expect(parseBody(shrug)).toEqual([{ type: 'text', text: shrug }]);
  });
  it('parses <@&group> user-group mentions', () => {
    expect(parseInline(`ping <@&${G}> and <@${U}>`)).toEqual([
      txt('ping '),
      { type: 'group', groupId: G },
      txt(' and '),
      { type: 'mention', userId: U },
    ]);
    expect(para(`*<@&${G}>* please`)[0]).toEqual({ type: 'bold', children: [{ type: 'group', groupId: G }] });
    expect(messageToPlain(`hey <@&${G}>`, { groupName: () => 'design' })).toBe('hey @design');
    expect(parseInline(`\`<@&${G}>\``)).toEqual([{ type: 'code', text: `<@&${G}>` }]);
  });
  it('legacy parseBodyWithGroups still finds group mentions', () => {
    expect(parseBodyWithGroups(`hi <@&${G}>!`)).toEqual([txt('hi '), { type: 'group', groupId: G }, txt('!')]);
  });
});

describe('emoji', () => {
  it('ships a reasonably complete dataset', () => {
    expect(allEmoji().length).toBeGreaterThan(1500);
    expect(emojiByName('smile')).toBe('😄');
    expect(emojiByName('+1')).toBe('👍');
    expect(emojiByName('thumbsup')).toBe('👍');
    expect(emojiByName('heart')).toBe('❤️');
    expect(emojiByName('tada')).toBe('🎉');
    expect(emojiByName('nope-not-real')).toBeUndefined();
    expect(emojiName('👍')).toBe('+1');
    expect(emojiName('❤')).toBe('heart');
  });
  it('searches by shortcode prefix first', () => {
    const r = searchEmoji('smi', 10);
    expect(r[0].names[0]).toBe('smile');
    expect(r.every((e) => e.names.some((n) => n.includes('smi')) || e.keywords.some((k) => k.startsWith('smi')))).toBe(true);
    expect(searchEmoji(':tada:')[0].emoji).toBe('🎉');
    expect(searchEmoji('')).toEqual([]);
  });
  it('custom tokens and recents', () => {
    expect(emojiTokenName(':party-parrot:')).toBe('party-parrot');
    expect(emojiTokenName('🎉')).toBeNull();
    expect(pushRecentEmoji(['a', 'b', 'c'], 'b', 3)).toEqual(['b', 'a', 'c']);
    expect(pushRecentEmoji(['a', 'b', 'c'], 'd', 3)).toEqual(['d', 'a', 'b']);
  });
  it('who can add and remove custom emoji', () => {
    expect(D.whoCanAddEmoji).toBe('everyone');
    const admins = mergeSettings(D, { whoCanAddEmoji: 'admins' });
    expect(canAddCustomEmoji('member', D)).toBe(true);
    expect(canAddCustomEmoji('guest', D)).toBe(false);
    expect(canAddCustomEmoji('member', admins)).toBe(false);
    expect(canAddCustomEmoji('admin', admins)).toBe(true);
    expect(canDeleteCustomEmoji('member', 'u', { createdBy: 'u' })).toBe(true);
    expect(canDeleteCustomEmoji('member', 'u', { createdBy: 'x' })).toBe(false);
    expect(canDeleteCustomEmoji('owner', 'u', { createdBy: 'x' })).toBe(true);
  });
});

describe('composer editing', () => {
  const st = (value: string, start: number, end = start) => ({ value, start, end });
  it('wraps and unwraps inline formats', () => {
    expect(applyFormat(st('hello world', 0, 5), 'bold')).toEqual({ value: '*hello* world', start: 1, end: 6 });
    expect(applyFormat(st('*hello* world', 1, 6), 'bold')).toEqual({ value: 'hello world', start: 0, end: 5 });
    expect(applyFormat(st('*hello* world', 0, 7), 'bold')).toEqual({ value: 'hello world', start: 0, end: 5 });
    expect(applyFormat(st('hi ', 3), 'italic')).toEqual({ value: 'hi __', start: 4, end: 4 });
    expect(applyFormat(st('say hello ', 4, 10), 'strike').value).toBe('say ~hello~ ');
    expect(applyFormat(st('a\nb', 0, 3), 'bold').value).toBe('*a*\n*b*');
    expect(applyFormat(st('x', 0, 1), 'code').value).toBe('`x`');
  });
  it('multi-line code becomes a code block', () => {
    expect(applyFormat(st('a\nb', 0, 3), 'code').value).toBe('```\na\nb\n```');
    expect(applyFormat(st('see x', 4, 5), 'codeblock').value).toBe('see \n```\nx\n```');
    expect(applyFormat(st('```\nx\n```', 0, 9), 'codeblock').value).toBe('x');
  });
  it('prefixes and un-prefixes lines', () => {
    expect(applyFormat(st('a\nb', 0, 3), 'bullet').value).toBe('- a\n- b');
    expect(applyFormat(st('- a\n- b', 0, 7), 'bullet').value).toBe('a\nb');
    expect(applyFormat(st('a\nb\nc', 2, 5), 'numbered').value).toBe('a\n1. b\n2. c');
    expect(applyFormat(st('quote me', 3), 'quote')).toEqual({ value: '> quote me', start: 5, end: 5 });
    expect(applyFormat(st('', 0), 'bullet')).toEqual({ value: '- ', start: 2, end: 2 });
  });
  it('links', () => {
    expect(applyFormat(st('read docs', 5, 9), 'link', 'ex.com/d').value).toBe('read [docs](https://ex.com/d)');
    expect(applyFormat(st('go ', 3), 'link', 'https://x.io')).toEqual({ value: 'go https://x.io', start: 15, end: 15 });
  });
  it('maps shortcuts', () => {
    const k = (key: string, o: Partial<{ shift: boolean; alt: boolean; code: string; ctrl: boolean }> = {}) =>
      shortcutFormat({ key, code: o.code, metaKey: !o.ctrl, ctrlKey: !!o.ctrl, shiftKey: !!o.shift, altKey: !!o.alt });
    expect(k('b')).toBe('bold');
    expect(k('i', { ctrl: true })).toBe('italic');
    expect(k('X', { shift: true })).toBe('strike');
    expect(k('C', { shift: true })).toBe('code');
    expect(k('Ç', { shift: true, alt: true, code: 'KeyC' })).toBe('codeblock');
    expect(k('*', { shift: true, code: 'Digit8' })).toBe('bullet');
    expect(k('x')).toBeNull();
    expect(shortcutFormat({ key: 'b', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false })).toBeNull();
  });
  it('finds # and : triggers', () => {
    expect(activeChannelQuery('see #gen', 8)).toEqual({ start: 4, query: 'gen' });
    expect(activeChannelQuery('#', 1)).toEqual({ start: 0, query: '' });
    expect(activeChannelQuery('a#gen', 5)).toBeNull();
    expect(activeEmojiQuery('nice :smi', 9)).toEqual({ start: 5, query: 'smi' });
    expect(activeEmojiQuery('nice :s', 7)).toBeNull();
    expect(activeEmojiQuery('10:30', 5)).toBeNull();
    expect(replaceTrigger('hi :smi there', 7, { start: 3, query: 'smi' }, '😄')).toEqual({ value: 'hi 😄 there', start: 6, end: 6 });
  });
  it('encodes and decodes channel links, leaving code alone', () => {
    const chans = [{ id: C, name: 'general' }];
    expect(encodeChannelLinks('see #general and #nope, `#general`', chans)).toBe(`see <#${C}> and #nope, \`#general\``);
    expect(encodeChannelLinks('(#General)', chans)).toBe(`(<#${C}>)`);
    expect(encodeChannelLinks('#general-two', chans)).toBe('#general-two');
    expect(encodeChannelLinks('```\n#general\n```', chans)).toBe('```\n#general\n```');
    expect(decodeChannelLinks(`<#${C}> <#${U}>`, (id) => (id === C ? 'general' : undefined))).toBe(`#general <#${U}>`);
  });
});
