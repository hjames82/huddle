#!/usr/bin/env bash
# Build everything on your Mac in one go: update the code, rebuild and restart the web app in
# Docker, build the Android app (and install it on a phone plugged in by USB), and build the iOS
# app (Simulator, or an iPhone plugged in by cable).
#
#   ./scripts/mac-build-all.sh                 # web + Android + iOS Simulator
#   ./scripts/mac-build-all.sh --ios-device    # iOS on the connected iPhone instead of the Simulator
#   ./scripts/mac-build-all.sh --skip-ios      # (also --skip-web, --skip-android)
#   ./scripts/mac-build-all.sh --server http://192.168.1.59:8080
#
# The phone apps talk to this Mac's Broken (http://<this Mac's Wi-Fi IP>:<web port>) unless you
# pass --server. Phones must be on the same Wi-Fi. First run installs what's missing (Java 17 and
# the Android SDK via Homebrew; Xcode must already be installed for iOS) and takes a while.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MOBILE="$ROOT/apps/mobile"
DIST="$ROOT/dist"

bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
info() { printf '  %s\n' "$*"; }
ok() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*" >&2; }
die() { printf '\n\033[31mError:\033[0m %s\n' "$*" >&2; exit 1; }

DO_WEB=1 DO_ANDROID=1 DO_IOS=1 IOS_DEVICE=0 INSTALL_APK=1 ALL_ABIS=0 PULL=1 SERVER=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-web) DO_WEB=0 ;;
    --skip-android) DO_ANDROID=0 ;;
    --skip-ios) DO_IOS=0 ;;
    --ios-device) IOS_DEVICE=1 ;;
    --no-install-apk) INSTALL_APK=0 ;;
    --all-abis) ALL_ABIS=1 ;;
    --no-pull) PULL=0 ;;
    --server) SERVER="${2:?--server needs a URL}"; shift ;;
    -h|--help) sed -n '2,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; echo "  Also: --no-install-apk, --all-abis (APK for every CPU type), --no-pull"; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
  shift
done

[[ "$(uname -s)" == "Darwin" ]] || die "This script is for macOS."
cd "$ROOT"
command -v brew >/dev/null || die "Homebrew is needed: https://brew.sh"

# ---------------------------------------------------------------- code
if [[ $PULL == 1 ]]; then
  bold "Updating the code"
  if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
    warn "You have local changes; skipping git pull (commit or stash them to update)."
  else
    git pull --ff-only && ok "Up to date: $(git log --oneline -1)"
  fi
fi

# ---------------------------------------------------------------- server address
PORT="$(grep -E '^HTTP_PORT=' .env 2>/dev/null | cut -d= -f2 || true)"
PORT="${PORT:-8080}"
if [[ -z "$SERVER" ]]; then
  IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)"
  [[ -n "$IP" ]] || die "Couldn't find this Mac's network address. Pass --server http://<address>:$PORT"
  SERVER="http://$IP:$PORT"
fi
SERVER="${SERVER%/}"
info "Phone apps will use the Broken server at $SERVER"

# ---------------------------------------------------------------- web (Docker)
if [[ $DO_WEB == 1 ]]; then
  bold "Web app: rebuilding and restarting Broken in Docker"
  docker info >/dev/null 2>&1 || die "Docker isn't running. Open Docker Desktop, wait until it says it's running, then run this again."
  ./scripts/setup.sh
  ok "Web app: http://localhost:$PORT (on your phone: $SERVER)"
fi

# ---------------------------------------------------------------- JavaScript dependencies
if [[ $DO_ANDROID == 1 || $DO_IOS == 1 ]]; then
  bold "Installing JavaScript dependencies"
  command -v node >/dev/null || brew install node@22
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
  (( NODE_MAJOR >= 20 )) || die "Node $NODE_MAJOR is too old; install Node 22 (brew install node@22) and put it first on your PATH."
  if ! command -v pnpm >/dev/null; then
    USER_BIN="$HOME/.local/bin"; mkdir -p "$USER_BIN"
    corepack enable pnpm --install-directory "$USER_BIN"
    export PATH="$USER_BIN:$PATH"
  fi
  pnpm install --frozen-lockfile
  ok "Dependencies installed"
fi

