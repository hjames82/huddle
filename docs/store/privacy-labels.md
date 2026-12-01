# App Privacy (App Store) and Data safety (Google Play)

These answers describe what the **Broken apps and the broken.team service** do today. They must match
`apps/mobile/ios/Huddle/PrivacyInfo.xcprivacy` (Apple compares the two) and the
[privacy policy](https://broken.team/privacy). If the app starts collecting something new (analytics,
crash reporting, location...), update all three.

## What the app actually handles (source of truth)

| Data | Where it comes from | Stored | Why |
| --- | --- | --- | --- |
| Name, email address | Sign-up, Google / Apple / SSO sign-in | `users` | Account, sign-in, showing who wrote what |
| Phone number, pronouns, title, time zone, profile photo, other profile fields | Optional, entered by the user | `users`, `member_profiles`, `profile_field_values`, file storage | Profiles shown to teammates |
| Messages, threads, reactions, polls, canvases, lists | User | `messages` etc. | The service itself |
| Photos, videos, files | Picked by the user (photo library / document picker) | File storage (DigitalOcean / S3) | Sharing in conversations, avatars, custom emoji |
| Voice and video clips | Recorded by the user (microphone / camera) | File storage | Sharing in conversations |
| Huddle (call) audio and video | Live | **Not recorded**, relayed by LiveKit; only who joined and when is stored | Calls |
| User ID | Generated | `users.id` | Account |
| Push token (Expo / APNs device token) | Device | `push_devices` | Delivering notifications |
| Sign-in sessions: device label, IP address, user agent | Device | `sessions` | Security: "Where you're signed in", sign out remote devices |
| Read receipts, presence ("active"), last seen | Use of the app | `message_reads`, `workspace_members` | Features teammates see |
| GIF search terms | User (when a workspace turns GIPHY on) | Not stored; sent to GIPHY through the server | GIF picker |
| Payment / billing | **Website only**, Stripe Checkout | Stripe; we keep plan and seat count | Not collected by the app |

Not collected: precise or coarse location, contacts, browsing history, search history outside the app,
health, financial info in the app, advertising data, crash logs or analytics SDKs (none are bundled).
No tracking, no ads, no data sold or shared with data brokers.

Service providers that process data for us (not "sharing" under either store's definitions):
DigitalOcean (hosting, storage), Brevo (email), Expo push service and Apple APNs / Google FCM
(notifications), LiveKit (huddle media relay), Stripe (website billing), GIPHY (GIF search, if enabled),
and the AI provider a workspace connects (only if that workspace turns AI features on).

---

## App Store Connect → App Privacy

**Do you or your third-party partners collect data from this app?** Yes.

Tracking: **No** for every data type. (No IDFA, no ATT prompt; `NSPrivacyTracking` is false.)

| Category → Data type | Collected | Linked to the user | Used for tracking | Purposes |
| --- | --- | --- | --- | --- |
| Contact Info → Name | Yes | Yes | No | App Functionality |
| Contact Info → Email Address | Yes | Yes | No | App Functionality |
| Contact Info → Phone Number | Yes (optional profile field) | Yes | No | App Functionality |
| User Content → Emails or Text Messages | Yes (in-app messages) | Yes | No | App Functionality |
| User Content → Photos or Videos | Yes | Yes | No | App Functionality |
| User Content → Audio Data | Yes (voice/video clips) | Yes | No | App Functionality |
| User Content → Other User Content | Yes (files, canvases, lists, polls, reactions, profile fields) | Yes | No | App Functionality |
| Identifiers → User ID | Yes | Yes | No | App Functionality |
| Identifiers → Device ID | Yes (push token) | Yes | No | App Functionality |
| Usage Data → Product Interaction | Yes (read receipts, presence) | Yes | No | App Functionality |

Everything else (Health & Fitness, Financial Info, Location, Sensitive Info, Contacts, Browsing History,
Search History, Purchases, Diagnostics, Other Data): **Not collected**.

Notes for the form:

- "App Functionality" covers security uses too (sessions, IP addresses for "Where you're signed in"),
  so no separate purpose is needed. IP addresses aren't a data type on their own.
- Huddle audio/video is not collected (it isn't stored or used beyond the live call); Audio Data is
  ticked because of recorded clips.
- Purchases: paid plans are bought by workspace owners **on the website**, not through the app.
- If you add crash reporting (Sentry etc.) later: add Diagnostics → Crash Data / Performance Data, and the
  SDK's own privacy manifest must be present.

### Privacy manifest (`PrivacyInfo.xcprivacy`)

Collected data types: the ten above, all linked, not tracking, purpose App Functionality.

Required-reason APIs declared for the app (React Native and Expo pods ship their own manifests too, and
React Native's `pod install` merges them into the app's file):

| API category | Reason | Why |
| --- | --- | --- |
| UserDefaults | CA92.1 | React Native, expo-constants, expo-notifications, expo-system-ui read/write app-only defaults |
| File timestamp | C617.1, 3B52.1 | React Native and expo-file-system read timestamps of the app's own files and of documents the user picks |
| System boot time | 35F9.1 | React Native timing (elapsed-time measurement) |
| Disk space | E174.1 | expo-file-system checks free space before writing files |

---

## Google Play Console → App content → Data safety

**Does your app collect or share any of the required user data types?** Yes.

**Is all of the user data collected by your app encrypted in transit?** Yes (HTTPS/TLS only in release
builds; `network_security_config.xml` blocks cleartext).

**Which of the following methods of account creation does your app support?** Username and password;
OAuth (Sign in with Google, Sign in with Apple); other (single sign-on via the organization's identity
provider; one-time email code).

**Do you provide a way for users to request that their data is deleted?** Yes.
- Delete account URL: https://broken.team/delete-account
- In-app: You → Account & security → Delete account.

**Data shared with third parties:** None. (Service providers acting on our behalf are not "sharing".)

**Data collected:**

| Data type | Collected | Shared | Processed ephemerally | Required or optional | Purposes |
| --- | --- | --- | --- | --- | --- |
| Personal info → Name | Yes | No | No | Required | App functionality, Account management |
| Personal info → Email address | Yes | No | No | Required | App functionality, Account management |
| Personal info → User IDs | Yes | No | No | Required | App functionality, Account management |
| Personal info → Phone number | Yes | No | No | Optional | App functionality |
| Messages → Other in-app messages | Yes | No | No | Required | App functionality |
| Photos and videos → Photos | Yes | No | No | Optional | App functionality |
| Photos and videos → Videos | Yes | No | No | Optional | App functionality |
| Audio → Voice or sound recordings | Yes | No | No | Optional | App functionality |
| Files and docs → Files and docs | Yes | No | No | Optional | App functionality |
| App activity → App interactions | Yes | No | No | Required | App functionality |
| App activity → Other user-generated content | Yes | No | No | Optional | App functionality |
| Device or other IDs → Device or other IDs | Yes | No | No | Optional (only if notifications are allowed) | App functionality |

Not collected: Location, Financial info (in the app), Health and fitness, Contacts, Calendar, Web
browsing, App info and performance (no crash/diagnostics SDK), Search history.

Huddle audio: Google Play counts live audio relayed for a call as collected only if it's stored or used
beyond the call; it isn't, so "Voice or sound recordings" is ticked because of recorded clips only.

**Security practices to declare:** data encrypted in transit; users can request deletion; (optionally)
"Committed to follow the Play Families Policy": **No** (not for children).
