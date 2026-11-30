# Huddle mobile (iOS & Android)

React Native + Expo (SDK 58) app using **expo-router**. It shares types, the permission rules
and the typed API client with the server and web app through `@huddle/shared`, so a control an
admin turns off disappears here too.

## iOS app (Xcode on your Mac)

The native Xcode project is committed in `ios/`, so you build and run the iPhone/iPad app locally
with Xcode: no Expo Go, no Expo account, no EAS. The React Native code is the same; Xcode compiles
the native modules (LiveKit/WebRTC, camera, audio, video, notifications, Sign in with Apple…) and,
for Release builds, bundles the JavaScript into the app.

### What you need

- **A Mac with Xcode 16.1 or newer** (Xcode 26 recommended) from the App Store. Open it once so it
  installs its components, and add an iOS Simulator runtime (Xcode → Settings → Components, or
  `xcodebuild -downloadPlatform iOS`).
- **CocoaPods** 1.15+: `brew install cocoapods` (the setup script offers to install it).
- **Node 22.13+** and **pnpm 10** (`brew install node@22 pnpm`, or nvm + `corepack enable`).
- **An Apple ID** signed in to Xcode (Xcode → Settings → Accounts). A free Apple ID (*Personal Team*)
  is enough for the Simulator and your own iPhone; Sign in with Apple, push notifications and
  TestFlight need the paid **Apple Developer Program**.
- A Huddle server: the Docker install on the same Mac (`./scripts/setup.sh`, see DEPLOY.md) or a real
  server with HTTPS.

### One-command setup

From the repo root:

```bash
./scripts/ios-setup.sh            # or: pnpm ios:setup
```

It checks Xcode, CocoaPods, Node and pnpm, runs `pnpm install`, asks three things (each remembered,
so re-running is safe), runs `pod install` and opens `ios/Huddle.xcworkspace` in Xcode:

| Question | Where it goes (not committed) | Non-interactive |
| --- | --- | --- |
| Huddle server URL — default `http://<this Mac's LAN IP>:<HTTP_PORT from huddle/.env>` (found with `ipconfig getifaddr en0`) | `apps/mobile/.env` → `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_WEB_URL` | `--server URL`, `HUDDLE_SERVER_URL` |
| Apple Team ID (10 characters, Xcode → Settings → Accounts) | `ios/Signing.local.xcconfig` → `DEVELOPMENT_TEAM` | `--team-id`, `HUDDLE_IOS_TEAM_ID` |
| Bundle identifier — `com.huddle.app` may be taken, so use your own (e.g. `com.yourname.huddle`) | `ios/Signing.local.xcconfig` → `PRODUCT_BUNDLE_IDENTIFIER` | `--bundle-id`, `HUDDLE_IOS_BUNDLE_ID` |
| Paid Apple Developer Program team? | free team → the entitlements file without Sign in with Apple and push | `--free-team` / `--paid-team`, `HUDDLE_IOS_FREE_TEAM=1` |

It also writes `ios/.xcode.env.local` with the path of your `node`, because Xcode doesn't load your
shell profile (Homebrew, nvm, fnm, Volta and asdf all work). Use `--yes` to never prompt,
`--reset-env` to re-detect the server address (e.g. on a new Wi-Fi), `--help` for everything.

**Signing.** Automatic signing with your team. Capabilities: **Sign in with Apple**, **Push
Notifications** (`aps-environment` = development; Xcode switches it to production when you
distribute) and **Background Modes** (audio, voip — keeps a huddle going when you switch apps).
Xcode registers the App ID and capabilities on the first device build. With `--free-team` the app
is signed with `ios/Huddle/Huddle-FreeTeam.entitlements` instead (no Sign in with Apple, no push),
because a Personal Team can't sign those; everything else works, including huddles and in-app
banners. Apps signed by a free team stop opening after 7 days: build again.

### Run on the Simulator

```bash
pnpm ios:build                                   # Release, newest iPhone simulator
pnpm ios:build --simulator "iPad Air 13-inch (M3)"
```

`scripts/ios-build.sh` runs `xcodebuild`, then boots the simulator, installs and launches the app
with `xcrun simctl`. Release builds contain the JavaScript, so no Metro is needed. Or in Xcode:
pick a simulator in the toolbar and press **⌘R** (the *Huddle* scheme runs **Debug**, see below).

### Run on your iPhone or iPad

1. Connect it with a cable, unlock it and tap **Trust This Computer**.
2. Turn on **Developer Mode**: Settings → Privacy & Security → Developer Mode, restart, confirm.
   (The option appears after the phone has been connected to Xcode once.)
