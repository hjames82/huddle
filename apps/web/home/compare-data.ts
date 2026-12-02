/**
 * Broken vs the rest: every fact on /compare and /compare/<slug>, with the source it came from.
 *
 * Rules for this file (the pages show "Last checked <COMPARE_CHECKED> · Sources" from it):
 *  - Every competitor fact names at least one source in COMPARE_SOURCES (official pages first; a third-party
 *    page is marked `third: true` and the copy says "reported"). Checked on 2 December 2026 through search
 *    results from those pages (the pages themselves couldn't be fetched from the build sandbox).
 *  - Anything we couldn't verify is `null` (shown as "—", "not verified"), never a guess.
 *  - Broken's own facts must match the product: README.md, DEPLOY.md, docs/, and the prices in
 *    packages/shared/src/billing.ts (still draft prices). Their sources are pages on this site.
 *  - Name other products in plain text only: no logos, no disparagement.
 *
 * Loaded only by home-compare.ts (the /compare pages), so the rest of the website doesn't carry it.
 */
import { PLAN_PRICES, FREE_MEMBER_LIMIT } from '../../../packages/shared/src/billing';
import { COMPARE_APPS, SLACK_PRICES, type CompareSlug } from './compare-core';

export interface Source {
  label: string;
  url: string;
  /** Not the vendor's own page. */
  third?: boolean;
}

/** One table cell: the short form is used in the hub's matrix, the long form on the per-app page. */
export interface Fact {
  short: string;
  long?: string;
  /** Keys of COMPARE_SOURCES. */
  src: string[];
  /** How the matrix marks it: a clear yes, a no, or neither. */
  mark?: 'yes' | 'no';
}

export type Row =
  | 'price'
  | 'free'
  | 'selfHost'
  | 'external'
  | 'quiet'
  | 'triage'
  | 'tasks'
  | 'calls'
  | 'admin'
  | 'sso'
  | 'export'
  | 'ai'
  | 'license';

export const ROWS: { key: Row; label: string; matrix?: boolean }[] = [
  { key: 'price', label: 'Paid plans (per user / month)', matrix: true },
  { key: 'free', label: 'Free plan', matrix: true },
  { key: 'selfHost', label: 'Run it yourself', matrix: true },
  { key: 'external', label: 'Guests, clients and other companies', matrix: true },
  { key: 'quiet', label: 'Notification scheduling and quiet hours', matrix: true },
  { key: 'triage', label: 'Triage inbox', matrix: true },
  { key: 'tasks', label: 'Tasks and owners in messages' },
  { key: 'calls', label: 'Calls and huddles' },
  { key: 'admin', label: 'Admin policy controls' },
  { key: 'sso', label: 'SSO and SCIM', matrix: true },
  { key: 'export', label: 'Data export' },
  { key: 'ai', label: 'AI features and their cost', matrix: true },
  { key: 'license', label: 'Open source and licence', matrix: true },
];

/** The 25-person team with 10 guests in the pricing example. */
export const EXAMPLE = { members: 25, guests: 10 };

export interface Cost {
  /** Plan used for the example. */
  plan: string;
  /** USD per paid user per month, billed yearly. null = no published price we could verify. */
  perUser: number | null;
  /** How the 10 guests are billed. */
  guests: 'free' | 'billed' | 'slack' | 'unknown';
  /** Flat price regardless of size (Discord, free self-hosted editions). */
  flat?: number;
  note: string;
  src: string[];
}

export interface AppCompare {
  slug: CompareSlug | 'broken';
  name: string;
  /** Who makes it, plainly. */
  maker: string;
  bestFor: string;
  /** Who should pick Broken instead (this app's page). */
  brokenFor?: string;
  facts: Record<Row, Fact | null>;
  stronger?: string[];
  different?: string[];
  migration?: string;
  cost: Cost;
}

