import { describe, expect, it } from 'vitest';
import {
  canClosePoll,
  canEditBookmarks,
  canvasTaskItems,
  canvasToMarkdown,
  canvasToText,
  extractCollabLinks,
  isSafeBookmarkUrl,
  itemMatches,
  listToCsv,
  parseCollabLink,
  pollMyVotes,
  voteBlocker,
  type CanvasNode,
  type ListColumn,
  type Poll,
} from './collab';

const W = '11111111-1111-4111-8111-111111111111';
const C = '22222222-2222-4222-8222-222222222222';

describe('collab helpers', () => {
  it('parses canvas/list links on any host', () => {
    expect(parseCollabLink(`https://chat.example.com/w/${W}/canvas/${C}`)).toEqual({ workspaceId: W, kind: 'canvas', id: C });
    expect(parseCollabLink(`huddle://w/${W}/list/${C}?x=1`)).toEqual({ workspaceId: W, kind: 'list', id: C });
    expect(parseCollabLink('https://example.com/w/x/canvas/y')).toBeNull();
    expect(extractCollabLinks(`see https://a.b/w/${W}/canvas/${C} and https://a.b/w/${W}/canvas/${C}`)).toHaveLength(1);
  });

  it('poll rules', () => {
    const p = { createdBy: 'u1', closedAt: null, closesAt: null, anonymous: false, myVotes: undefined, options: [{ id: 'o1', text: 'A', count: 1, voterIds: ['u2'] }] } as unknown as Poll;
    expect(canClosePoll('member', 'u1', p)).toBe(true);
    expect(canClosePoll('member', 'u2', p)).toBe(false);
    expect(canClosePoll('admin', 'u2', p)).toBe(true);
    expect(pollMyVotes(p, 'u2')).toEqual(['o1']);
    expect(voteBlocker(p, { isMember: true, isArchived: false })).toBeNull();
    expect(voteBlocker({ closedAt: null, closesAt: new Date(Date.now() - 1000).toISOString() }, { isMember: true, isArchived: false })).toMatch(/closed/);
    expect(voteBlocker(p, { isMember: false, isArchived: false })).toMatch(/Join/);
  });

  it('bookmark permissions and safe links', () => {
    const ch = { isMember: true, isArchived: false, createdBy: 'boss' };
    expect(canEditBookmarks('member', 'u', ch, 'members')).toBe(true);
    expect(canEditBookmarks('guest', 'u', ch, 'members')).toBe(false);
    expect(canEditBookmarks('member', 'u', ch, 'managers')).toBe(false);
    expect(canEditBookmarks('member', 'boss', ch, 'managers')).toBe(true);
    expect(canEditBookmarks('admin', 'u', ch, 'managers')).toBe(true);
    expect(canEditBookmarks('admin', 'u', { ...ch, isMember: false }, 'members')).toBe(false);
    expect(isSafeBookmarkUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeBookmarkUrl('https://x.test')).toBe(true);
  });

  it('canvas text, Markdown and checklist order', () => {
    const doc: CanvasNode = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Plan' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Hi ' }, { type: 'mention', attrs: { id: 'x', label: 'Ada' } }, { type: 'text', text: ' see ', marks: [{ type: 'italic' }] }, { type: 'text', text: 'docs', marks: [{ type: 'link', attrs: { href: 'https://d.test' } }] }] },
        { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }] }, { type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two' }] }] }] },
        { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'let a = 1;' }] },
        { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'H' }] }] }] }, { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'v' }] }] }] }] },
      ],
    };
    const md = canvasToMarkdown(doc);
    expect(md).toContain('# Plan');
    expect(md).toContain('Hi @Ada _see_ [docs](https://d.test)');
    expect(md).toContain('- [x] one');
    expect(md).toContain('- [ ] two');
    expect(md).toContain('```ts\nlet a = 1;\n```');
    expect(md).toContain('| H |\n| --- |\n| v |');
    expect(canvasToText(doc)).toContain('Hi @Ada');
    expect(canvasTaskItems(doc).map((t) => t.attrs?.checked)).toEqual([true, false]);
  });

  it('list filters and CSV', () => {
    const cols: ListColumn[] = [
      { id: 'n', name: 'Name', type: 'text' },
      { id: 's', name: 'Status', type: 'select', options: [{ id: 'a', label: 'Open', color: 'blue' }] },
    ];
    const item = { values: { n: 'Fix, "quotes"', s: 'a' } };
    expect(itemMatches(cols, item, [{ columnId: 's', op: 'is', value: 'a' }])).toBe(true);
    expect(itemMatches(cols, item, [{ columnId: 's', op: 'empty' }])).toBe(false);
    expect(itemMatches(cols, item, [], 'open')).toBe(true);
    expect(listToCsv(cols, [item, { values: { n: '@cmd' } }])).toBe('Name,Status\r\n"Fix, ""quotes""",Open\r\n"\'@cmd",\r\n');
  });
});
