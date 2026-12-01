#!/usr/bin/env bash
# One-time (and safe to re-run) setup for building the Broken iOS app with Xcode on your Mac.
#
#   ./scripts/ios-setup.sh                         # interactive: asks for team / bundle id once
#   ./scripts/ios-setup.sh --team-id ABCDE12345 --bundle-id com.example.broken
#   ./scripts/ios-setup.sh --free-team             # Personal Team: no Sign in with Apple / push
#   ./scripts/ios-setup.sh --server https://broken.team
#
# It checks Xcode, CocoaPods, Node and pnpm; runs `pnpm install`; writes apps/mobile/.env (the
# server address baked into the app), ios/Signing.local.xcconfig (your team and bundle id) and
# ios/.xcode.env.local (which node Xcode uses); runs `pod install`; and opens the workspace.
# Nothing it writes is committed. See apps/mobile/README.md → "iOS app (Xcode on your Mac)".
#
# Environment variables (instead of flags or prompts): HUDDLE_IOS_TEAM_ID, HUDDLE_IOS_BUNDLE_ID,
# HUDDLE_IOS_FREE_TEAM=1, HUDDLE_SERVER_URL, HUDDLE_WEB_URL.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MOBILE="$ROOT/apps/mobile"
IOS="$MOBILE/ios"

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
info() { printf '  %s\n' "$*"; }
ok() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*" >&2; }
die() { printf '\n\033[31mError:\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  sed -n '2,16p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  cat <<'EOF'
Options:
  --team-id ID        Apple Developer Team ID (10 characters; Xcode → Settings → Accounts)
  --bundle-id ID      Bundle identifier, e.g. com.yourname.broken (default team.broken.app)
  --free-team         Free Apple ID (Personal Team): builds without Sign in with Apple and push
  --paid-team         Apple Developer Program team (the default)
  --server URL        Broken server the app talks to (default http://<this Mac's LAN IP>:<HTTP_PORT>)
  --web-url URL       Web app address for shared links (default: same as --server)
  --reset-env         Rewrite the server address in apps/mobile/.env even if it is already set
  --no-install        Skip `pnpm install`
  --no-pods           Skip `pod install`
  --no-open           Don't open Xcode at the end
  -y, --yes           Don't ask questions; use flags, environment variables and defaults
  -h, --help          Show this help
EOF
}

TEAM_ID="${HUDDLE_IOS_TEAM_ID:-}"
BUNDLE_ID="${HUDDLE_IOS_BUNDLE_ID:-}"
FREE_TEAM="${HUDDLE_IOS_FREE_TEAM:-}"
SERVER_URL="${HUDDLE_SERVER_URL:-}"
WEB_URL="${HUDDLE_WEB_URL:-}"
RESET_ENV=0
DO_INSTALL=1
DO_PODS=1
DO_OPEN=1
ASSUME_YES=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --team-id) TEAM_ID="${2:?--team-id needs a value}"; shift 2 ;;
    --bundle-id) BUNDLE_ID="${2:?--bundle-id needs a value}"; shift 2 ;;
    --free-team) FREE_TEAM=1; shift ;;
    --paid-team) FREE_TEAM=0; shift ;;
    --server) SERVER_URL="${2:?--server needs a URL}"; RESET_ENV=1; shift 2 ;;
    --web-url) WEB_URL="${2:?--web-url needs a URL}"; RESET_ENV=1; shift 2 ;;
    --reset-env) RESET_ENV=1; shift ;;
    --no-install) DO_INSTALL=0; shift ;;
    --no-pods) DO_PODS=0; shift ;;
    --no-open) DO_OPEN=0; shift ;;
    -y | --yes) ASSUME_YES=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; die "Unknown option: $1" ;;
  esac
done

[[ "$(uname -s)" == "Darwin" ]] || die "This script builds the iOS app and only runs on macOS (it needs Xcode)."
[[ -d "$IOS" ]] || die "apps/mobile/ios is missing. Regenerate it with: pnpm --filter @huddle/mobile ios:prebuild"