export const COMPARE_SOURCES: Record<string, Source> = {
  // Broken (this site and the product docs)
  'b-pricing': { label: 'Broken pricing (draft prices)', url: '/pricing' },
  'b-selfhost': { label: 'Broken self-hosting guide', url: '/docs/selfhost' },
  'b-clients': { label: 'Broken Help: client channels', url: '/help/client-channels' },
  'b-notify': { label: 'Broken Help: notifications', url: '/help/notifications' },
  'b-today': { label: 'Broken Help: Today', url: '/help/today' },
  'b-actions': { label: 'Broken features: getting things done', url: '/features/actions' },
  'b-huddles': { label: 'Broken Help: huddles', url: '/help/huddles' },
  'b-admin': { label: 'Broken features: admin', url: '/features/admin' },
  'b-sso': { label: 'Broken Help: single sign-on', url: '/help/single-sign-on' },
  'b-export': { label: 'Broken Help: retention and exports', url: '/help/retention-and-exports' },
  'b-import': { label: 'Broken Help: import from Slack', url: '/help/import-from-slack' },
  'b-dev': { label: 'Broken for developers (API and MCP)', url: '/for-developers' },

  // Slack
  'slack-pricing': { label: 'Slack pricing (salesforce.com)', url: 'https://www.salesforce.com/slack/pricing/' },
  'slack-bplus': { label: 'Slack Business+ plan', url: 'https://slack.com/pricing/businessplus' },
  'slack-updates': { label: 'Slack Help: updates to feature availability and pricing', url: 'https://slack.com/help/articles/39264531104275' },
  'slack-june25': { label: 'Slack blog: June 2025 pricing and packaging', url: 'https://slack.com/blog/news/june-2025-pricing-and-packaging-announcement' },
  'slack-free': { label: 'Slack Help: feature limitations on the free version', url: 'https://slack.com/help/articles/27204752526611' },
  'slack-guests': { label: 'Slack Help: understand guest roles', url: 'https://slack.com/help/articles/202518103' },
  'slack-billing': { label: 'Slack Help: fair billing policy', url: 'https://slack.com/help/articles/218915077' },
  'slack-connect': { label: 'Slack Help: Slack Connect guide', url: 'https://slack.com/help/articles/115004151203' },
  'slack-dnd': { label: 'Slack Help: pause your notifications', url: 'https://slack.com/help/articles/214908388' },
  'slack-dnd-default': { label: 'Slack Help: set default Do Not Disturb hours', url: 'https://slack.com/help/articles/214888418' },
  'slack-export': { label: 'Slack Help: export your workspace data', url: 'https://slack.com/help/articles/201658943' },

  // Microsoft Teams
  'ms-teams-compare': { label: 'Microsoft: compare Teams options', url: 'https://www.microsoft.com/en-us/microsoft-teams/compare-microsoft-teams-options' },
  'ms-365-2026': { label: 'The Register: Microsoft 365 prices rise in 2026', url: 'https://www.theregister.com/2025/12/05/microsoft_365_prices_up_2026', third: true },
  'ms-shared': { label: 'Microsoft Learn: shared channels in Teams', url: 'https://learn.microsoft.com/en-us/microsoftteams/shared-channels' },
  'ms-direct': { label: 'Microsoft Learn: collaborate with external participants (B2B direct connect)', url: 'https://learn.microsoft.com/en-us/microsoft-365/solutions/collaborate-teams-direct-connect' },
  'ms-external': { label: 'Microsoft Learn: plan external collaboration', url: 'https://learn.microsoft.com/en-us/microsoft-365/solutions/plan-external-collaboration' },
  'ms-copilot': { label: 'Microsoft 365 Copilot pricing', url: 'https://www.microsoft.com/en-us/microsoft-365-copilot/pricing' },
  'ms-copilot-biz': { label: 'Microsoft 365 blog: Copilot Business', url: 'https://www.microsoft.com/en-us/microsoft-365/blog/2025/12/02/microsoft-365-copilot-business-the-future-of-work-for-small-businesses/' },
  'ms-copilot-chat': { label: 'Microsoft 365 Copilot Chat', url: 'https://www.microsoft.com/en-us/microsoft-365/copilot/chat' },

  // Google Chat / Workspace
  'gw-pricing': { label: 'Google Workspace pricing', url: 'https://workspace.google.com/pricing' },
  'gw-flexible': { label: 'Google Workspace Admin Help: AI features and pricing updates', url: 'https://support.google.com/a/answer/15400543' },
  'gchat-guests': { label: 'Google Chat Help: invite external guests', url: 'https://support.google.com/chat/answer/16997417' },
  'gw-external': { label: 'Google Workspace Admin: chatting with external users and guest accounts', url: 'https://knowledge.workspace.google.com/admin/chat/chatting-with-external-users' },
  'gw-guest-blog': { label: 'Google Workspace Updates: introducing guest accounts (March 2026)', url: 'https://workspaceupdates.googleblog.com/2026/03/introducing-guest-accounts.html' },
  'gw-sso': { label: 'Google Workspace Admin: about SSO', url: 'https://knowledge.workspace.google.com/admin/apps/about-sso' },
  'gw-export': { label: 'Google Workspace Admin: export all your organization’s data', url: 'https://support.google.com/a/answer/14339894' },
  'gw-vault': { label: 'Google Vault Help: export contents', url: 'https://support.google.com/vault/answer/6099459' },

  // Discord
  'dc-what': { label: 'Discord Support: what is Discord?', url: 'https://support.discord.com/hc/articles/360045138571' },
  'dc-nitro': { label: 'eesel.ai: Discord pricing in 2026', url: 'https://eesel.ai/blog/discord-pricing', third: true },
  'dc-perms': { label: 'Discord developer docs: permissions', url: 'https://docs.discord.com/developers/topics/permissions' },
  'dc-stage': { label: 'Discord Support: Stage channels FAQ', url: 'https://support.discord.com/hc/articles/1500005513722' },
  'dc-data': { label: 'Discord Support: request a copy of your data', url: 'https://support.discord.com/hc/en-us/articles/360004027692' },
  'dc-tos': { label: 'Discord Terms of Service', url: 'https://discord.com/terms' },

  // Mattermost
  'mm-plans': { label: 'Mattermost docs: plans', url: 'https://docs.mattermost.com/product-overview/plans' },
  'mm-pricing': { label: 'Mattermost pricing', url: 'https://mattermost.com/pricing/' },
  'mm-g2': { label: 'G2: Mattermost pricing', url: 'https://www.g2.com/products/mattermost/pricing', third: true },
  'mm-editions': { label: 'Mattermost docs: editions and offerings', url: 'https://docs.mattermost.com/product-overview/editions-and-offerings' },
  'mm-guests': { label: 'Mattermost docs: guest accounts', url: 'https://docs.mattermost.com/administration-guide/onboard/guest-accounts' },
  'mm-calls': { label: 'Mattermost docs: Calls deployment guide', url: 'https://docs.mattermost.com/administration-guide/configure/calls-deployment-guide.html' },
  'mm-saml': { label: 'Mattermost docs: SAML single sign-on', url: 'https://docs.mattermost.com/administration-guide/onboard/sso-saml' },
  'mm-license': { label: 'Mattermost docs: business and licensing FAQ', url: 'https://docs.mattermost.com/product-overview/faq-license' },
  'mm-slack': { label: 'Mattermost docs: migrate from Slack', url: 'https://docs.mattermost.com/administration-guide/onboard/migrate-from-slack.html' },

  // Rocket.Chat
  'rc-pricing': { label: 'Rocket.Chat pricing', url: 'https://rocket.chat/pricing/' },
  'rc-plans': { label: 'Rocket.Chat docs: our plans', url: 'https://docs.rocket.chat/our-plans' },
  'rc-guests': { label: 'Rocket.Chat docs: manage guest users', url: 'https://docs.rocket.chat/docs/guest-users' },
  'rc-federation': { label: 'Rocket.Chat docs: configure Matrix federation', url: 'https://docs.rocket.chat/docs/federation-configuration' },
  'rc-auth': { label: 'Rocket.Chat docs: authentication and identity management FAQ', url: 'https://docs.rocket.chat/docs/identity-management-faq' },
  'rc-overview': { label: 'Rocket.Chat docs: overview', url: 'https://docs.rocket.chat/about-rocket.chat/rocket.chat-overview' },
  'rc-slack': { label: 'Rocket.Chat docs: import from Slack', url: 'https://docs.rocket.chat/docs/import-from-slack' },

  // Zulip
  'zu-plans': { label: 'Zulip plans and pricing', url: 'https://zulip.com/plans/' },
  'zu-billing': { label: 'Zulip Help: Zulip Cloud billing', url: 'https://zulip.com/help/zulip-cloud-billing' },
  'zu-selfhost': { label: 'Zulip: self-hosting', url: 'https://zulip.com/self-hosting/' },
  'zu-roles': { label: 'Zulip Help: user roles', url: 'https://zulip.com/help/user-roles' },
  'zu-inbox': { label: 'Zulip Help: inbox', url: 'https://zulip.com/help/inbox' },
  'zu-migrate': { label: 'Zulip Help: migrating from other chat tools', url: 'https://zulip.com/help/migrating-from-other-chat-tools' },

  // Element
  'el-pricing': { label: 'Element pricing', url: 'https://element.io/pricing' },
  'el-agpl': { label: 'Element blog: a new home and license (AGPL) for Synapse', url: 'https://element.io/blog/element-to-adopt-agplv3/' },
  'el-synapse': { label: 'Synapse on GitHub (element-hq)', url: 'https://github.com/element-hq/synapse' },
  'el-call': { label: 'Element blog: Element Call', url: 'https://element.io/blog/element-call-redefining-conferencing-for-privacy-scale-and-sovereignty/' },
  'el-guests': { label: 'Element Server Suite docs: setting up Element Call (guest access)', url: 'https://ems-docs.element.io/books/element-server-suite-classic-documentation-lts-2504/page/setting-up-element-call' },
};

