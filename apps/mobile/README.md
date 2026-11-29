# Huddle mobile (iOS & Android)

React Native + Expo (SDK 58) app using **expo-router**. It shares types, the permission rules
and the typed API client with the server and web app through `@huddle/shared`, so a control an
admin turns off disappears here too.

## Run it

```bash
# from the repo root
pnpm install
pnpm dev:server            # API on :4000 (needs Postgres; see the root README)
cp apps/mobile/.env.example apps/mobile/.env
pnpm dev:mobile            # = expo start
```

Then scan the QR code with **Expo Go** (iOS/Android), or press `i` / `a` for a simulator/emulator.

**Pointing the app at the server.** `EXPO_PUBLIC_API_URL` (in `apps/mobile/.env`) defaults to
`http://localhost:4000`, which only works in the iOS simulator and web:

| Where the app runs | `EXPO_PUBLIC_API_URL` |
| --- | --- |
| iOS simulator / web | `http://localhost:4000` |
| Android emulator | `http://10.0.2.2:4000` |
| Physical phone (Expo Go) | `http://<your computer's LAN IP>:4000` — same Wi-Fi |

Restart `expo start` after changing it (`-c` clears the cache). Seeded demo users: `pnpm seed`
then sign in as `ada@acme.test` / `password123`.

## What's in it

- **Sign in / sign up**, workspace picker, create a workspace, join by pasted invite link or via
  deep link `huddle://invite/<token>`, and one-tap join for workspaces that allow your email domain.
- **Home**: unread section, channels and DMs with mention badges and unread dots, presence dots,
  pull-to-refresh, the workspace welcome banner, and a ＋ menu (create channel, browse, new DM)
  that only offers what workspace policy allows.
- **Channel**: inverted list with load-older paging, day separators, grouped messages, rich text
  (bold, italic, code, links, @mentions shown as names), image previews and file chips, reactions,
  thread summaries, typing indicator, preview-then-join for public channels, and notices for
  archived and announcement-only channels.
- **Long-press a message**: quick reactions, reply in thread, copy, save, pin, edit, delete. Each
  option is gated by `canEditMessage` / `canDeleteMessage` and the workspace feature switches.
- **Composer**: @-mention autocomplete (people, `@here`, `@channel`). You type `@Ada Lovelace`; it's
  sent as `<@id>`. Attach photos or files up to the workspace's size limit, and edit in place.
- **Thread** screen, **Channel details** (topic, description, notification level, mute, pins,
  members, add/remove people, announcement-only toggle, leave, archive).
- **Activity** (mentions and replies to your threads), **Search** (messages plus jump-to-DM with people).
- **You**: status presets, emoji and text status, title, display name, switch workspace, leave, sign out.
- **Admin** (owners/admins only): at-a-glance stats and a 14-day activity chart; members (change
  role, deactivate/reactivate); invites (email or open link, member/guest/admin, guest channel
  picker, shared via the native share sheet, revoke); **Policies** for every workspace setting,
  each with a one-line explanation; and the **Audit log**.

Realtime: one Socket.IO connection (`transports: ['websocket']`). It re-subscribes to the current
workspace on connect and reconnect, reconnects when the app returns to the foreground, and keeps
the sidebar, unread counts, messages, threads, reactions, presence and typing live. Opening a
channel marks it read, and read state syncs across your devices.

Notifications: the server decides who is notified (preferences, per-channel levels, mute, DND,
keywords, followed threads). While the app is open you get an in-app banner (`notification` socket
event, `src/notify.tsx`); when it's closed or in the background, a **push** through Expo's push
service with the app icon badge set to your unread DMs + mentions. Tapping either opens the
message (`huddle://w/:wid/c/:cid/m/:mid`, switching workspace if needed). The app reports which
conversation is on screen (`focus` socket event), so you're never pushed about what you're reading.
Preferences: **You → Notification preferences**.

