# App Review notes (template)

Paste into App Store Connect → App Review Information → Notes, and Google Play → App content → App
access ("All or some functionality is restricted" → add instructions). Replace every `«placeholder»`.

Before submitting, set up on production (https://broken.team):

1. A workspace named **Broken Review** owned by `«owner-demo@broken.team»`.
2. A member account `«reviewer@broken.team»` / `«password»` (this is the one you give the reviewer),
   with email confirmed and **two-factor authentication off**.
3. A second member `«teammate@broken.team»` so the reviewer has someone to message and a huddle to join.
4. Channels `#general`, `#design`, a private channel, a **client channel** `#client-acme` with a guest
   account `«client-demo@acme.example»`, a few threads, a file, an action item and a canvas.
5. A spare account `«delete-me@broken.team»` / `«password»` that reviewers can delete to test account
   deletion (recreate it after each review; deleting the main demo account would lock the next reviewer out).

---

## Notes text

```
Broken is a team chat app for businesses (similar category to other workplace messengers). People use it
inside invite-only workspaces run by their organization.

DEMO ACCOUNT
  Email:    «reviewer@broken.team»
  Password: «password»
  (Two-factor authentication is off for this account. The server address is preset to broken.team;
  if the sign-in screen asks for a server, enter: broken.team)

After signing in you are in the "Broken Review" workspace with sample conversations.

WHAT TO TRY
  • Today tab: mentions, replies and direct messages that need you.
  • Channels: open #general, reply in a thread, add a reaction, attach a photo.
  • Client channels: #client-acme is shared with an outside client (a guest). Client guests only see
    the channels they're invited to; the channel is marked as a client channel.
  • Huddles: open #design and tap the headphones icon to start or join a huddle (live audio/video call).
    The app asks for microphone access, and for camera access only if you turn video on. Huddles are
    not recorded. To hear someone, sign in as «teammate@broken.team» / «password» on a second device
    or at https://broken.team in a browser.
  • Clips: in a conversation tap + → "Record a clip" to record a short voice or video clip.

ACCOUNT DELETION (Guideline 5.1.1(v))
  You tab → Account & security → Delete account. The account is deleted immediately after confirming
  with the password and typing DELETE. Please use the spare account for this:
    Email: «delete-me@broken.team»   Password: «password»
  Web equivalent and instructions: https://broken.team/delete-account

PURCHASES
  The app has no in-app purchases and does not offer, link to or mention any paid plan. Broken is a
  business (B2B) service: an organization's workspace owner can choose a plan for the whole team on our
  website. Members using the app never pay and can use everything the app shows without buying anything.

USER-GENERATED CONTENT (Guideline 1.2)
  Workspaces are private and invite-only; content is only visible to members of the same workspace.
  Workspace admins can delete any message, deactivate or remove members, restrict guests, set retention
  and review an audit log. Abuse can be reported to support@broken.team (linked from broken.team/contact
  and the Help Center), and we act on reports within 24 hours.

PERMISSIONS
  Camera and microphone: huddles and recorded clips. Photo library: choosing photos/videos to share or as
  a profile picture. Notifications: new messages. Local network: only used when an organization runs its
  own Broken server on its local network. No location, contacts or tracking.

CONTACT
  «Name», «phone», «email» — available «hours, time zone».
```

---

## Google Play: App access entries

| Name | Username | Password | Instructions |
| --- | --- | --- | --- |
| Demo member | «reviewer@broken.team» | «password» | Sign in with email and password. If asked for a server, enter `broken.team`. |
| Account deletion test | «delete-me@broken.team» | «password» | You → Account & security → Delete account. |

## Before each submission

- [ ] Sign in with the demo account on a fresh install of the exact build being submitted.
- [ ] Recreate the `delete-me` account if a previous review deleted it.
- [ ] Make sure the demo data still exists (retention settings can delete old messages: set the demo
      workspace's retention to "keep forever").
- [ ] Check the demo account isn't locked out (too many sign-in attempts) and has no 2FA.
