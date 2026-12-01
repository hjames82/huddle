/**
 * Help Center: articles, search and rendering. Articles live here as data so the search can see their
 * whole text; /help lists and searches them, /help/<slug> shows one.
 */
import { $, esc } from './api';
import { FREE_MEMBER_LIMIT, SITE, TRIAL_DAYS } from './config';

export interface Category {
  id: string;
  title: string;
}
export interface Article {
  slug: string;
  cat: string;
  title: string;
  summary: string;
  /** Extra words people search with. */
  keywords: string;
  body: string;
}

export const CATEGORIES: Category[] = [
  { id: 'start', title: 'Getting started' },
  { id: 'workspaces', title: 'Workspaces and invites' },
  { id: 'messaging', title: 'Channels, DMs and threads' },
  { id: 'clients', title: 'Client channels' },
  { id: 'huddles', title: 'Huddles' },
  { id: 'today', title: 'Notifications and Today' },
  { id: 'mobile', title: 'Mobile apps' },
  { id: 'admin', title: 'Admin and security' },
  { id: 'billing', title: 'Plans and billing' },
  { id: 'support', title: 'Contact and support' },
];

const mail = (k: 'supportEmail' | 'privacyEmail') => `<a href="mailto:${SITE[k]}">${SITE[k]}</a>`;