3. `pnpm ios:build --device` (or `--device-id <UDID or name>` with several connected). It builds
   with `-allowProvisioningUpdates -allowProvisioningDeviceRegistration`, so Xcode creates the
   signing certificate, registers the phone and makes the profile, then installs and launches with
   `xcrun devicectl`. In Xcode: pick the phone in the toolbar and press ⌘R.
4. First launch with a free team: iOS says *Untrusted Developer* → Settings → General → VPN & Device
   Management → your Apple ID → **Trust**.

### Point it at the Huddle server on your Mac (Docker)

- The phone and the Mac must be on the **same Wi-Fi**. `localhost` only works in the Simulator.
- The address is **baked in when the JavaScript is bundled**: change `apps/mobile/.env` (or run
  `./scripts/ios-setup.sh --reset-env`), then rebuild. Your LAN IP can change when you change
  networks; give the Mac a fixed IP (DHCP reservation) or use `http://<your-mac>.local:8080`.
- Plain `http://` is allowed **only for local network addresses** (App Transport Security
  `NSAllowsLocalNetworking`; arbitrary loads stay off). A real server must use `https://`.
- The first time, iOS asks to let Huddle find devices on your **local network**: allow it (Settings
  → Privacy & Security → Local Network → Huddle if you said no).
- macOS firewall: allow Docker to accept incoming connections (System Settings → Network →
  Firewall → Options), and port `HTTP_PORT` (8080) must be reachable: try
  `http://<LAN IP>:8080` in Safari on the phone.
- For shared links, email links and **huddles** from the phone, the server must advertise the LAN
  address too. In `huddle/.env`: `APP_URL=http://<LAN IP>:8080`,
  `LIVEKIT_URL=ws://<LAN IP>:8080/livekit`, `LIVEKIT_NODE_IP=<LAN IP>`, then `docker compose up -d`
  (the setup script prints these lines when it sees `localhost`).

### Debug builds with Metro (fast refresh)

The *Debug* configuration loads JavaScript from Metro through the development client
(`expo-dev-client`), so you see changes instantly:

```bash
pnpm --filter @huddle/mobile start:dev      # Metro on :8081, watches the whole monorepo
pnpm ios:build --debug                      # or ⌘R in Xcode (Debug is the scheme's default)
```

The app opens the dev launcher and connects to Metro (simulator: automatically; phone: it finds the
Mac on the same Wi-Fi, or enter `http://<LAN IP>:8081`). `EXPO_PUBLIC_*` values come from
`apps/mobile/.env` when Metro starts (restart it with `-c` after changing them). Release builds don't
need Metro. Expo Go is still possible (`pnpm --filter @huddle/mobile start:go`) but has no huddles.

### Release build and TestFlight