# ---------------------------------------------------------------- Android
if [[ $DO_ANDROID == 1 ]]; then
  bold "Android app"
  # Java 17 (what React Native's Gradle build expects)
  if ! JAVA_HOME="$(/usr/libexec/java_home -v 17 2>/dev/null)"; then
    if [[ ! -d "$(brew --prefix)/opt/openjdk@17" ]]; then info "Installing Java 17…"; brew install openjdk@17; fi
    JAVA_HOME="$(brew --prefix)/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home"
  fi
  export JAVA_HOME PATH="$JAVA_HOME/bin:$PATH"
  ok "Java: $("$JAVA_HOME/bin/java" -version 2>&1 | head -1)"

  # Android SDK: command-line tools + licences; Gradle downloads the platform, build tools and NDK it needs.
  export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
  SDKMANAGER="$(ls "$ANDROID_HOME"/cmdline-tools/*/bin/sdkmanager 2>/dev/null | head -1 || true)"
  if [[ -z "$SDKMANAGER" ]]; then
    if [[ ! -d "$(brew --prefix)/share/android-commandlinetools" ]]; then info "Installing the Android command-line tools…"; brew install --cask android-commandlinetools; fi
    SDKMANAGER="$(brew --prefix)/share/android-commandlinetools/cmdline-tools/latest/bin/sdkmanager"
  fi
  mkdir -p "$ANDROID_HOME"
  yes | "$SDKMANAGER" --sdk_root="$ANDROID_HOME" --licenses >/dev/null 2>&1 || true
  [[ -x "$ANDROID_HOME/platform-tools/adb" ]] || "$SDKMANAGER" --sdk_root="$ANDROID_HOME" "platform-tools" >/dev/null
  export PATH="$ANDROID_HOME/platform-tools:$PATH"
  printf 'sdk.dir=%s\n' "$ANDROID_HOME" > "$MOBILE/android/local.properties"
  ok "Android SDK: $ANDROID_HOME"

  ABIS="arm64-v8a"; [[ $ALL_ABIS == 1 ]] && ABIS="armeabi-v7a,arm64-v8a,x86_64"
  export EXPO_PUBLIC_API_URL="$SERVER" NODE_ENV=production
  if [[ "$SERVER" == http://* ]]; then export HUDDLE_ANDROID_ALLOW_CLEARTEXT=true; else unset HUDDLE_ANDROID_ALLOW_CLEARTEXT || true; fi
  info "Building the release APK for $ABIS (first build: 15–30 minutes)…"
  (cd "$MOBILE/android" && ./gradlew assembleRelease -PreactNativeArchitectures="$ABIS")
  APK_SRC="$MOBILE/android/app/build/outputs/apk/release/app-release.apk"
  [[ -f "$APK_SRC" ]] || die "The build finished but $APK_SRC is missing."
  mkdir -p "$DIST"
  APK="$DIST/broken-android.apk"
  cp "$APK_SRC" "$APK"
  ok "APK: $APK"

  if [[ $INSTALL_APK == 1 ]]; then
    DEVICES="$(adb devices | awk 'NR>1 && $2=="device" {print $1}')"
    UNAUTH="$(adb devices | awk 'NR>1 && $2=="unauthorized" {print $1}')"
    if [[ -n "$DEVICES" ]]; then
      for d in $DEVICES; do info "Installing on $d…"; adb -s "$d" install -r "$APK" && ok "Installed on $d"; done
    elif [[ -n "$UNAUTH" ]]; then
      warn "The phone is connected but hasn't allowed this Mac. Unlock it, tap Allow on \"Allow USB debugging?\", then run: adb install -r \"$APK\""
    else
      warn "No Android phone found (plug it in with USB debugging on). Install later with: adb install -r \"$APK\""
    fi
  fi
fi

# ---------------------------------------------------------------- iOS
if [[ $DO_IOS == 1 ]]; then
  bold "iOS app"
  if ! xcodebuild -version >/dev/null 2>&1; then
    warn "Xcode isn't installed (or not selected), so the iOS app was skipped. Install Xcode from the App Store, open it once, then run this again."
  else
    # Points apps/mobile/.env at this server, installs pods and Signing settings (asks once for your team).
    ./scripts/ios-setup.sh --server "$SERVER" --reset-env --no-install --no-open
    if [[ $IOS_DEVICE == 1 ]]; then ./scripts/ios-build.sh --device; else ./scripts/ios-build.sh; fi
    ok "iOS app built and launched"
  fi
fi

bold "Done"
[[ $DO_WEB == 1 ]] && info "Web:     http://localhost:$PORT  (from your phone: $SERVER)"
[[ $DO_ANDROID == 1 ]] && info "Android: $DIST/broken-android.apk"
[[ $DO_IOS == 1 ]] && info "iOS:     $([[ $IOS_DEVICE == 1 ]] && echo 'installed on your iPhone' || echo 'running in the Simulator')"
exit 0
