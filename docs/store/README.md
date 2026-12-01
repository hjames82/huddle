# App Store and Google Play submission kit

Everything the store listings and review forms ask for, written to match what the code actually does
(as of this commit). Fill the `«placeholders»`, paste, submit.

| File | What it is |
| --- | --- |
| [listing.md](listing.md) | Name, subtitle, promotional text, descriptions, keywords, categories, URLs for both stores |
| [privacy-labels.md](privacy-labels.md) | App Store "App Privacy" answers and Google Play "Data safety" answers, with the reasoning |
| [age-rating.md](age-rating.md) | App Store age rating and Google Play content rating (IARC) questionnaire answers |
| [review-notes.md](review-notes.md) | App Review / Play review notes template: demo accounts, what to try, policy explanations |
| [release-checklist.md](release-checklist.md) | Step-by-step release checklist for both stores |

## URLs

| | URL |
| --- | --- |
| Marketing | https://broken.team |
| Support | https://broken.team/help |
| Privacy policy | https://broken.team/privacy |
| Account deletion (Google Play "Delete account URL"; also linked from the privacy policy) | https://broken.team/delete-account |
| Terms of Service (Apple "EULA": use the standard Apple EULA, or this) | https://broken.team/terms |
| In-app deletion on the web (signed in) | https://broken.team/account?delete=1 |

**Important:** while `COMING_SOON` is on (see `apps/server/src/lib/siteGate.ts` and `deploy/Caddyfile`),
every website page, including `/privacy` and `/delete-account`, shows the Coming Soon page to reviewers.
Turn it off (or otherwise open those pages) before you submit, or both stores will reject the listing for
an unreachable privacy policy / deletion URL.

## How the app handles the store rules (for reference)

- **Account deletion (Apple 5.1.1(v), Google Play User Data policy).** In-app: You → Account & security →
  Delete account (mobile, `apps/mobile/app/delete-account.tsx`), Preferences → Account & security → Delete
  account (web, `apps/web/src/components/DeleteAccount.tsx`). Server: `GET/POST /api/me/delete`,
  `POST /api/me/delete/code` (`apps/server/src/lib/accountDeletion.ts` has the full policy). Public page:
  `/delete-account` on the website.
- **No in-app purchases, no purchase links (Apple 3.1.1 / 3.1.3, Google Play Payments).** The mobile apps
  contain no plans, prices, upgrade buttons or links to pricing/checkout. Paid plans are bought by
  workspace owners on the website (multiplatform B2B service). Keep it that way: a release check greps for
  it (see the checklist).
- **Privacy manifest (Apple).** `apps/mobile/ios/Huddle/PrivacyInfo.xcprivacy`, generated from
  `ios.privacyManifests` in `apps/mobile/app.json` (keep both in step; `expo prebuild` rewrites the file
  from app.json). React Native's `pod install` also merges the pods' own manifests into it.
- **Sign in with Apple (Apple 4.8).** Offered next to Google sign-in.
- **Permission strings.** Camera, microphone and photo library only; each says what it's for. Face ID is not
  used (the string was removed). No `voip` background mode (no PushKit/CallKit).
