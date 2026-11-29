import { describe, expect, it } from 'vitest';
import { fieldValueProblem, gifCapability, isSafeLink, isWorkingNow, normalizeExpertise, profileCompleteness, tenureLabel, workingHoursSummary, workingHoursToday, type WorkingHours } from './giphy';
import { DEFAULT_WORKSPACE_SETTINGS } from './types';

const wh: WorkingHours = { tz: 'Europe/London', days: [null, ...Array(5).fill({ start: '09:00', end: '18:00' }), null] };

describe('giphy shared helpers', () => {
  it('GIF capability needs a key and the policy', () => {
    expect(gifCapability(DEFAULT_WORKSPACE_SETTINGS, true)).toEqual({ available: true, configured: true, enabled: true, rating: 'pg' });
    expect(gifCapability(DEFAULT_WORKSPACE_SETTINGS, false).available).toBe(false);
    expect(gifCapability({ gifs: { enabled: false, rating: 'g' } }, true).available).toBe(false);
  });
  it('working hours', () => {
    // Monday 2026-11-30 10:00 London (UTC+0 in winter)
    expect(isWorkingNow(wh, null, new Date('2026-11-30T10:00:00Z'))).toBe(true);
    expect(isWorkingNow(wh, null, new Date('2026-11-30T19:00:00Z'))).toBe(false);
    expect(isWorkingNow(wh, null, new Date('2026-11-29T10:00:00Z'))).toBe(false); // Sunday
    expect(workingHoursToday(wh, null, new Date('2026-11-30T10:00:00Z'))).toBe('9–6');
    expect(workingHoursSummary(wh)).toBe('Mon–Fri 9–6');
    const night: WorkingHours = { tz: 'UTC', days: [null, { start: '22:00', end: '06:00' }, null, null, null, null, null] };
    expect(isWorkingNow(night, null, new Date('2026-11-30T23:00:00Z'))).toBe(true); // Monday night
    expect(isWorkingNow(night, null, new Date('2026-12-01T05:00:00Z'))).toBe(true); // Tuesday early = Monday shift
  });
  it('tenure label', () => {
    expect(tenureLabel('2025-03-04', new Date('2026-11-29T00:00:00Z'))).toBe('Joined Mar 2025 · 1 year 8 months');
    expect(tenureLabel('2026-11-02', new Date('2026-11-29T00:00:00Z'))).toBe('Joined Nov 2026 · new this month');
    expect(tenureLabel('2027-04-01', new Date('2026-11-29T00:00:00Z'))).toBe('Starts Apr 2027');
  });
  it('links, expertise and field values', () => {
    expect(isSafeLink('https://a.com/x')).toBe(true);
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://a.com', 'https://u:p@a.com', '//a.com']) expect(isSafeLink(bad)).toBe(false);
    expect(normalizeExpertise([' Go ', 'go', '#Rust', ''])).toEqual(['Go', 'Rust']);
    const sel = { name: 'Team', type: 'select' as const, options: ['A'] };
    expect(fieldValueProblem(sel, 'A')).toBeNull();
    expect(fieldValueProblem(sel, 'B')).not.toBeNull();
    expect(fieldValueProblem({ name: 'D', type: 'date', options: [] }, '2025-13-01')).not.toBeNull();
  });
  it('completeness', () => {
    const c = profileCompleteness({ avatarUrl: null, title: 'x', timezone: null }, null);
    expect(c).toMatchObject({ done: 1, total: 6 });
  });
});
