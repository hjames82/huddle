/**
 * The comparison pages' small, always-loaded part: which apps we compare (the router needs the slugs and
 * names for /compare/<slug> titles) and Slack's list prices, which the pricing page's savings calculator
 * and "Broken and Slack, side by side" table also show. Everything else (every fact with its source, the
 * copy) is in compare-data.ts, loaded only on /compare pages.
 *
 * Keep the facts here and in compare-data.ts in step with their sources (COMPARE_SOURCES). Re-check them
 * before publishing: competitors change prices and plans often.
 */

/** When every fact on the comparison pages was last checked against its source. */
export const COMPARE_CHECKED = 'December 2026';

export const COMPARE_APPS = [
  { slug: 'slack', name: 'Slack' },
  { slug: 'microsoft-teams', name: 'Microsoft Teams' },
  { slug: 'google-chat', name: 'Google Chat' },
  { slug: 'discord', name: 'Discord' },
  { slug: 'mattermost', name: 'Mattermost' },
  { slug: 'rocket-chat', name: 'Rocket.Chat' },
  { slug: 'zulip', name: 'Zulip' },
  { slug: 'element', name: 'Element' },
] as const;

export type CompareSlug = (typeof COMPARE_APPS)[number]['slug'];

export function compareApp(slug: string) {
  return COMPARE_APPS.find((a) => a.slug === slug) ?? null;
}

/**
 * Slack's published per-user list prices, USD per month: billed yearly and billed monthly.
 * Sources: salesforce.com/slack/pricing and slack.com/pricing/businessplus (checked COMPARE_CHECKED).
 */
export const SLACK_PRICES = {
  pro: { label: 'Slack Pro', year: 7.25, month: 8.75 },
  business: { label: 'Slack Business+', year: 15, month: 18 },
};