export const ARTICLES: Article[] = [
  // ---------------------------------------------------------------- getting started
  {
    slug: 'getting-started',
    cat: 'start',
    title: 'Get started with Broken',
    summary: 'Create an account and a workspace, invite your team and send your first message.',
    keywords: 'new sign up signup create account begin first steps onboarding setup',
    body: `
<p>Broken is team chat: channels for topics, direct messages for people, threads for side conversations and huddles for quick calls. Everything happens inside a <b>workspace</b>, usually one per company or team.</p>
<h2>1. Create your account and workspace</h2>
<ol>
  <li>Go to <a href="/start">broken.team/start</a>.</li>
  <li>Sign up with your work email and a password (at least 8 characters), or continue with Google or Apple.</li>
  <li>Name your workspace (you can rename it later), pick a few starting channels and, if you like, write a welcome message.</li>
  <li>Invite teammates by email, or skip and share an invite link later.</li>
</ol>
<p>Every new workspace starts on the Free plan, for up to ${FREE_MEMBER_LIMIT} members. See <a href="/help/plans-and-billing">Plans and billing</a> to upgrade.</p>
<h2>2. Find your way around</h2>
<ul>
  <li><b>Today</b> is the first thing you see: unread DMs, mentions, thread replies and reminders, which you clear with Done or Snooze. See <a href="/help/today">Your Today list</a>.</li>
  <li>The sidebar lists your channels and DMs. Bold means unread.</li>
  <li>Press <kbd>Ctrl</kbd> <kbd>K</kbd> (<kbd>⌘</kbd> <kbd>K</kbd> on a Mac) to jump to any channel or person.</li>
</ul>
<h2>3. Get the apps</h2>
<p>Broken works in any modern browser. The iPhone and Android apps are on the <a href="/download">Download</a> page; sign in with the same account.</p>`,
  },
  {
    slug: 'signing-in',
    cat: 'start',
    title: 'Sign in, reset your password and manage devices',
    summary: 'Email and password, a sign-in code, Google, Apple or your company’s SSO. Plus forgotten passwords and signed-in devices.',
    keywords: 'login log in password forgot reset code magic link google apple sso sessions devices sign out',
    body: `
<p>Open <a href="/signin">broken.team/signin</a> and enter your email. Depending on your workspace you can then:</p>
<ul>
  <li>enter your <b>password</b>;</li>
  <li>get a <b>6-digit code and sign-in link</b> by email (the code works for 15 minutes);</li>
  <li>continue with <b>Google</b> or <b>Apple</b>;</li>
  <li>continue with <b>SSO</b> if your company signs in through its identity provider (Okta, Microsoft Entra ID, Google Workspace…).</li>
</ul>
<h2>Forgot your password?</h2>
<p>Choose <b>Forgot password?</b> on the sign-in page and we’ll email a reset link. Resetting your password signs you out on every other device.</p>
<h2>See and sign out devices</h2>
<p>Every sign-in is listed under <b>Profile → Account &amp; security</b> on the web (<b>You → Account &amp; security</b> on mobile). Sign out any device, or all other devices at once.</p>
<p>If you’ve turned on two-factor authentication you’ll also be asked for a code from your authenticator app. See <a href="/help/two-factor-authentication">Two-factor authentication</a>.</p>`,
  },
  // ---------------------------------------------------------------- workspaces
  {
    slug: 'invite-people',
    cat: 'workspaces',
    title: 'Invite people to your workspace',
    summary: 'Invite by email or link, let your company’s email domain join, and choose member or guest.',
    keywords: 'invite invitation add people teammates join link email domain guest member onboarding',
    body: `
<p>Owners and admins can always invite people; admins decide whether members can too (<b>Admin → Policies</b>).</p>
<ol>
  <li>Choose <b>Invite people</b> from the workspace menu or the sidebar.</li>
  <li>Enter email addresses, or create an invite link to share.</li>
  <li>Pick the role: <b>Member</b> (sees public channels) or <b>Guest</b> (sees only the channels you choose).</li>
</ol>
<p>People get an email with a link. If they don’t have an account yet, they create one on the way in.</p>
<h2>Let your company join without invites</h2>
<p>Under <b>Admin → Policies → Security &amp; sign-up</b>, add your email domain (for example <code>northwind.com</code>) to the allowed domains and turn on auto-join. Anyone with a confirmed address on that domain can then join.</p>
<h2>Invite didn’t arrive?</h2>
<p>Ask them to check spam, then resend from <b>Admin → Members → Invitations</b>, or send the invite link directly.</p>`,
  },
  {
    slug: 'roles',
    cat: 'workspaces',
    title: 'Owners, admins, members and guests',
    summary: 'What each role can do, and who counts as a billable member.',
    keywords: 'roles permissions owner admin member guest promote demote leave workspace billable',
    body: `
<div class="table-wrap"><table>
<thead><tr><th scope="col">Role</th><th scope="col">Can</th></tr></thead>
<tbody>
<tr><th scope="row">Owner</th><td>Everything, including billing, single sign-on, exports and making other owners. A workspace always keeps at least one owner.</td></tr>
<tr><th scope="row">Admin</th><td>Manage members, channels, policies, apps and the audit log.</td></tr>
<tr><th scope="row">Member</th><td>Join public channels, create channels and invite people if your admins allow it.</td></tr>
<tr><th scope="row">Guest</th><td>Only the channels they’re invited to, and the people in them. Clients are a kind of guest; see <a href="/help/client-channels">Client channels</a>.</td></tr>
</tbody></table></div>
<p>Owners, admins and members are <b>billable members</b> on paid plans. Guests and bots are free.</p>
<p>Change someone’s role in <b>Admin → Members</b>. Only owners can make or demote owners.</p>`,
  },
  {
    slug: 'multiple-workspaces',
    cat: 'workspaces',
    title: 'Belong to more than one workspace',
    summary: 'One account works across all your workspaces, each with its own role and settings.',
    keywords: 'switch workspace several many multiple accounts create another workspace',
    body: `
<p>Your Broken account works in every workspace you join. Each workspace keeps its own role, profile details and notification settings for you.</p>
<ul>
  <li>Switch from the workspace menu, or open <a href="/workspaces">broken.team/workspaces</a>.</li>
  <li>Create another workspace from the same list (you become its owner).</li>
  <li>Leave a workspace from its menu. The last owner can’t leave; make someone else an owner first.</li>
</ul>`,
  },
  // ---------------------------------------------------------------- messaging
  {
    slug: 'channels',
    cat: 'messaging',
    title: 'Channels: public, private and announcement-only',
    summary: 'Create, join and manage channels, and give people control of a single channel.',
    keywords: 'channel create join leave private public archive rename topic announcement managers',
    body: `
<p>Channels hold conversations about a topic, team or project.</p>
<ul>
  <li><b>Public</b> channels can be found and joined by any member. <b>Private</b> channels are invite-only.</li>
  <li>Create one with <b>+</b> next to Channels in the sidebar. Admins decide who may create channels.</li>
  <li>Browse and join public channels from <b>Browse channels</b>. Posting in a channel you’re previewing joins it.</li>
  <li><b>Channel managers</b> can rename, change settings and manage members of that channel without being workspace admins.</li>
  <li>Make a channel <b>announcement-only</b> so only admins and managers post; everyone can still react and reply in threads.</li>
</ul>
<p>A public channel can be made private later, and a group DM can be turned into a private channel when it grows.</p>`,
  },
  {
    slug: 'direct-messages',
    cat: 'messaging',
    title: 'Direct messages and group DMs',
    summary: 'Message one person or a small group, and deliver after-hours messages in their morning.',
    keywords: 'dm direct message private chat group conversation schedule deliver later time zone',
    body: `
<p>Start a DM from <b>+</b> next to Direct messages, or from someone’s profile. DMs between the same people are always reused, so the history stays in one place.</p>
<p>Writing to someone outside their working hours? Broken offers to <b>deliver it at 9:00 in their time zone</b>. <b>Send now</b> is always one tap away.</p>
<p>Admins can turn DMs off for a workspace, and guests can only DM people they share a channel with.</p>`,
  },
  {
    slug: 'threads',
    cat: 'messaging',
    title: 'Threads',
    summary: 'Reply in a thread to keep a channel readable, and follow the threads that matter.',
    keywords: 'thread reply replies follow unfollow also send to channel side conversation',
    body: `
<p>Hover a message (or long-press on mobile) and choose <b>Reply in thread</b>. Tick <b>Also send to channel</b> when everyone should see your reply.</p>
<p>You follow threads you start or reply in, and new replies appear in <b>Threads</b> and on your <a href="/help/today">Today list</a>. Unfollow from the thread’s menu.</p>`,
  },
  {
    slug: 'search-and-formatting',
    cat: 'messaging',
    title: 'Search, formatting and shortcuts',
    summary: 'Find any message with filters like from: and in:, and format with the toolbar or Markdown.',
    keywords: 'search find filter from in has before formatting bold code markdown emoji shortcuts keyboard',
    body: `
<p>Search finds messages, files, channels and people. Narrow it with filters:</p>
<ul><li><code>from:@ada</code> who wrote it</li><li><code>in:#design</code> where</li><li><code>has:link</code> or <code>has:file</code></li><li><code>before:friday</code> / <code>after:2026-11-01</code></li></ul>
<p>Format with the toolbar or as you type: <code>*bold*</code>, <code>_italic_</code>, <code>\`code\`</code>, <code>&gt; quote</code>, and lists. Type <code>:</code> for emoji and <code>/</code> for commands like <code>/remind</code> and <code>/status</code>.</p>
<p>Press <kbd>?</kbd> on the web to see every keyboard shortcut.</p>`,
  },
  // ---------------------------------------------------------------- clients
  {
    slug: 'client-channels',
    cat: 'clients',
    title: 'Client channels: work with customers in Broken',
    summary: 'Invite clients as guests into client channels. Clients never see each other or other channels, and can’t leave.',
    keywords: 'client clients customer external guest company client channel see as privacy shared channel',
    body: `
<p>A <b>client channel</b> is a private channel your team can share with people from outside your company, such as customers. Clients are guests labelled with their company (“Client · Acme”).</p>
<h2>What clients can and can’t do</h2>
<ul>
  <li>Clients only ever see their own client channels, never your other channels or your member directory.</li>
  <li>In a client channel they see your team’s messages and their own, and, if your admins allow it, messages from people at the same client company. <b>Clients from different companies can’t see each other</b>: their messages, reactions, profiles and votes are hidden from one another.</li>
  <li>Clients <b>can’t leave</b> their client channels or join others; your team adds and removes them.</li>
  <li>Clients can only DM people on your team they share a channel with.</li>
</ul>
<h2>Set one up (admins and channel managers)</h2>
<ol>
  <li>Workspace menu → <b>New client channel</b>, or turn on <b>Client channel</b> in an existing private channel’s settings.</li>
  <li>Workspace menu → <b>Invite a client</b>: their email, their company, which client channels they get and, optionally, when access ends.</li>
  <li>In the channel’s settings, use <b>See as</b> next to a client to check exactly what they see.</li>
</ol>
<p>Guests must be allowed in your workspace (<b>Admin → Policies</b>). Clients are guests, so they’re free on paid plans.</p>`,
  },
  // ---------------------------------------------------------------- huddles
  {
    slug: 'huddles',
    cat: 'huddles',
    title: 'Start a huddle (audio and video calls)',
    summary: 'Talk it through in any channel or DM, add your camera, share your screen, and keep the chat afterwards.',
    keywords: 'huddle call audio video camera screen share meeting voice join leave ring clip record',
    body: `
<p>A huddle is a call that lives in a conversation.</p>
<ol>
  <li>Open a channel or DM and choose <b>Start a huddle</b> (the headphones button).</li>
  <li>It starts with audio. Turn on your camera or <b>share your screen</b> from the huddle bar.</li>
  <li>Others see who’s in the huddle from the sidebar and join with one click.</li>
</ol>
<p>Huddles in a DM ring the other person, but never while they’re in Do Not Disturb. When a huddle ends, Broken posts a short summary and the thread holds the huddle chat.</p>
<h2>Clips</h2>
<p>When a call is too much, record a <b>clip</b>: a video or audio message of up to five minutes that plays inline.</p>
<h2>Trouble with sound or video?</h2>
<ul><li>Allow microphone and camera access for broken.team in your browser or phone settings.</li><li>Pick devices from the huddle’s settings menu, and try the noise-suppression switch.</li><li>On a company network, ask IT to allow WebRTC traffic to broken.team.</li></ul>
<p>Admins can turn huddles off or cap their size in <b>Admin → Huddles</b>. On the Free plan huddles hold up to 4 people.</p>`,
  },
  // ---------------------------------------------------------------- today / notifications
  {
    slug: 'today',
    cat: 'today',
    title: 'Your Today list',
    summary: 'Everything waiting for you in one list. Clear it with Done, Snooze and Undo.',
    keywords: 'today inbox triage done snooze undo keyboard j k e s catch me up ai summary',
    body: `
<p><b>Today</b> lists unread DMs, @mentions, new replies in threads you follow and reminders that went off, most important first.</p>
<ul>
  <li><b>Done</b> clears an item; <b>Snooze</b> brings it back later in your time zone; <b>Undo</b> puts it back.</li>
  <li>On the web, move with <kbd>j</kbd> and <kbd>k</kbd>, mark done with <kbd>e</kbd>, snooze with <kbd>s</kbd>. On mobile, swipe.</li>
  <li>Changes sync instantly across your devices.</li>
</ul>
<p>If your workspace has AI turned on, <b>Catch me up</b> summarizes your list with an “Action items for you” section, built only from messages you can see.</p>`,
  },
  {
    slug: 'notifications',
    cat: 'today',
    title: 'Notifications, Do Not Disturb and quiet hours',
    summary: 'Choose what reaches you, where and when: per channel, keywords, schedules, push and email.',
    keywords: 'notifications push email mute keywords dnd do not disturb quiet hours schedule badge sound',
    body: `
<p>By default you’re notified about DMs, mentions, keywords you choose and replies in threads you follow, never every message.</p>
<ul>
  <li><b>Per channel:</b> open the channel’s menu → Notifications: all messages, mentions only, or muted.</li>
  <li><b>Keywords:</b> Preferences → Notifications → add words that should notify you.</li>
  <li><b>Do Not Disturb:</b> pause notifications now, or set a schedule. New members get quiet hours outside 9:00–18:00 on weekdays in their own time zone.</li>
  <li><b>Where:</b> in the app, browser notifications (allow them when asked), mobile push, and a batched email when you’ve been away for a while. Every email has an unsubscribe link.</li>
</ul>
<p>Not getting push on your phone? See <a href="/help/mobile-apps">Mobile apps</a>.</p>`,
  },
  // ---------------------------------------------------------------- mobile
  {
    slug: 'mobile-apps',
    cat: 'mobile',
    title: 'The iPhone and Android apps',
    summary: 'Install the apps, enter the server address on first sign-in, and fix notifications. Includes iPhone Duo.',
    keywords: 'iphone ipad ios android mobile app phone install server address broken.team push notifications duo foldable tablet testflight play store app store',
    body: `
<p>Broken has apps for <b>iPhone and iPad</b> and <b>Android</b>. See the <a href="/download">Download</a> page for store links (coming soon) and early access.</p>
<h2>Server address</h2>
<p>The first time you open the app it asks for a <b>server address</b>:</p>
<ul>
  <li>For our cloud, enter <code>broken.team</code>.</li>
  <li>If your company runs its own Broken server, enter the address you use in a browser (for example <code>chat.example.com</code>). Your admin can tell you.</li>
</ul>
<p>You can change it later from the sign-in screen (“broken.team · Change”). Then sign in with the same account you use on the web.</p>
<h2>iPhone Duo and foldables</h2>
<p>On the large inner display of iPhone Duo, and on foldables and tablets, Broken shows your list and the open conversation side by side, and adapts as you fold, unfold or resize.</p>
<h2>Push notifications</h2>
<ul>
  <li>Allow notifications when the app asks, or later in your phone’s Settings → Notifications → Broken.</li>
  <li>Check Do Not Disturb in Broken (You → Notifications) and on the phone itself.</li>
  <li>Signing out and back in re-registers the device.</li>
</ul>`,
  },
  // ---------------------------------------------------------------- admin & security
  {
    slug: 'single-sign-on',
    cat: 'admin',
    title: 'Single sign-on (SAML, OIDC) and SCIM',
    summary: 'Verify your domain, connect Okta, Entra ID or Google Workspace, choose how strict SSO is, and sync members with SCIM.',
    keywords: 'sso saml oidc okta entra azure google workspace identity provider idp scim provisioning domain verify enforce',
    body: `
<p>Owners set up SSO in <b>Admin → Security → Single sign-on</b> (Business plan on broken.team; included when you host Broken yourself).</p>
<ol>
  <li><b>Verify your domain:</b> add it, publish the TXT record shown at your DNS host, then press Verify.</li>
  <li><b>Connect your identity provider:</b> SAML 2.0 or OpenID Connect. Guides for Okta, Microsoft Entra ID and Google Workspace are built in. Run the test sign-in; it shows exactly what your IdP sent.</li>
  <li><b>Choose enforcement:</b> optional; required for members (owners keep a break-glass password); or required for everyone.</li>
</ol>
<h2>SCIM provisioning</h2>
<p>Create a SCIM token on the same page and give your IdP the SCIM URL. People are then created, updated and deactivated from your directory, and user groups stay in sync.</p>`,
  },
  {
    slug: 'two-factor-authentication',
    cat: 'admin',
    title: 'Two-factor authentication (2FA)',
    summary: 'Protect your account with an authenticator app and recovery codes; admins can require it.',
    keywords: '2fa two factor mfa authenticator totp recovery codes security require enforce lost phone',
    body: `
<p>Turn on 2FA in <b>Profile → Account &amp; security → Two-factor authentication</b>. Scan the QR code with any authenticator app (1Password, Google Authenticator, Authy…) and enter the code.</p>
<p>Save your <b>10 recovery codes</b> somewhere safe. Each works once if you lose your phone.</p>
<p>Admins can require 2FA for everyone in <b>Admin → Policies → Security &amp; sign-up</b>; people set it up at their next sign-in. Lost your phone and your codes? Ask a workspace admin or owner to help, or <a href="/contact">contact support</a>.</p>`,
  },
  {
    slug: 'retention-and-exports',
    cat: 'admin',
    title: 'Retention, exports and the audit log',
    summary: 'Delete old messages automatically, export your workspace, and see every admin action.',
    keywords: 'retention delete old messages export download data zip csv json audit log compliance legal hold backup',
    body: `
<ul>
  <li><b>Retention:</b> <b>Admin → Policies → Retention</b> deletes messages older than a set number of days, for the whole workspace or per channel.</li>
  <li><b>Workspace export (owners):</b> <b>Admin → Data</b> exports a Slack-compatible ZIP or full JSON; admins can export a channel as CSV.</li>
  <li><b>Your own data:</b> anyone can download their profile, messages and files from <b>Preferences → Your data</b>.</li>
  <li><b>Audit log:</b> <b>Admin → Audit log</b> records every admin action, sign-in policy change and 2FA change.</li>
</ul>
<p>To delete your account or a whole workspace, email ${mail('privacyEmail')} from the address on the account.</p>`,
  },
  {
    slug: 'import-from-slack',
    cat: 'admin',
    title: 'Import from Slack',
    summary: 'Upload a Slack export ZIP, check the preview, and bring your history across without duplicates.',
    keywords: 'import slack migrate move export zip history channels users',
    body: `
<ol>
  <li>In Slack, an admin exports the workspace (Settings → Import/Export data → Export).</li>
  <li>In Broken, go to <b>Admin → Import</b> and upload the ZIP.</li>
  <li>Check the preview: channels, people (matched by email) and message counts. Then start the import and watch its progress.</li>
</ol>
<p>People claim their imported history when they join with the same email. Re-importing a newer export never creates duplicates.</p>`,
  },
  // ---------------------------------------------------------------- billing
  {
    slug: 'plans-and-billing',
    cat: 'billing',
    title: 'Plans, trial and billing',
    summary: `Free for up to ${FREE_MEMBER_LIMIT} members. Paid plans start with a ${TRIAL_DAYS}-day trial and bill only for members; guests and bots are free.`,
    keywords: 'billing pay payment price pricing plan pro business free trial seats members guests bots invoice receipt card stripe upgrade downgrade cancel refund',
    body: `
<h2>Plans</h2>
<p>Every workspace starts on <b>Free</b> (up to ${FREE_MEMBER_LIMIT} members). <b>Pro</b> and <b>Business</b> are priced per billable member per month; see <a href="/pricing">Pricing</a>.</p>
<h2>Upgrade</h2>
<ol>
  <li>Choose a plan on <a href="/pricing">Pricing</a> (or in <b>Admin → Billing</b>), then pick monthly or yearly.</li>
  <li>Sign in, pick the workspace (you must be an <b>owner</b>), and continue to Stripe’s secure checkout.</li>
  <li>The first time a workspace subscribes it gets a <b>${TRIAL_DAYS}-day free trial</b>: nothing is charged until it ends.</li>
</ol>
<h2>What you pay for</h2>
<ul>
  <li><b>Seats = billable members:</b> owners, admins and members who aren’t deactivated.</li>
  <li><b>Guests and bots are free</b>, including clients in client channels.</li>
  <li>Seats follow your team automatically within the hour. Adding or removing people is prorated.</li>
</ul>
<h2>Receipts, cards and invoices</h2>
<p>Receipts are emailed to the workspace owners. Owners open <b>Admin → Billing → Manage billing</b> (Stripe’s customer portal) to update the card, switch plan or billing period, and download invoices.</p>
<h2>Cancel any time</h2>
<p>Cancel from <b>Manage billing</b>. Your plan stays active until the end of the period you paid for, then the workspace moves to Free. Nothing is deleted.</p>
<h2>A payment failed</h2>
<p>Owners get an email. Update the card in <b>Manage billing</b>; Stripe retries automatically over the next few days.</p>`,
  },
  {
    slug: 'billing-not-enabled',
    cat: 'billing',
    title: '“Billing isn’t enabled on this server”',
    summary: 'Your server doesn’t charge for Broken, so every workspace has every feature.',
    keywords: 'billing not enabled configured self hosted stripe keys free every feature',
    body: `
<p>Billing only runs where the people operating the server have connected Stripe. Self-hosted servers usually don’t, and then <b>every workspace has every feature for free</b>: there’s nothing to buy.</p>
<p>If you run the server and want to sell plans, add your Stripe keys and price ids as described in the self-hosting guide (DEPLOY.md → Billing with Stripe).</p>`,
  },
  // ---------------------------------------------------------------- support
  {
    slug: 'contact-support',
    cat: 'support',
    title: 'Contact support',
    summary: 'How to reach us, and what to include so we can help quickly.',
    keywords: 'contact support help email bug problem report security abuse sales',
    body: `
<p>Email ${mail('supportEmail')}. We usually reply within one working day.</p>
<p>Please include your workspace name, the email you sign in with (never your password), what you expected and what happened, and the device and app version. Screenshots help.</p>
<p>Workspace members: your workspace admins can fix most account and access issues from <b>Admin</b>, so ask them first.</p>
<p>Delete your account yourself from <b>Account &amp; security → Delete account</b> (<a href="/delete-account">how</a>). Other privacy requests, or deletion if you can’t sign in: ${mail('privacyEmail')}. Security issues or abuse: ${mail('supportEmail')} with “Security” or “Abuse” in the subject.</p>`,
  },
  {
    slug: 'delete-account',
    cat: 'support',
    title: 'Delete your account',
    summary: 'Delete your Broken account from the app or the web, and what happens to your messages.',
    keywords: 'delete account remove close erase gdpr privacy data deactivate leave',
    body: `
<p>On the web: open <b>Preferences → Account &amp; security</b> (or go to <a href="/account?delete=1">broken.team/account</a>) and choose <b>Delete account</b>. In the iPhone or Android app: <b>You → Account &amp; security → Delete account</b>.</p>
<p>Confirm with your password and two-factor code, or with a code we email you if you sign in with Google, Apple, SSO or an email code. Your profile, email address, sign-in methods, devices and preferences are deleted and you’re signed out everywhere. Messages you shared with others stay in their conversations as from “Deleted user”.</p>
<p>If you’re the only owner of a workspace, make someone else an owner first, or delete the workspace along with your account. The full details are on <a href="/delete-account">Delete your account</a>.</p>`,
  },
];