**Push notifications** need an EAS project id: run `npx eas init`, then set
`EXPO_PUBLIC_EAS_PROJECT_ID` in `apps/mobile/.env` (or `expo.extra.eas.projectId` in `app.json`;
`app.config.js` merges the two) and make a development or store build with push credentials
(`eas credentials` for iOS; an FCM V1 key in expo.dev for Android). Without it the app still shows
in-app banners. Expo Go on Android can't receive remote push. Details in DEPLOY.md → Notifications.

## Layout

```
app/                     expo-router routes
  _layout.tsx            providers + root stack
  index.tsx              auth/workspace redirect
  sign-in.tsx  workspaces.tsx  invite/[token].tsx
  (tabs)/                home · activity · search · you
  channel/[id].tsx  thread/[id].tsx  channel-info/[id].tsx
  new-channel.tsx  new-dm.tsx (also "add people")  browse.tsx
  admin/                 index · members · policies · audit
src/
  store.tsx              context + reducer, socket handling, data loading
  api.ts                 ApiClient instance + token
  storage.ts             SecureStore (localStorage on web)
  notifications.ts       local notifications
  mentions.ts  time.ts  theme.ts  config.ts
  components/            ui kit, MessageItem, MessageBody, Composer, ActionSheet, …
metro.config.js          monorepo setup so @huddle/shared (TS source) resolves
```

## Checks

```bash
pnpm --filter @huddle/mobile typecheck
cd apps/mobile && npx expo export --platform android   # proves the bundle builds
```

## Huddles and Clips

**Clips** (record a short video/audio message from the composer's ＋ menu → *Record a clip*) use
`expo-camera`, `expo-audio` and `expo-video`, which are in Expo Go, so they work everywhere.

**Huddles** (live calls) use LiveKit's React Native SDK (`@livekit/react-native` +
`@livekit/react-native-webrtc`). WebRTC is native code that **Expo Go doesn't include**, so huddles
need a **development build** (or a store build). The app detects this (`src/huddles/native.ts`):
in Expo Go it runs normally and huddle buttons stay hidden; the live indicator on conversations
still shows. The config plugins are already in `app.json` (`@livekit/react-native-expo-plugin`,
`@config-plugins/react-native-webrtc`, camera/microphone permissions, `expo-build-properties`
with Android minSdk 24, `expo-dev-client`).

Because `expo-dev-client` is installed, `expo start` now opens development builds by default.
For Expo Go use `pnpm --filter @huddle/mobile start:go` (or press `s` in the Expo CLI to switch).

Make a development build with EAS:

```bash
npm i -g eas-cli && eas login
cd apps/mobile
eas build:configure                       # once: creates eas.json
# eas.json → "build": { "development": { "developmentClient": true, "distribution": "internal" } }
eas build --profile development --platform ios       # or android; iOS simulator: add "ios": { "simulator": true }
# install the build on your phone (QR code / link from EAS), then:
pnpm --filter @huddle/mobile start        # the dev build connects to this Metro server
```

Or build locally with Xcode / Android Studio: `npx expo prebuild && npx expo run:ios` (or
`run:android`). After adding or changing native modules, make a new build.

In a huddle: mute, camera on/off, switch front/back camera, speaker/earpiece, emoji reactions,
leave, and the huddle thread. Incoming calls (DM huddles, invites) show a card at the top of any
screen; when the app is closed a push notification opens the conversation. Screen sharing from
phones isn't supported yet (it needs an iOS broadcast extension / Android foreground service);
you can watch other people's shared screens on the web.

The server's LiveKit URL must be reachable from the phone (e.g. `wss://chat.example.com/livekit`,
not `localhost`).

## Shipping builds (EAS)

```bash
npm i -g eas-cli && eas login
eas build:configure
eas build --platform ios       # or android / all
eas submit --platform ios
```

Set `EXPO_PUBLIC_API_URL` for each build profile in `eas.json` (`"env": {...}`). Bundle ids are
`com.huddle.app` in `app.json`; change them to your own before publishing.