const usd = (n: number) => '$' + (Number.isInteger(n) ? String(n) : n.toFixed(2));
const P = PLAN_PRICES;

export const BROKEN: AppCompare = {
  slug: 'broken',
  name: 'Broken',
  maker: 'Broken (broken.team)',
  bestFor: 'Teams of 5 to a few hundred who want calmer chat: clear asks, quiet evenings, clients in the same app, and a bill that doesn’t grow with every guest.',
  facts: {
    price: {
      short: `Pro ${usd(P.pro.year)} · Business ${usd(P.business.year)}`,
      long: `Pro ${usd(P.pro.year)} and Business ${usd(P.business.year)} per member a month billed yearly (${usd(P.pro.month)} / ${usd(P.business.month)} monthly). Guests, clients and bots are free. Proposed prices.`,
      src: ['b-pricing'],
    },
    free: {
      short: `Up to ${FREE_MEMBER_LIMIT} members, unlimited history`,
      long: `Free for up to ${FREE_MEMBER_LIMIT} members with unlimited message history, huddles for up to 4 people, and 10 GB of files.`,
      src: ['b-pricing'],
      mark: 'yes',
    },
    selfHost: { short: 'Yes, free, every feature', long: 'Run it on your own server with Docker: every feature, no member limit, $0. Or use our cloud at broken.team.', src: ['b-selfhost', 'b-pricing'], mark: 'yes' },
    external: {
      short: 'Client channels with built-in walls; guests free',
      long: 'Guests see only the channels they’re invited to. Client channels: each client sees your team and their own company, never other clients, enforced on the server everywhere (history, search, notifications, API). Staff can preview a channel as a client. One workspace: there’s no org-to-org channel sharing like Slack Connect.',
      src: ['b-clients'],
      mark: 'yes',
    },
    quiet: {
      short: 'Quiet hours by default; “deliver at 9:00 their time”',
      long: 'New members get notifications 9:00–18:00 on weekdays in their own time zone by default. Message someone outside their hours and Broken offers to deliver it when they’re back; Send now is always there. Do Not Disturb with schedules.',
      src: ['b-notify'],
      mark: 'yes',
    },
    triage: { short: 'Today: Done, Snooze, Undo', long: 'Today lists unread DMs, mentions, thread replies and due reminders. Clear it like email: Done, Snooze, Undo, with j/k/e/s on the web and swipes on mobile.', src: ['b-today'], mark: 'yes' },
    tasks: {
      short: 'Action items with owners, due dates, receipts',
      long: 'Tag a message Action needed or Needs reply, assign people and a due date; each ticks their own Done. Read receipts only on messages that ask for them (“Seen by 18 of 24”).',
      src: ['b-actions'],
      mark: 'yes',
    },
    calls: { short: 'Huddles: audio, video, screen share', long: 'Huddles with audio, video and screen sharing in any channel or DM (up to 4 people on Free, 50 on Pro), on a media server we run, not a third party. Short video and audio clips.', src: ['b-huddles', 'b-pricing'] },
    admin: { short: 'Plain-language policies with defaults', long: 'Every policy is a plain-language switch with a sensible default, plus presets, approval requests for new channels and invites, retention, legal holds and an audit log.', src: ['b-admin'] },
    sso: { short: `Business, ${usd(P.business.year)}`, long: `SAML 2.0 and OpenID Connect single sign-on plus SCIM 2.0 on Business (${usd(P.business.year)} per member a month, yearly). Included free when you host it yourself.`, src: ['b-sso', 'b-pricing'] },
    export: { short: 'Full ZIP with files, any time', long: 'Owners export the whole workspace as a Slack-format ZIP with files (DMs optional) and per-channel CSVs. Everyone can download their own data.', src: ['b-export'], mark: 'yes' },
    ai: {
      short: 'Optional; your own Anthropic key, no markup',
      long: 'Summaries, Catch me up and Ask Broken AI run on your workspace’s own Anthropic API key, so Anthropic bills you directly and we add nothing. Admins set hourly limits or turn it off. Broken is also an MCP server for Claude and other AI apps.',
      src: ['b-pricing', 'b-dev'],
    },
    license: { short: 'Not open source; self-hosting is free', long: 'Broken isn’t published under an open-source licence. The self-hosted edition is free.', src: ['b-selfhost'] },
  },
  cost: { plan: 'Pro, billed yearly', perUser: P.pro.year, guests: 'free', note: 'Guests and bots are free on every plan.', src: ['b-pricing'] },
};

