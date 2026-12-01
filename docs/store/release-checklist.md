# Release checklist: App Store and Google Play

Work top to bottom. Items marked **(owner)** need the owner's Apple / Google / Stripe accounts.

## 1. Before building

- [ ] **Website reachable by reviewers.** https://broken.team/privacy, /delete-account, /terms and /help stay
      public even while the website is offline (Coming Soon); the marketing pages don't. Check those URLs in
      a private browser window (signed out, so you don't see an admin preview).
- [ ] Privacy policy: legal review done; replace the "Draft for legal review" banners and placeholders
      (operator name, address, hosting region) in `apps/web/home/index.html` / `apps/web/home/config.ts`.
- [ ] Server deployed with migration `017_account_deletion.sql` (runs automatically on start).
- [ ] Email delivery works in production (Platform console → Integrations → Email): account deletion
      sends a confirmation code / confirmation email.
- [ ] Demo accounts and data ready (see review-notes.md), including the spare `delete-me` account.
- [ ] Version bumped: `expo.version` in `apps/mobile/app.json` and `CFBundleShortVersionString` in
      `apps/mobile/ios/Huddle/Info.plist`; build numbers (`CFBundleVersion`, `HUDDLE_ANDROID_VERSION_CODE`).

## 2. Store-rule checks (run in the repo)

- [ ] No purchase links or plan talk in the mobile app (Apple 3.1.1/3.1.3, Google Play Payments):

      grep -rniE "pricing|checkout|upgrade|billing|subscribe to|per month|/plans|trial" apps/mobile/app apps/mobile/src

      Expected: no user-facing matches (event-bus `subscribe(...)` calls are fine).
- [ ] Account deletion works end to end on a build: You → Account & security → Delete account.
- [ ] Privacy manifest valid and in the app bundle:

      python3 -c "import plistlib;plistlib.load(open('apps/mobile/ios/Huddle/PrivacyInfo.xcprivacy','rb'))"

      After `pod install`, React Native merges the pods' manifests into this file; commit the result if it
      changed. Keep `ios.privacyManifests` in `apps/mobile/app.json` in step.
- [ ] Info.plist permission strings are the specific ones from app.json (camera, microphone, photo
      library, local network); no `NSFaceIDUsageDescription`; `UIBackgroundModes` is `audio` only.
- [ ] Android manifest: no `SYSTEM_ALERT_WINDOW` in the merged manifest
      (`android/app/build/intermediates/merged_manifests/release/.../AndroidManifest.xml`);
      `POST_NOTIFICATIONS` present (from expo-notifications; the app asks at runtime on Android 13+).
- [ ] Tests: `pnpm -r typecheck`, `cd apps/server && pnpm test`, `cd apps/mobile && npx tsc --noEmit`.

## 3. iOS build and upload (owner)

- [ ] Apple Developer Program membership active; App ID `team.broken.app` with Sign in with Apple and
      Push Notifications (`scripts/ios-setup.sh` / Xcode registers them on first build).
- [ ] Production push: APNs key uploaded where the server expects it (see DEPLOY.md), and/or Expo push
      credentials for the EAS project (`EXPO_PUBLIC_EAS_PROJECT_ID`).
- [ ] Build with the production server baked in: `EXPO_PUBLIC_API_URL=https://broken.team`
      (otherwise the app defaults to `http://localhost:4000`).
- [ ] Archive in Xcode (Release), check the archive contains `PrivacyInfo.xcprivacy`, upload to App Store
      Connect, wait for processing; check the "Missing privacy manifest / required reason" email doesn't
      arrive (if it does, add the named API/reason to app.json `ios.privacyManifests` and the file).
- [ ] TestFlight: install on a real iPhone and iPad; sign in, send a message, start a huddle, receive a
      push, record a clip, delete the spare account.

## 4. App Store Connect (owner)

- [ ] New app: name "Broken: Team Chat", bundle ID `team.broken.app`, SKU, primary language English.
- [ ] Listing text, keywords, URLs, categories: [listing.md](listing.md).
- [ ] Screenshots: 6.9" iPhone (1320×2868 or 1290×2796) and 13" iPad (2064×2752); no prices.
- [ ] App Privacy: [privacy-labels.md](privacy-labels.md). Privacy Policy URL.
- [ ] Age rating: [age-rating.md](age-rating.md).
- [ ] Pricing: Free; availability; no In-App Purchases.
- [ ] Export compliance: uses only exempt encryption (HTTPS) — `ITSAppUsesNonExemptEncryption` is false.
- [ ] App Review Information: contact, demo account, notes from [review-notes.md](review-notes.md).
- [ ] Submit; release manually after approval.

## 5. Android build and upload (owner)

- [ ] Upload keystore created and kept safe; Play App Signing enabled. Build with
      `HUDDLE_ANDROID_KEYSTORE_*` set and `EXPO_PUBLIC_API_URL=https://broken.team`:
      `cd apps/mobile/android && ./gradlew bundleRelease` → `app-release.aab`.
- [ ] Push: FCM credentials configured for the Expo project (Android push goes through FCM).
- [ ] Internal testing track first: install, sign in, push, huddle, clip, delete the spare account,
      Android 13+ notification permission prompt appears.

## 6. Google Play Console (owner)

- [ ] Create app: "Broken: Team Chat", App, Free, declarations.
- [ ] Store listing: [listing.md](listing.md); graphics (icon 512, feature graphic 1024×500, phone and
      tablet screenshots).
- [ ] App content: privacy policy URL; App access (demo accounts); Ads: none; Content rating
      ([age-rating.md](age-rating.md)); Target audience 18+ (and 16–17); Data safety
      ([privacy-labels.md](privacy-labels.md)) with the account deletion URL
      https://broken.team/delete-account; Foreground service declaration (media playback).
- [ ] Closed testing: personal developer accounts created after Nov 2023 need 12+ testers for 14 days
      before production access.
- [ ] Production release with release notes.

## 7. After approval

- [ ] Add the store badges/links to https://broken.team/download (`apps/web/home/index.html`, download view).
- [ ] Watch support@ and privacy@ for deletion requests from people who can't sign in.
- [ ] Recreate the review `delete-me` account for the next submission.
