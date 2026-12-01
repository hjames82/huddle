# Age and content rating answers

Broken is a workplace communication app. The Terms of Service require users to be **16 or older**
(https://broken.team/terms), and the app is not directed at children. The app itself contains no
built-in content of the kinds the questionnaires ask about; what users post is user-generated content
inside invite-only workspaces, moderated by each workspace's owners and admins.

## Apple App Store (App Information → Age Rating)

Answer **None** to every content-frequency question:

| Question | Answer |
| --- | --- |
| Cartoon or fantasy violence | None |
| Realistic violence | None |
| Prolonged graphic or sadistic realistic violence | None |
| Profanity or crude humor | None |
| Mature or suggestive themes | None |
| Horror or fear themes | None |
| Medical or treatment information | None |
| Alcohol, tobacco or drug use or references | None |
| Simulated gambling | None |
| Sexual content or nudity | None |
| Graphic sexual content and nudity | None |
| Guns or other weapons | None |

Capabilities / additional questions:

| Question | Answer | Why |
| --- | --- | --- |
| Unrestricted web access (in-app web browser) | No | Links open in the system browser; the in-app browser is used only for sign-in (Google, Apple, SSO) |
| User-generated content | Yes | Messages, files, canvases |
| Messaging and chat | Yes | Core feature |
| Advertising | No | |
| Contests | No | |
| Gambling | No | |
| Parental controls | No | |
| Age assurance | No | |
| Made for Kids | No | |

Apple computes the rating from these answers. Because the Terms require users to be 16+, choose the
**16+** age rating override if App Store Connect offers it (or 17+ on the older scale). A higher rating
than computed is always allowed.

Guideline 1.2 (user-generated content) expects: a way to filter objectionable material, a way to report
offensive content, a way to block abusive users, and published contact information. Today Broken has
invite-only workspaces, admins who can delete any message and deactivate members, retention and audit
logs, and support@broken.team for abuse reports; it does **not** yet have an in-app "Report message" or
"Block user" action. Explain the B2B model in the review notes (see review-notes.md). If review asks for
it, adding Report and Block to the message and profile menus is the fix.

## Google Play (App content → Content rating, IARC questionnaire)

- Email for IARC: support@broken.team
- Category: **All Other App Types** (or "Social or Communication" if offered; Broken is a communication app,
  not a game).

| Question | Answer |
| --- | --- |
| Does the app contain violence, sexuality, offensive language, controlled substances, gambling? | No (to each) |
| Can users interact or exchange content with other users? | **Yes** |
| Can users share user-generated content with each other (text, images, files)? | **Yes** |
| Does the app share the user's current physical location with other users? | No |
| Does the app allow users to purchase digital goods? | No |
| Does the app contain unrestricted internet access (a web browser)? | No |
| Is the app a web browser or search engine? | No |
| Is the app primarily a news or educational app? | No |

Expected result: a low age rating with the interactive elements **"Users Interact"** (and "Shares Info"
is not set, since location isn't shared).

## Google Play (App content → Target audience and content)

- Target age groups: **18 and over** (optionally also **16–17**). Do not select any group under 13, so the
  Families policy doesn't apply.
- Appeal to children: No.
- Ads: No ads.

## Other Play "App content" declarations

| Declaration | Answer |
| --- | --- |
| Ads | No ads |
| App access | Restricted: needs an account. Give the demo account (see review-notes.md) |
| Government app | No |
| Financial features | None |
| Health | None |
| News app | No |
| COVID-19 | No |
| Data safety | See privacy-labels.md |
| Foreground service permissions | `FOREGROUND_SERVICE_MEDIA_PLAYBACK` (expo-audio media controls while playing clips/audio). Describe it as "plays voice/video clips and huddle audio with media controls while the app is in the background"; Play may ask for a short video |
| Photo and video permissions | Not needed: the app uses the system photo picker; `READ_EXTERNAL_STORAGE` is limited to Android 12 and lower |