export const APPS: AppCompare[] = [
  {
    slug: 'slack',
    name: 'Slack',
    maker: 'Salesforce',
    bestFor: 'Companies that live in the Slack ecosystem: thousands of apps, Slack Connect with partners who are already on Slack, and Salesforce in the same place.',
    brokenFor: 'Teams that want Slack’s everyday features at a fraction of the price, with clients and guests free, quiet hours on by default, and the option to run it themselves.',
    facts: {
      price: {
        short: `Pro ${usd(SLACK_PRICES.pro.year)} · Business+ ${usd(SLACK_PRICES.business.year)}`,
        long: `Pro ${usd(SLACK_PRICES.pro.year)} and Business+ ${usd(SLACK_PRICES.business.year)} per user a month billed yearly (${usd(SLACK_PRICES.pro.month)} / ${usd(SLACK_PRICES.business.month)} monthly). Enterprise+: contact sales.`,
        src: ['slack-pricing', 'slack-bplus'],
      },
      free: { short: '90 days of history; 1:1 huddles', long: 'The free plan shows the last 90 days of messages and files, and huddles are one-to-one only.', src: ['slack-free'] },
      selfHost: { short: 'No (cloud service)', src: ['slack-pricing'], mark: 'no' },
      external: {
        short: 'Slack Connect; multi-channel guests billed',
        long: 'Slack Connect shares channels between organizations (each normally on a paid plan; up to 250 organizations in a channel). Multi-channel guests are billed as members; single-channel guests are free, up to 5 per paid member. Guests need a paid plan.',
        src: ['slack-connect', 'slack-guests', 'slack-billing'],
      },
      quiet: { short: 'Notification schedules; admin default DND', long: 'People set a notification schedule and Do Not Disturb; workspace admins can set default Do Not Disturb hours.', src: ['slack-dnd', 'slack-dnd-default'], mark: 'yes' },
      triage: null,
      tasks: null,
      calls: { short: 'Huddles (1:1 on Free)', long: 'Huddles for audio and video calls; one-to-one only on the free plan.', src: ['slack-free'] },
      admin: { short: 'Admin settings; org-wide policies on Enterprise', long: 'Workspace owners and admins manage settings such as default Do Not Disturb hours; org owners on Enterprise plans can set them as org-wide policies.', src: ['slack-dnd-default'] },
      sso: { short: `Business+, ${usd(SLACK_PRICES.business.year)}`, long: `SAML single sign-on and SCIM provisioning on Business+ (${usd(SLACK_PRICES.business.year)} per user a month, yearly) and above.`, src: ['slack-bplus', 'slack-updates'] },
      export: {
        short: 'Public channels; all channels on request (Business+)',
        long: 'Free and Pro owners and admins export public channels (JSON). Business+ owners can apply to export all channels and DMs. Exports contain links to files, not the files.',
        src: ['slack-export'],
      },
      ai: {
        short: 'Included; more on Business+',
        long: 'Paid plans include AI summaries of conversations and threads and huddle notes. Business+ and Enterprise+ add advanced AI such as the Slackbot agent, AI search and recaps. It’s part of the plan price; admins can turn AI off but the price doesn’t change.',
        src: ['slack-june25', 'slack-updates', 'slack-bplus'],
      },
      license: { short: 'Proprietary', src: ['slack-pricing'], mark: 'no' },
    },
    stronger: [
      'The biggest app ecosystem and integrations of any team chat.',
      'Slack Connect: shared channels and DMs with other companies that already use Slack (Broken’s client channels live inside one workspace).',
      'Advanced AI built into Business+ and Enterprise+, including an agent and AI search.',
      'Enterprise depth: org-wide policies across many workspaces, enterprise search and a long track record with large companies.',
    ],
    different: [
      'A Today inbox you clear like email, instead of hunting through channels.',
      'Quiet hours on by default, and messages that wait for the recipient’s working hours.',
      'Asks with owners, due dates and opt-in read receipts, built into the message.',
      'Clients and guests are free, and client channels keep each client away from the others.',
      `SSO and SCIM on Business at ${usd(P.business.year)}, not ${usd(SLACK_PRICES.business.year)}; or free when you host it yourself.`,
      'Full exports with the files themselves, on every plan.',
    ],
    migration: 'Broken imports a Slack export ZIP: channels, threads, reactions, pins and files, with a preview before anything is imported. People are matched by email and claim their history when they join, and re-importing never duplicates. Business+ exports that include private channels and DMs come across too. <a class="textlink" href="/help/import-from-slack">How to import from Slack</a>.',
    cost: {
      plan: 'Pro, billed yearly',
      perUser: SLACK_PRICES.pro.year,
      guests: 'slack',
      note: 'Single-channel guests are free (up to 5 per paid member); multi-channel guests are billed as members, so the range covers both.',
      src: ['slack-pricing', 'slack-guests', 'slack-billing'],
    },
  },
  {
    slug: 'microsoft-teams',
    name: 'Microsoft Teams',
    maker: 'Microsoft',
    bestFor: 'Organizations already on Microsoft 365, where chat, meetings, Office files and Entra ID identity come in one licence.',
    brokenFor: 'Teams that want focused chat rather than a whole office suite, with simple client channels and quiet hours by default.',
    facts: {
      price: {
        short: 'Teams Essentials $4; in Microsoft 365 plans',
        long: 'Teams Essentials is $4 per user a month, paid yearly. Teams also comes in Microsoft 365 business plans, whose prices rose in July 2026 (reported: Business Basic $7, Business Standard $14).',
        src: ['ms-teams-compare', 'ms-365-2026'],
      },
      free: { short: 'Free Teams: 60-minute group meetings', long: 'The free version limits group meetings to 60 minutes and 100 participants.', src: ['ms-teams-compare'] },
      selfHost: { short: 'No (Microsoft cloud)', src: ['ms-teams-compare'], mark: 'no' },
      external: {
        short: 'Guests per team; shared channels via B2B direct connect',
        long: 'Guest access adds an outside person to a whole team. Shared channels use B2B direct connect: people keep their own organization’s account, but both organizations must set it up in Microsoft Entra (off by default), and the host’s conditional access applies.',
        src: ['ms-shared', 'ms-direct', 'ms-external'],
      },
      quiet: null,
      triage: null,
      tasks: null,
      calls: { short: 'Meetings and calls', long: 'Meetings and calls are core to Teams; free Teams caps group meetings at 60 minutes.', src: ['ms-teams-compare'] },
      admin: { short: 'Teams admin + Microsoft Entra policies', long: 'External access, guest access and cross-tenant settings are managed with Microsoft Entra and Teams policies.', src: ['ms-direct', 'ms-external'] },
      sso: { short: 'Your Microsoft Entra ID tenant', long: 'People sign in with Microsoft Entra ID, which also governs external access.', src: ['ms-external'] },
      export: null,
      ai: {
        short: 'Copilot Chat free; Copilot in Teams $21',
        long: 'Copilot Chat is included with eligible Microsoft 365 plans. Copilot in Teams and the Office apps needs Microsoft 365 Copilot Business: $21 per user a month list (shown at $18 on a yearly promotion).',
        src: ['ms-copilot', 'ms-copilot-biz', 'ms-copilot-chat'],
      },
      license: { short: 'Proprietary', src: ['ms-teams-compare'], mark: 'no' },
    },
    stronger: [
      'Office, SharePoint, OneDrive and Outlook in the same suite, with Entra ID identity already in place.',
      'Meetings and calling at enterprise scale.',
      'Enterprise reach and compliance tooling across the whole Microsoft tenant.',
      'Copilot across Teams and the Office apps (as a paid add-on).',
    ],
    different: [
      'Built for chat first: a Today inbox, threads that stay tidy and no suite to set up.',
      'Client channels set up in a couple of clicks, without cross-tenant configuration on both sides.',
      'Quiet hours by default and delivery that waits for working hours.',
      'Asks with owners and due dates inside the message.',
      'Run it yourself if you need to, at no cost.',
    ],
    migration: 'There’s no Teams importer in Broken yet. You can start fresh and keep Teams read-only while you switch, or talk to us about moving history across.',
    cost: { plan: 'Teams Essentials, paid yearly', perUser: 4, guests: 'unknown', note: 'Guest licensing for Teams Essentials wasn’t verified, so guests aren’t counted.', src: ['ms-teams-compare'] },
  },
  {
    slug: 'google-chat',
    name: 'Google Chat',
    maker: 'Google',
    bestFor: 'Teams on Google Workspace who want chat next to Gmail, Docs and Meet with one admin console.',
    brokenFor: 'Teams that want a dedicated chat app with a triage inbox, owned asks and client channels, without moving email and documents.',
    facts: {
      price: {
        short: 'In Workspace: Starter $7, Standard $14',
        long: 'Part of Google Workspace: Business Starter $7, Standard $14 and Plus $22 per user a month on an annual plan ($8.40 / $16.80 / $26.40 on the flexible plan).',
        src: ['gw-pricing', 'gw-flexible'],
      },
      free: { short: '14-day trial of Workspace', long: 'Google Workspace business editions start with a 14-day trial.', src: ['gw-pricing'] },
      selfHost: { short: 'No (Google cloud)', src: ['gw-pricing'], mark: 'no' },
      external: {
        short: 'External chat and spaces; guest accounts since 2026',
        long: 'People can chat with other Workspace organizations in DMs and spaces that allow external members. Since March 2026, guest accounts let you invite people without a Google account. Admins control who can chat externally and invite guests.',
        src: ['gchat-guests', 'gw-external', 'gw-guest-blog'],
      },
      quiet: null,
      triage: null,
      tasks: null,
      calls: { short: 'Google Meet (in Workspace)', long: 'Video meetings run in Google Meet, part of Workspace.', src: ['gw-pricing'] },
      admin: { short: 'Google Admin console', long: 'External chat, external spaces and guest invites are controlled in the Google Admin console.', src: ['gw-external'] },
      sso: { short: 'SAML from any IdP; OIDC with Entra ID', long: 'Workspace accepts SAML single sign-on from any third-party identity provider, and OIDC with Microsoft Entra ID.', src: ['gw-sso'] },
      export: { short: 'Admin data export and Vault', long: 'Admins can export the organization’s data, including Chat messages and attachments, and Google Vault exports Chat for eDiscovery.', src: ['gw-export', 'gw-vault'] },
      ai: { short: 'Gemini included; varies by tier', long: 'Gemini is included in the Business editions, with more of it on higher tiers.', src: ['gw-pricing', 'gw-flexible'] },
      license: { short: 'Proprietary', src: ['gw-pricing'], mark: 'no' },
    },
    stronger: [
      'Gmail, Docs, Drive, Calendar and Meet in the same subscription and admin console.',
      'Gemini across the whole suite.',
      'Google-scale reliability and global reach.',
    ],
    different: [
      'A chat app first: Today triage, threads, canvases, lists and workflows in one place.',
      'Client channels where clients never see each other, with guests and clients free.',
      'Quiet hours by default and respectful delivery across time zones.',
      'Asks with owners and due dates.',
      'Run it yourself, or in our cloud.',
    ],
    migration: 'There’s no Google Chat importer in Broken yet. Start fresh alongside Workspace (Broken works with Google sign-in and Google Workspace SSO), or talk to us about moving history.',
    cost: { plan: 'Workspace Business Starter, annual plan', perUser: 7, guests: 'unknown', note: 'Whether guest accounts are billed wasn’t verified, so guests aren’t counted. The price includes Gmail, Drive and Meet.', src: ['gw-pricing'] },
  },
  {
    slug: 'discord',
    name: 'Discord',
    maker: 'Discord Inc.',
    bestFor: 'Communities, gaming groups and open groups where anyone can join with an invite and hang out in voice.',
    brokenFor: 'Teams doing paid work: admin controls, SSO, retention, exports, and clients kept apart.',
    facts: {
      price: { short: 'Free; Nitro is per person', long: 'Servers are free. Nitro is an optional personal subscription (reported: Nitro Basic $2.99, Nitro $9.99 a month).', src: ['dc-what', 'dc-nitro'] },
      free: { short: 'Free servers', src: ['dc-what'], mark: 'yes' },
      selfHost: { short: 'No (cloud service)', src: ['dc-tos'], mark: 'no' },
      external: { short: 'Anyone with an invite; roles per channel', long: 'People join servers by invite; roles and per-channel permission overwrites decide what they see.', src: ['dc-perms'] },
      quiet: null,
      triage: null,
      tasks: null,
      calls: { short: 'Voice channels, video, Stage', long: 'Drop-in voice channels with video and screen sharing (larger screen-share audiences with server boosts), and Stage channels for events.', src: ['dc-stage'] },
      admin: { short: 'Roles and permissions', long: 'Server-level role permissions plus per-channel overwrites for roles and members.', src: ['dc-perms'] },
      sso: null,
      export: { short: 'Personal data package', long: 'Each person can request a copy of their own data, which can take up to 30 days.', src: ['dc-data'] },
      ai: null,
      license: { short: 'Proprietary', src: ['dc-tos'], mark: 'no' },
    },
    stronger: ['Free for groups of any size.', 'Drop-in voice channels and Stage events.', 'Huge communities, bots and a strong culture of public servers.'],
    different: [
      'Built for work: Today triage, action items and read receipts on what matters.',
      'Workspace admin controls, SSO, SCIM, retention, legal holds and audit logs.',
      'Client channels where clients can’t see each other.',
      'Workspace-wide export with files, owned by your team.',
    ],
    migration: 'There’s no Discord importer in Broken. Most teams start fresh; talk to us if you need history.',
    cost: { plan: 'Free server', perUser: null, flat: 0, guests: 'free', note: 'No per-member price; Nitro is an optional personal purchase.', src: ['dc-what'] },
  },
  {
    slug: 'mattermost',
    name: 'Mattermost',
    maker: 'Mattermost, Inc.',
    bestFor: 'Technical and security-sensitive teams that must self-host, including air-gapped and mission-critical deployments.',
    brokenFor: 'Teams that want self-hosting without paying per seat for guests, with triage, owned asks and client channels built in.',
    facts: {
      price: { short: 'Professional $10; Enterprise by quote', long: 'Professional is listed at $10 per user a month (annual); Enterprise is by quote.', src: ['mm-plans', 'mm-g2'] },
      free: { short: 'Free self-hosted editions', long: 'Free self-hosted editions exist; their calls are 1:1 (with screen sharing) up to 40 minutes.', src: ['mm-editions', 'mm-calls'] },
      selfHost: { short: 'Yes', long: 'Yes: self-hosted Team Edition and Enterprise Edition binaries.', src: ['mm-editions'], mark: 'yes' },
      external: { short: 'Guest accounts (paid plans; use a seat)', long: 'Guest accounts on Professional and Enterprise; only system admins invite guests by default, and each active guest uses a paid seat.', src: ['mm-guests'] },
      quiet: null,
      triage: null,
      tasks: null,
      calls: { short: 'Calls: 1:1 free, group on Professional', long: 'Calls: 1:1 with screen sharing on free editions (up to 40 minutes); group calls on Professional; recording and transcription on Enterprise.', src: ['mm-calls'] },
      admin: null,
      sso: { short: 'SAML on paid plans', long: 'SAML 2.0 with Entra ID, Okta, OneLogin, ADFS or Keycloak on paid plans.', src: ['mm-saml', 'mm-plans'] },
      export: null,
      ai: { short: 'Bring your own LLM', long: 'Mattermost lists bring-your-own, multi-LLM AI on its pricing page; we couldn’t confirm which plan includes it.', src: ['mm-pricing'] },
      license: { short: 'Open source (MIT / AGPLv3) + commercial', long: 'Team Edition binaries are MIT-licensed and the server source is AGPLv3; Enterprise features are commercial.', src: ['mm-license'], mark: 'yes' },
    },
    stronger: [
      'Open source, with a long record in security-sensitive and air-gapped deployments.',
      'Mature self-hosting at large scale.',
      'Developer-focused features and a large plugin ecosystem.',
    ],
    different: [
      'Guests and clients are free, instead of taking a paid seat.',
      'A Today inbox, quiet hours by default and respectful delivery.',
      'Action items with owners and due dates, and receipts only where they matter.',
      'Client channels where each client sees only your team and their own company.',
      'Run it yourself or let us run it, with the same features.',
    ],
    migration: 'Broken can’t import a Mattermost export yet. Talk to us if you need history moved.',
    cost: { plan: 'Professional, annual', perUser: 10, guests: 'billed', note: 'Active guests use a paid seat.', src: ['mm-plans', 'mm-g2', 'mm-guests'] },
  },
  {
    slug: 'rocket-chat',
    name: 'Rocket.Chat',
    maker: 'Rocket.Chat Technologies',
    bestFor: 'Organizations that need a self-managed, open-source platform with federation and omnichannel customer messaging.',
    brokenFor: 'Teams that want calm, opinionated team chat with clients built in, hosted by us or by them.',
    facts: {
      price: { short: 'Starter free (≤50); paid plans by quote', long: 'Starter is free and self-managed for up to 50 users. We couldn’t confirm Pro’s price on Rocket.Chat’s own pages; Enterprise is by quote.', src: ['rc-pricing', 'rc-plans'] },
      free: { short: 'Starter: up to 50 users', src: ['rc-pricing'], mark: 'yes' },
      selfHost: { short: 'Yes', src: ['rc-plans'], mark: 'yes' },
      external: { short: 'Guest role (one room); federation on premium', long: 'Guest users can join one room besides DMs. Matrix federation needs a premium plan with the Federation add-on.', src: ['rc-guests', 'rc-federation'] },
      quiet: null,
      triage: null,
      tasks: null,
      calls: null,
      admin: null,
      sso: { short: 'LDAP and SAML on Starter and up', long: 'From Rocket.Chat 9.0, LDAP and SAML are on Starter and premium plans, not on Community.', src: ['rc-auth'] },
      export: null,
      ai: null,
      license: { short: 'Open source (MIT) + commercial', long: 'The community edition is MIT-licensed; enterprise parts are under a commercial licence.', src: ['rc-overview'], mark: 'yes' },
    },
    stronger: ['Open source with a large self-hosting community.', 'Matrix federation between servers (premium).', 'Omnichannel customer messaging alongside team chat.'],
    different: [
      'Opinionated defaults: a Today inbox, quiet hours and respectful delivery.',
      'Action items and read receipts on important messages.',
      'Client channels with walls between clients, and guests that can be in more than one channel.',
      'A hosted cloud as well as self-hosting.',
    ],
    migration: 'Broken can’t import Rocket.Chat history yet. Talk to us if you need it.',
    cost: { plan: 'Starter, self-managed', perUser: null, flat: 0, guests: 'unknown', note: 'Free while you have 50 users or fewer (35 people here); you run the server.', src: ['rc-pricing'] },
  },
  {
    slug: 'zulip',
    name: 'Zulip',
    maker: 'Kandra Labs',
    bestFor: 'Open-source projects, research groups and teams who love topic-based threading for long async discussion.',
    brokenFor: 'Teams that prefer channel chat with a triage inbox, owned asks and client channels.',
    facts: {
      price: { short: 'Standard $6.67 · Plus $10', long: 'Zulip Cloud Standard is $6.67 per user a month billed yearly ($8 monthly); Plus is $10 ($12 monthly) with a 10-user minimum.', src: ['zu-plans'] },
      free: { short: 'Cloud Free: last 10,000 messages', long: 'Zulip Cloud Free shows and searches the most recent 10,000 messages; older ones come back when you upgrade.', src: ['zu-billing'] },
      selfHost: { short: 'Yes, free', long: 'Self-hosted Zulip is the same software as Zulip Cloud, with a free plan.', src: ['zu-selfhost'], mark: 'yes' },
      external: { short: 'Guest role: subscribed channels only', long: 'Guests can read and post only in channels they’re subscribed to.', src: ['zu-roles'] },
      quiet: null,
      triage: { short: 'Inbox of unread conversations', long: 'An Inbox view lists conversations with unread messages, filterable by channel and topic.', src: ['zu-inbox'], mark: 'yes' },
      tasks: null,
      calls: null,
      admin: null,
      sso: { short: 'SAML, OIDC, LDAP (self-hosted)', long: 'Self-hosted Zulip includes SAML, OIDC and LDAP sign-in; check Zulip for Cloud plans.', src: ['zu-selfhost'] },
      export: null,
      ai: null,
      license: { short: 'Open source', long: 'Zulip describes itself as 100% open-source software.', src: ['zu-selfhost'], mark: 'yes' },
    },
    stronger: ['Topic-based threading that keeps long discussions readable.', 'Fully open source, with sponsorship for many non-profits and open-source projects.', 'Mature importers from Slack, Mattermost and Teams.'],
    different: [
      'Channel chat that feels familiar to Slack users, with a Today inbox to clear.',
      'Quiet hours by default and respectful delivery.',
      'Action items with owners and read receipts on what matters.',
      'Client channels with walls between clients; guests free.',
      'Huddles with video and screen sharing built in.',
    ],
    migration: 'Broken can’t import Zulip history yet. Talk to us if you need it.',
    cost: { plan: 'Zulip Cloud Standard, yearly', perUser: 6.67, guests: 'unknown', note: 'How guests are billed wasn’t verified, so guests aren’t counted.', src: ['zu-plans'] },
  },
  {
    slug: 'element',
    name: 'Element',
    maker: 'Element (New Vector Ltd)',
    bestFor: 'Governments and privacy-focused organizations that want end-to-end encrypted, federated chat on the open Matrix standard.',
    brokenFor: 'Teams that want simple, managed team chat with triage, owned asks and client channels, without running Matrix.',
    facts: {
      price: { short: 'Per seat; Enterprise by quote', long: 'Element prices per seat a month; its pricing page offers Community (non-professional use) and Enterprise and Sovereign tiers through sales.', src: ['el-pricing'] },
      free: { short: 'Community tier; free Synapse', long: 'A Community tier for non-professional use, and the Synapse server is free to self-host.', src: ['el-pricing', 'el-synapse'] },
      selfHost: { short: 'Yes (Synapse or Element Server Suite)', long: 'Self-host Synapse (AGPLv3), or Element Server Suite; Element Starter is a free self-hosted edition for up to 200 people.', src: ['el-agpl', 'el-synapse'], mark: 'yes' },
      external: { short: 'Federation between servers', long: 'Matrix federation connects separate servers; guest access is a server setting, and Element recommends a separate guest instance.', src: ['el-guests'] },
      quiet: null,
      triage: null,
      tasks: null,
      calls: { short: 'Element Call (encrypted)', long: 'Element Call: Matrix-native, end-to-end encrypted voice and video, the default in Element’s apps.', src: ['el-call'] },
      admin: null,
      sso: null,
      export: null,
      ai: null,
      license: { short: 'Open source (AGPLv3) + commercial', long: 'Synapse is AGPLv3 or Element’s commercial licence.', src: ['el-synapse', 'el-agpl'], mark: 'yes' },
    },
    stronger: ['End-to-end encryption and the open Matrix standard.', 'Federation: separate organizations each run their own server and still talk.', 'Digital sovereignty for public-sector deployments.'],
    different: [
      'A Today inbox, quiet hours by default and respectful delivery.',
      'Action items with owners and read receipts on important messages.',
      'Client channels inside one workspace, with nothing to federate.',
      'Huddles, canvases, lists and workflows in the same app.',
    ],
    migration: 'Broken can’t import Matrix history yet. Talk to us if you need it.',
    cost: { plan: 'Per-seat pricing by quote', perUser: null, guests: 'unknown', note: 'No public per-seat price we could verify.', src: ['el-pricing'] },
  },
];

/** One year for the example team. [low, high] when guest billing makes it a range; null when unknown. */
export function exampleCost(c: Cost): [number, number] | null {
  if (c.flat != null) return [c.flat, c.flat];
  if (c.perUser == null) return null;
  const year = (n: number) => Math.round(c.perUser! * n * 12);
  const m = EXAMPLE.members;
  if (c.guests === 'billed') return [year(m + EXAMPLE.guests), year(m + EXAMPLE.guests)];
  if (c.guests === 'slack') return [year(m), year(m + EXAMPLE.guests)];
  return [year(m), year(m)];
}

export function appBySlug(slug: string): AppCompare | null {
  return APPS.find((a) => a.slug === slug) ?? null;
}

// Every app in compare-core.ts has its data here (checked by a test).
export const MISSING = COMPARE_APPS.filter((a) => !APPS.some((x) => x.slug === a.slug)).map((a) => a.slug);