const bySlug = new Map(ARTICLES.map((a) => [a.slug, a]));
export const findArticle = (slug: string) => bySlug.get(slug) ?? null;

const plain = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ');
const INDEX = ARTICLES.map((a) => ({ a, title: a.title.toLowerCase(), text: `${a.summary} ${a.keywords} ${plain(a.body)}`.toLowerCase() }));

/** Articles matching every word of the query, best first (title hits rank above body hits). */
export function searchHelp(q: string): Article[] {
  const words = q.toLowerCase().split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}.@-]/gu, '')).filter(Boolean);
  if (!words.length) return ARTICLES;
  return INDEX.map(({ a, title, text }) => {
    let score = 0;
    for (const w of words) {
      const stem = w.length > 4 ? w.replace(/(ing|es|s)$/, '') : w;
      if (title.includes(stem)) score += 3;
      else if (text.includes(stem)) score += 1;
      else return null;
    }
    return { a, score };
  })
    .filter((x): x is { a: Article; score: number } => !!x)
    .sort((x, y) => y.score - x.score)
    .map((x) => x.a);
}

function mark(text: string, q: string): string {
  let out = esc(text);
  for (const w of q.split(/\s+/).filter((w) => w.length > 1)) {
    const re = new RegExp(`(${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'ig');
    out = out.replace(re, '<mark>$1</mark>');
  }
  return out;
}

function card(a: Article, q: string) {
  return `<a class="card help-card" href="/help/${a.slug}"><h3>${mark(a.title, q)}</h3><p>${mark(a.summary, q)}</p></a>`;
}

let wired = false;

export function renderHelp(params: URLSearchParams) {
  const input = $<HTMLInputElement>('helpSearch');
  if (!wired) {
    wired = true;
    $('helpCats').innerHTML = CATEGORIES.map((c) => `<a href="#help-${c.id}" data-cat="${c.id}">${esc(c.title)}</a>`).join('');
    let t: number | undefined;
    input.addEventListener('input', () => {
      clearTimeout(t);
      draw(input.value);
      // Keep the search in the URL (shareable, survives reload and back), without flooding history.
      t = window.setTimeout(() => {
        const u = new URL(location.href);
        if (input.value.trim()) u.searchParams.set('q', input.value.trim());
        else u.searchParams.delete('q');
        history.replaceState(null, '', u.pathname + u.search);
      }, 300);
    });
    $('helpForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const first = document.querySelector<HTMLAnchorElement>('#helpGroups .help-card');
      first?.focus();
    });
  }
  const q = params.get('q') ?? '';
  if (input.value !== q) input.value = q;
  draw(q);
}

function draw(q: string) {
  const groups = $('helpGroups');
  const query = q.trim();
  if (!query) {
    $('helpCount').textContent = '';
    $('helpCats').hidden = false;
    groups.innerHTML = CATEGORIES.map((c) => {
      const items = ARTICLES.filter((a) => a.cat === c.id);
      return `<section class="help-group" id="help-${c.id}" aria-labelledby="hh-${c.id}"><h2 id="hh-${c.id}">${esc(c.title)}</h2><div class="help-list">${items.map((a) => card(a, '')).join('')}</div></section>`;
    }).join('');
    return;
  }
  const hits = searchHelp(query);
  $('helpCats').hidden = true;
  $('helpCount').textContent = hits.length ? `${hits.length} ${hits.length === 1 ? 'article matches' : 'articles match'} “${query}”` : `No articles match “${query}”.`;
  groups.innerHTML = hits.length
    ? `<div class="help-list">${hits.map((a) => card(a, query)).join('')}</div>`
    : `<div class="card" style="padding:24px;display:grid;gap:8px"><p>Try a shorter word, like “invite”, “trial” or “phone”, or browse the topics.</p><p><a class="textlink" href="/help">All topics</a> · <a class="textlink" href="/contact">Contact support</a></p></div>`;
}

export function renderArticle(slug: string) {
  const a = findArticle(slug);
  if (!a) return;
  const cat = CATEGORIES.find((c) => c.id === a.cat);
  $('articleCat').innerHTML = `<a href="/help#help-${a.cat}">${esc(cat?.title ?? '')}</a>`;
  $('articleBody').innerHTML = `<h1>${esc(a.title)}</h1><p class="lede" style="font-size:var(--step-1)">${esc(a.summary)}</p>${a.body}`;
  const related = ARTICLES.filter((x) => x.cat === a.cat && x.slug !== a.slug).concat(ARTICLES.filter((x) => x.cat !== a.cat && x.cat === 'support'));
  $('articleRelated').innerHTML = related
    .slice(0, 4)
    .map((x) => `<a href="/help/${x.slug}">${esc(x.title)}</a>`)
    .join('');
}