- **Release on a device:** `pnpm ios:build --device --release` (Release is the script's default).
  In Xcode: Product → Scheme → Edit Scheme → Run → Build Configuration → Release.
- **TestFlight / App Store** (paid team): create the app in [App Store Connect](https://appstoreconnect.apple.com)
  with your bundle id, set the server to your **https** address (`./scripts/ios-setup.sh --server https://chat.example.com`), then
  ```bash
  pnpm ios:build --archive          # xcodebuild archive → opens Xcode's Organizer
  ```
  In the Organizer: **Distribute App → App Store Connect → Upload** (let Xcode manage signing and the
  build number). Or `pnpm ios:build --archive --upload` uploads directly. Same in Xcode: choose *Any
  iOS Device*, Product → **Archive**. The build appears in App Store Connect → TestFlight after
  processing. Set the version in `app.json` (`expo.version`) before regenerating, or in Xcode →
  Huddle target → General.

### How the project is set up (monorepo)

- **Dependencies** are hoisted to the workspace root (`node-linker=hoisted` in `.npmrc`). The
  Podfile and Expo autolinking resolve `react-native`, `expo` and every native module with Node from
  `apps/mobile/ios`, which finds them in `../../node_modules`.
- **Bundle React Native code and images** (an Xcode build phase) runs `expo export:embed` with entry
  `expo-router/entry` and `metro.config.js`, which watches the workspace root so `@huddle/shared`
  (TypeScript source) is bundled. It reads `apps/mobile/.env`. Debug skips it (Metro serves the
  code); Release embeds `main.jsbundle` compiled to Hermes bytecode.
- **Node for Xcode**: `ios/.xcode.env` looks in the usual places; `ios/.xcode.env.local` (written by
  the setup script) wins.
- **Signing**: `ios/Signing.xcconfig` (committed defaults) includes `ios/Signing.local.xcconfig`
  (yours). Values you set in Xcode's Signing & Capabilities tab are saved on the target and win.
- Not committed: `ios/Pods`, `ios/build`, `ios/Huddle.xcworkspace` (made by `pod install`),
  `xcuserdata`, `.xcode.env.local`, `Signing.local.xcconfig`, `apps/mobile/.env`. Commit
  `ios/Podfile.lock` after your first `pod install` if you want everyone on the same pod versions.

### Changing native code, and regenerating `ios/`

`ios/` is the **source of truth**: open it in Xcode, and commit what you change. It was generated by
Expo's prebuild from `app.json` and the config plugins, and can be generated again when native
dependencies change (adding/upgrading a package with native code, an Expo SDK upgrade, a new config
plugin or permission):

```bash
pnpm --filter @huddle/mobile ios:prebuild     # = expo prebuild --platform ios --clean
cd apps/mobile/ios && pod install
```

**This deletes and rewrites `ios/`, including anything you changed in Xcode.** So keep native
changes in config: `app.json` (permissions, Info.plist keys, plugins) or the local config plugin
`plugins/withHuddleIos.js` (the signing xcconfig, free-team entitlements, `.xcode.env`). Check
`git diff apps/mobile/ios` afterwards and re-apply anything that isn't config-driven. For JavaScript
changes or new JS-only packages nothing needs regenerating; for a new native package, `pnpm install`
+ `pod install` is often enough.

### Push notifications

With no Expo services, the iOS app registers its **native APNs device token** and your server
pushes straight to Apple. A platform admin adds an APNs key once in **Platform admin →
Integrations → Push notifications (APNs)** (Team ID, Key ID, `.p8`, bundle id; DEPLOY.md →
Notifications has the steps). Needs a paid team; the Simulator can't receive remote push; builds
from Xcode use Apple's sandbox, TestFlight/App Store production (the server works out which).
If you set `EXPO_PUBLIC_EAS_PROJECT_ID`, the app registers an Expo push token instead and the
server delivers through Expo's push service (`exp.host`), as Android does.

### Troubleshooting

- **`pod install` fails**: run `pod repo update` or `pod install --repo-update` (the setup script
  retries this). *"Unable to find a specification for LiveKitWebRTC"*: the Podfile also needs
  `https://github.com/livekit/podspecs.git`; check you can reach GitHub. *"node: command not found"*
  or a wrong path: make sure `node -v` works in the same terminal. Apple silicon + Ruby errors
  (`ffi`): `brew install cocoapods` instead of the system gem. After upgrading packages:
  `rm -rf ios/Pods ios/Podfile.lock && pod install`.
- **"Sandbox is not in sync with the Podfile.lock"**: run `pod install` in `apps/mobile/ios`.
- **Opened `Huddle.xcodeproj`**: open `Huddle.xcworkspace` (it includes the Pods).
- **Signing**: *"Signing for Huddle requires a development team"* → `./scripts/ios-setup.sh
  --team-id …` or pick the team in Signing & Capabilities. *"Failed to register bundle identifier"*
  / *"not available"* → the bundle id is taken: choose your own with `--bundle-id`. *"Personal
  development teams… do not support the Push Notifications / Sign in with Apple capability"* →
  `./scripts/ios-setup.sh --free-team`. *"No profiles for … were found"* → build once from Xcode, or
  keep `-allowProvisioningUpdates` (the script passes it). Device not listed → Developer Mode,
  Trust, or Xcode → Window → Devices and Simulators.
- **"No bundle URL present"** / red screen *Could not connect to development server*: that's a Debug
  build without Metro. Start `pnpm --filter @huddle/mobile start:dev`, or build Release
  (`pnpm ios:build`). On a phone, Mac and phone must share the Wi-Fi.
- **The app can't reach the server**: check `apps/mobile/.env` (it's baked into Release builds:
  rebuild after changing it), open the URL in Safari on the phone, allow Local Network for Huddle,
  and allow Docker through the macOS firewall. `http://` to a non-local host is blocked by iOS.
- **Node not found in Xcode** (*"node: No such file or directory"*, `NODE_BINARY`): re-run the setup
  script or put `export NODE_BINARY=/opt/homebrew/bin/node` (your `which node`) in
  `ios/.xcode.env.local`.
- **Hermes** (*"hermesc not found"*, *"Hermes is enabled but the hermesc binary could not be
  found"*): run `pod install` again (it downloads Hermes); `rm -rf ios/Pods ios/build` first if it
  persists. Hermes is the JS engine (`expo.jsEngine` in `ios/Podfile.properties.json`).
- **Build fails after pulling changes**: `pnpm install && (cd apps/mobile/ios && pod install)`, then
  Product → Clean Build Folder (⇧⌘K) or `pnpm ios:build --clean`.
- **Huddles connect but there's no audio/video from the phone**: LiveKit must advertise your LAN
  IP (`LIVEKIT_NODE_IP`), see above.

## Run it with Expo (any OS)

```bash
# from the repo root
pnpm install
pnpm dev:server            # API on :4000 (needs Postgres; see the root README)
cp apps/mobile/.env.example apps/mobile/.env
pnpm dev:mobile            # = expo start
```

`expo start` opens development builds (like the Xcode Debug build above) by default. For Expo Go
use `pnpm --filter @huddle/mobile start:go`, then scan the QR code (no huddles in Expo Go). Press
`i` / `a` for a simulator/emulator.

**Pointing the app at the server.** `EXPO_PUBLIC_API_URL` (in `apps/mobile/.env`) defaults to
`http://localhost:4000`, which only works in the iOS simulator and web:

| Where the app runs | `EXPO_PUBLIC_API_URL` |
| --- | --- |
| iOS simulator / web | `http://localhost:4000` |
| Android emulator | `http://10.0.2.2:4000` |
| Physical phone | `http://<your computer's LAN IP>:4000` — same Wi-Fi |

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
event, `src/notify.tsx`); when it's closed or in the background, a **push** (straight from your
server to Apple for the Xcode-built iOS app, or through Expo's push service) with the app icon badge set to your unread DMs + mentions. Tapping either opens the
message (`huddle://w/:wid/c/:cid/m/:mid`, switching workspace if needed). The app reports which
conversation is on screen (`focus` socket event), so you're never pushed about what you're reading.
Preferences: **You → Notification preferences**.

**Push notifications.** iOS built in Xcode: add an APNs key in Platform admin → Integrations (see
*iOS app → Push notifications* above). Android (and iOS builds made with EAS) use Expo's push
service and need an EAS project id: run `npx eas init`, then set `EXPO_PUBLIC_EAS_PROJECT_ID` in
`apps/mobile/.env` (or `expo.extra.eas.projectId` in `app.json`; `app.config.js` merges the two) and
make a build with push credentials (an FCM V1 key in expo.dev for Android). Without either the app
still shows in-app banners. Details in DEPLOY.md → Notifications.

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
  notifications.ts       local notifications, push token registration (Expo or native APNs)
  mentions.ts  time.ts  theme.ts  config.ts
  components/            ui kit, MessageItem, MessageBody, Composer, ActionSheet, …
metro.config.js          monorepo setup so @huddle/shared (TS source) resolves
ios/                     the Xcode project (committed; see "iOS app (Xcode on your Mac)")
plugins/withHuddleIos.js config plugin for ios/: signing xcconfig, free-team entitlements, .xcode.env
```

## Checks

```bash
pnpm --filter @huddle/mobile typecheck
cd apps/mobile && npx expo export --platform android   # proves the bundle builds
# what Xcode's "Bundle React Native code and images" phase runs for Release (works on Linux too):
cd apps/mobile && npx expo export:embed --platform ios --dev false --entry-file ../../node_modules/expo-router/entry.js \
  --bundle-output /tmp/ios/main.jsbundle --assets-dest /tmp/ios
npx expo config --type introspect >/dev/null            # all config plugins load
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

On a Mac, the Xcode build (*iOS app (Xcode on your Mac)* above) includes everything huddles need,
Debug and Release. Alternatively, make a development build with EAS (cloud):

```bash
npm i -g eas-cli && eas login
cd apps/mobile
eas build:configure                       # once: creates eas.json
# eas.json → "build": { "development": { "developmentClient": true, "distribution": "internal" } }
eas build --profile development --platform ios       # or android; iOS simulator: add "ios": { "simulator": true }
# install the build on your phone (QR code / link from EAS), then:
pnpm --filter @huddle/mobile start        # the dev build connects to this Metro server
```

Android locally: `npx expo run:android` (generates `android/` and builds with Gradle). After
adding or changing native modules, make a new build (iOS: see *regenerating `ios/`*).

In a huddle: mute, camera on/off, switch front/back camera, speaker/earpiece, emoji reactions,
leave, and the huddle thread. Incoming calls (DM huddles, invites) show a card at the top of any
screen; when the app is closed a push notification opens the conversation. Screen sharing from
phones isn't supported yet (it needs an iOS broadcast extension / Android foreground service);
you can watch other people's shared screens on the web.

The server's LiveKit URL must be reachable from the phone (e.g. `wss://chat.example.com/livekit`,
not `localhost`).

## Shipping builds with EAS (optional)

Not needed for iOS: archive in Xcode and upload to TestFlight (*Release build and TestFlight*
above). EAS remains an option, e.g. for Android store builds:

```bash
npm i -g eas-cli && eas login
eas build:configure
eas build --platform ios       # or android / all
eas submit --platform ios
```

Set `EXPO_PUBLIC_API_URL` for each build profile in `eas.json` (`"env": {...}`). Bundle ids are
`com.huddle.app` in `app.json`; change them to your own before publishing.
