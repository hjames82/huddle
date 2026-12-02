import { describe, expect, it } from 'vitest';
import { PLAN_PRICES } from '@huddle/shared';
import { COMPARE_APPS, SLACK_PRICES } from '../../home/compare-core';
import { APPS, BROKEN, COMPARE_SOURCES, MISSING, ROWS, exampleCost } from '../../home/compare-data';
import { COMPETITOR } from '../../home/plans';

describe('comparison data (/compare)', () => {
  it('has data for every app the router knows', () => {
    expect(MISSING).toEqual([]);
    expect(APPS.map((a) => a.slug)).toEqual(COMPARE_APPS.map((a) => a.slug));
  });

  it('cites an existing source for every fact, and only https sources for other products', () => {
    for (const a of [BROKEN, ...APPS]) {
      for (const r of ROWS) {
        const f = a.facts[r.key];
        if (!f) continue; // shown as "—": not verified
        expect(f.src.length, `${a.slug}.${r.key}`).toBeGreaterThan(0);
        for (const k of f.src) expect(COMPARE_SOURCES[k], `${a.slug}.${r.key}: ${k}`).toBeDefined();
      }
      expect(a.cost.src.length).toBeGreaterThan(0);
      for (const k of a.cost.src) expect(COMPARE_SOURCES[k]).toBeDefined();
    }
    for (const [k, s] of Object.entries(COMPARE_SOURCES)) {
      if (k.startsWith('b-')) expect(s.url.startsWith('/'), k).toBe(true);
      else expect(s.url.startsWith('https://'), k).toBe(true);
    }
  });

  it('uses the same Slack prices as the pricing page, and Broken’s own prices', () => {
    expect(COMPETITOR.pro).toEqual(SLACK_PRICES.pro);
    expect(COMPETITOR.business).toEqual(SLACK_PRICES.business);
    expect(BROKEN.cost.perUser).toBe(PLAN_PRICES.pro.year);
    expect(BROKEN.facts.price!.short).toContain(`$${PLAN_PRICES.pro.year}`);
  });

  it('works out the 25-person, 10-guest example', () => {
    expect(exampleCost(BROKEN.cost)).toEqual([25 * PLAN_PRICES.pro.year * 12, 25 * PLAN_PRICES.pro.year * 12]);
    const slack = APPS.find((a) => a.slug === 'slack')!;
    expect(exampleCost(slack.cost)).toEqual([Math.round(25 * 7.25 * 12), Math.round(35 * 7.25 * 12)]);
    const mm = APPS.find((a) => a.slug === 'mattermost')!;
    expect(exampleCost(mm.cost)).toEqual([4200, 4200]); // guests use a paid seat
    expect(exampleCost(APPS.find((a) => a.slug === 'element')!.cost)).toBeNull(); // no public price
  });
});
