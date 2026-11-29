# Huddle design reference

Approved direction: Slack-style layout and density with Huddle's own identity.
Mockup: https://claude.ai/artifact/4oTmWbRud9pvs1TZiuqZxp (source files in this folder:
`Main.dc.html` = desktop, `MobileHome.dc.html`, `MobileChannel.dc.html`). The files are plain
HTML with inline styles plus a small template syntax (`{{frame}}` etc. = theme colours below).

## Tokens
- Font: Lato 400/700/900 (self-host via @fontsource/lato on web; expo-font on mobile). Body 15px/22px desktop, 16px mobile.
- Text #1D1C1D, secondary #616061, borders #E2E2E2 / #DDDDDD, hover row #F8F8F8, chip bg #F2F2F2.
- Links #1264A3. Mention highlight bg #FCEFC7. Own reaction: border #1D9BD1 bg #E8F5FA text #1264A3.
- Badges / "New" line: #E5484D. Presence: active #2BAC76, away = hollow ring.
- Avatars: rounded squares (radius 8px at 36px, 5px at 20px).
- Themes (frame = top bar + rail, sidebar, active row, accent = primary buttons/Send/tab underline):
  - Indigo (default): #221D52, #2F2A6B, #5B5BD6, #4F46E5
  - Ocean: #0B2A45, #103A5E, #1D7FC4, #0F6CBD
  - Forest: #13312A, #1B4238, #2E8B6E, #1F7A5C
  - Graphite: #1C1D21, #27282D, #4A5CD1, #3B4CC0
- Radii: panel 10px, buttons/inputs 6–8px, composer 10px, pills fully rounded.
- Dark mode: same structure; content bg #1A1D21, text #D1D2D3, borders #35373B.