interactive() { [[ $ASSUME_YES -eq 0 && -t 0 && -t 1 ]]; }
ask() { # ask "Question" default → prints the answer
  local answer
  if interactive; then
    read -r -p "  $1 [${2}]: " answer || true
    printf '%s' "${answer:-$2}"
  else
    printf '%s' "$2"
  fi
}
confirm() { # confirm "Question" (default yes)
  interactive || return 0
  local a
  read -r -p "  $1 [Y/n]: " a || true
  [[ -z "$a" || "$a" =~ ^[Yy] ]]
}
version_ge() { # version_ge 16.2 16.1 → true when $1 >= $2 (numeric, dot-separated)
  local IFS=. i
  local -a a b
  read -r -a a <<<"${1%%[^0-9.]*}"
  read -r -a b <<<"${2%%[^0-9.]*}"
  for ((i = 0; i < ${#a[@]} || i < ${#b[@]}; i++)); do
    if ((10#${a[i]:-0} > 10#${b[i]:-0})); then return 0; fi
    if ((10#${a[i]:-0} < 10#${b[i]:-0})); then return 1; fi
  done
  return 0
}
# Read KEY from a simple KEY=value file (no shell evaluation).
read_kv() { [[ -f "$2" ]] && sed -n "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*//p" "$2" | tail -n 1 | sed 's/^"//; s/"$//' || true; }

# ------------------------------------------------------------------ Xcode
bold "1/6  Xcode"
MIN_XCODE=16.1
if ! XCODE_PATH="$(xcode-select -p 2>/dev/null)" || [[ "$XCODE_PATH" != *Xcode*.app* ]]; then
  die "Full Xcode is required (not just the Command Line Tools).
  1. Install Xcode from the App Store (or https://developer.apple.com/xcode/), open it once.
  2. sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
  3. Run this script again."
fi
XCODE_VERSION="$(xcodebuild -version 2>/dev/null | awk '/^Xcode/ {print $2}')"
[[ -n "$XCODE_VERSION" ]] || die "xcodebuild doesn't work. Open Xcode once to finish installing, or run: sudo xcodebuild -license accept"
version_ge "$XCODE_VERSION" "$MIN_XCODE" || die "Xcode $XCODE_VERSION is too old; React Native needs Xcode $MIN_XCODE or newer. Update Xcode from the App Store."
ok "Xcode $XCODE_VERSION ($XCODE_PATH)"
if ! xcodebuild -checkFirstLaunchStatus >/dev/null 2>&1; then
  warn "Xcode still needs to install its components. Running: sudo xcodebuild -runFirstLaunch"
  sudo xcodebuild -runFirstLaunch || die "Open Xcode once and let it finish installing components, then run this again."
fi
if ! xcrun simctl list runtimes 2>/dev/null | grep -q '^iOS'; then
  warn "No iOS Simulator runtime installed. Install one with:  xcodebuild -downloadPlatform iOS"
  warn "(or Xcode → Settings → Components). You can still build for a connected iPhone."
fi

# ------------------------------------------------------------------ Node and pnpm
bold "2/6  Node and pnpm"
command -v node >/dev/null || die "Node.js is not installed. Install Node 22 LTS or newer: brew install node@22 (or nvm install 22)."
NODE_BIN="$(command -v node)"
NODE_VERSION="$(node -p 'process.versions.node')"
version_ge "$NODE_VERSION" "22.13.0" || die "Node $NODE_VERSION is too old; Expo SDK 58 needs Node 22.13 or newer (brew install node@22, or nvm install 22)."
ok "Node $NODE_VERSION ($NODE_BIN)"
if ! command -v pnpm >/dev/null; then
  if command -v corepack >/dev/null; then
    info "pnpm not found; enabling it with corepack (the version pinned in package.json)"
    COREPACK_BIN="$(dirname "$(command -v corepack)")"
    if [[ -w "$COREPACK_BIN" ]]; then
      corepack enable pnpm
    else
      # Node from the nodejs.org installer puts its bin folder in /usr/local/bin, owned by root.
      # Install the pnpm shim in your home folder instead, so no admin password is needed.
      USER_BIN="$HOME/.local/bin"
      mkdir -p "$USER_BIN"
      corepack enable pnpm --install-directory "$USER_BIN"
      export PATH="$USER_BIN:$PATH"
      PROFILE="$HOME/.zprofile"
      if ! grep -qs 'HOME/.local/bin' "$PROFILE"; then
        printf '\n# Added by Broken scripts/ios-setup.sh: pnpm shim from corepack\nexport PATH="$HOME/.local/bin:$PATH"\n' >>"$PROFILE"
        info "Added ~/.local/bin to your PATH in $PROFILE (open a new Terminal window for it to apply there)."
      fi
    fi
  fi
  command -v pnpm >/dev/null || die "pnpm is not installed. Install it with: npm install -g pnpm@10 (or brew install pnpm)."
fi
ok "pnpm $(pnpm --version)"
if [[ $DO_INSTALL -eq 1 ]]; then
  info "pnpm install (workspace root)…"
  (cd "$ROOT" && pnpm install) || die "pnpm install failed (see above)."
  ok "JavaScript dependencies installed"
fi
[[ -d "$ROOT/node_modules/expo" && -d "$ROOT/node_modules/react-native" ]] || die "node_modules/expo is missing. Run pnpm install in $ROOT."

# Which node Xcode's build phases use (Xcode doesn't read your shell profile: nvm, fnm, asdf…).
cat >"$IOS/.xcode.env.local" <<EOF
# Written by scripts/ios-setup.sh (not committed): the node Xcode build phases use.
export NODE_BINARY="$NODE_BIN"
EOF
ok "ios/.xcode.env.local → NODE_BINARY=$NODE_BIN"

# ------------------------------------------------------------------ CocoaPods
bold "3/6  CocoaPods"
if ! command -v pod >/dev/null; then
  if command -v brew >/dev/null; then
    if confirm "CocoaPods is not installed. Install it with Homebrew (brew install cocoapods)?"; then
      brew install cocoapods
    fi
  fi
  command -v pod >/dev/null || die "CocoaPods is required. Install it with one of:
    brew install cocoapods                 (recommended; https://brew.sh)
    sudo gem install cocoapods             (system Ruby; may need: sudo gem install -n /usr/local/bin cocoapods)
  then run this script again."
fi
POD_VERSION="$(pod --version 2>/dev/null | tail -n 1)"
version_ge "$POD_VERSION" "1.15.0" || die "CocoaPods $POD_VERSION is too old; update it (brew upgrade cocoapods, or sudo gem install cocoapods)."
ok "CocoaPods $POD_VERSION"

# ------------------------------------------------------------------ Server address
bold "4/6  Server address (apps/mobile/.env)"
ENV_FILE="$MOBILE/.env"
CURRENT_URL="$(read_kv EXPO_PUBLIC_API_URL "$ENV_FILE")"
lan_ip() {
  local ip="" n
  for n in 0 1 2 3 4 5 6; do
    ip="$(ipconfig getifaddr "en$n" 2>/dev/null || true)"
    [[ -n "$ip" ]] && break
  done
  printf '%s' "$ip"
}
if [[ -z "$SERVER_URL" && ( $RESET_ENV -eq 1 || -z "$CURRENT_URL" || "$CURRENT_URL" == "http://localhost:4000" ) ]]; then
  HTTP_PORT="$(read_kv HTTP_PORT "$ROOT/.env")"
  HTTP_PORT="${HTTP_PORT:-8080}"
  IP="$(lan_ip)"
  if [[ -n "$IP" ]]; then
    DEFAULT_URL="http://$IP:$HTTP_PORT"
  else
    warn "Couldn't find this Mac's LAN IP (Wi-Fi off?). Using localhost, which only works in the Simulator."
    DEFAULT_URL="http://localhost:$HTTP_PORT"
  fi
  info "The app talks to one Broken server, baked in when the JavaScript is bundled."
  info "Default: your Docker install on this Mac ($DEFAULT_URL; HTTP_PORT from huddle/.env)."
  SERVER_URL="$(ask "Broken server URL" "$DEFAULT_URL")"
fi
if [[ -n "$SERVER_URL" ]]; then
  SERVER_URL="${SERVER_URL%/}"
  [[ "$SERVER_URL" =~ ^https?://[^[:space:]/]+(:[0-9]+)?(/.*)?$ ]] || die "Not a URL: $SERVER_URL (expected e.g. http://192.168.1.20:8080 or https://broken.team)"
  WEB_URL="${WEB_URL:-$SERVER_URL}"
  WEB_URL="${WEB_URL%/}"
  [[ -f "$ENV_FILE" ]] || cp "$MOBILE/.env.example" "$ENV_FILE"
  set_kv() { # set_kv KEY VALUE (replaces the line, commented or not, or appends)
    local tmp
    tmp="$(mktemp)"
    if grep -Eq "^#?[[:space:]]*$1=" "$ENV_FILE"; then
      awk -v k="$1" -v v="$2" 'BEGIN{done=0} { if (!done && $0 ~ "^#?[[:space:]]*" k "=") { print k "=" v; done=1 } else print }' "$ENV_FILE" >"$tmp"
    else
      cat "$ENV_FILE" >"$tmp"
      printf '%s=%s\n' "$1" "$2" >>"$tmp"
    fi
    mv "$tmp" "$ENV_FILE"
  }
  set_kv EXPO_PUBLIC_API_URL "$SERVER_URL"
  set_kv EXPO_PUBLIC_WEB_URL "$WEB_URL"
  CURRENT_URL="$SERVER_URL"
fi
ok "EXPO_PUBLIC_API_URL=$CURRENT_URL"
case "$CURRENT_URL" in
  https://*) ;;
  http://localhost* | http://127.*) warn "localhost works in the Simulator only; a real iPhone needs your Mac's LAN IP (re-run with --reset-env)." ;;
  http://*)
    host="${CURRENT_URL#http://}"; host="${host%%[:/]*}"
    if [[ "$host" =~ ^[0-9.]+$ || "$host" == *.local || "$host" != *.* ]]; then
      info "Plain http is allowed for local network addresses only (App Transport Security: NSAllowsLocalNetworking)."
    else
      warn "iOS blocks plain http to internet hosts like $host. Use https:// for a real server."
    fi ;;
esac
# A local Docker install advertises localhost for links and huddles; phones need the LAN address.
if [[ -f "$ROOT/.env" && "$CURRENT_URL" == http://* ]]; then
  APP_URL_SERVER="$(read_kv APP_URL "$ROOT/.env")"
  LIVEKIT_SERVER="$(read_kv LIVEKIT_URL "$ROOT/.env")"
  if [[ "$APP_URL_SERVER" == *localhost* || "$LIVEKIT_SERVER" == *localhost* ]]; then
    lanhost="${CURRENT_URL#http://}"; lanhost="${lanhost%%/*}"
    warn "huddle/.env still uses localhost (APP_URL=$APP_URL_SERVER, LIVEKIT_URL=${LIVEKIT_SERVER:-unset})."
    warn "For links, email and huddles from your phone, set in huddle/.env and run docker compose up -d:"
    warn "  APP_URL=http://$lanhost   LIVEKIT_URL=ws://$lanhost/livekit   LIVEKIT_NODE_IP=${lanhost%%:*}"
  fi
fi

# ------------------------------------------------------------------ Signing
bold "5/6  Signing (ios/Signing.local.xcconfig)"
LOCAL_XC="$IOS/Signing.local.xcconfig"
PREV_TEAM="$(read_kv DEVELOPMENT_TEAM "$LOCAL_XC")"
PREV_BUNDLE="$(read_kv PRODUCT_BUNDLE_IDENTIFIER "$LOCAL_XC")"
PREV_FREE=0
grep -q 'FreeTeam.entitlements' "$LOCAL_XC" 2>/dev/null && PREV_FREE=1
if [[ -z "$TEAM_ID" ]]; then
  # Suggest the team of the first Apple Development certificate in the keychain (its OU).
  DETECTED_TEAM="$(security find-certificate -a -c "Apple Development" -p 2>/dev/null | awk '/BEGIN CERT/{c=""} {c=c $0 "\n"} /END CERT/{print c; exit}' | openssl x509 -noout -subject 2>/dev/null | sed -n 's/.*OU *= *\([A-Z0-9]\{10\}\).*/\1/p' || true)"
  if [[ -z "$PREV_TEAM" ]]; then
    info "Your Team ID is in Xcode → Settings → Accounts → (your Apple ID) → Team, or at"
    info "https://developer.apple.com/account → Membership details. Leave it empty to pick the team in Xcode."
  fi
  TEAM_ID="$(ask "Apple Development Team ID" "${PREV_TEAM:-$DETECTED_TEAM}")"
fi
[[ -z "$TEAM_ID" || "$TEAM_ID" =~ ^[A-Z0-9]{10}$ ]] || die "A Team ID is 10 letters/digits (e.g. ABCDE12345), got: $TEAM_ID"
if [[ -z "$BUNDLE_ID" ]]; then
  interactive && info "team.broken.app is Broken's own id; if you sign with another Apple team, use your own (e.g. com.yourname.broken)."
  BUNDLE_ID="$(ask "Bundle identifier" "${PREV_BUNDLE:-team.broken.app}")"
fi
[[ "$BUNDLE_ID" =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ ]] || die "Not a valid bundle identifier: $BUNDLE_ID (e.g. com.yourname.broken)"
if [[ -z "$FREE_TEAM" ]]; then
  if interactive; then
    if confirm "Is this team in the paid Apple Developer Program? (No = free Personal Team)"; then FREE_TEAM=0; else FREE_TEAM=1; fi
  else
    FREE_TEAM=$PREV_FREE
  fi
fi
[[ "$FREE_TEAM" == "true" || "$FREE_TEAM" == "yes" ]] && FREE_TEAM=1
{
  echo "// Written by scripts/ios-setup.sh (not committed). Re-run it to change these."
  echo "PRODUCT_BUNDLE_IDENTIFIER = $BUNDLE_ID"
  echo "DEVELOPMENT_TEAM = $TEAM_ID"
  echo "CODE_SIGN_STYLE = Automatic"
  if [[ "$FREE_TEAM" == "1" ]]; then
    echo "// Free (Personal) team: no Sign in with Apple or Push Notifications entitlements."
    echo "CODE_SIGN_ENTITLEMENTS = Huddle/Huddle-FreeTeam.entitlements"
  fi
} >"$LOCAL_XC"
ok "Bundle id $BUNDLE_ID, team ${TEAM_ID:-"(choose in Xcode → Signing & Capabilities)"}, automatic signing"
if [[ "$FREE_TEAM" == "1" ]]; then
  warn "Free team mode: Sign in with Apple and Push Notifications are left out (a Personal Team can't"
  warn "sign them). Everything else works, including huddles and in-app notification banners."
  warn "Apps signed by a free team expire after 7 days on a device; just run the build again."
else
  info "Capabilities: Sign in with Apple, Push Notifications (development), Background Modes (audio, voip)."
  info "Xcode registers the App ID and these capabilities automatically on the first device build."
fi
if [[ "$BUNDLE_ID" != "team.broken.app" ]]; then
  info "Using your own bundle id: add it in Platform admin → Integrations → Sign in with Apple → bundle IDs,"
  info "and as the bundle id under Push notifications (APNs) if you set those up."
fi

# ------------------------------------------------------------------ Pods
bold "6/6  pod install"
if [[ $DO_PODS -eq 1 ]]; then
  cd "$IOS"
  if ! pod install; then
    warn "pod install failed; retrying with an updated spec repo (pod install --repo-update)…"
    pod install --repo-update || die "pod install failed. See apps/mobile/README.md → Troubleshooting (CocoaPods)."
  fi
  ok "Pods installed"
else
  info "Skipped (--no-pods)."
fi

bold "Done."
cat <<EOF

  Open in Xcode:   open apps/mobile/ios/Huddle.xcworkspace   (the .xcworkspace, not the .xcodeproj)
  Simulator:       pnpm ios:build                (Release: JavaScript bundled in, no Metro needed)
  Your iPhone:     pnpm ios:build --device       (connect it by cable; enable Developer Mode)
  Debug + Metro:   pnpm --filter @huddle/mobile start:dev   then build the Debug configuration
  TestFlight:      pnpm ios:build --archive      (then Distribute App in Xcode's Organizer)

EOF
if [[ $DO_OPEN -eq 1 && -d "$IOS/Huddle.xcworkspace" ]]; then
  open "$IOS/Huddle.xcworkspace"
fi
