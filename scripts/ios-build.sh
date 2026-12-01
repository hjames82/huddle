#!/usr/bin/env bash
# Build (and run) the Broken iOS app with xcodebuild. Run scripts/ios-setup.sh once first.
#
#   ./scripts/ios-build.sh                       # Simulator, Release: build, boot, install, launch
#   ./scripts/ios-build.sh --simulator "iPhone 17 Pro"
#   ./scripts/ios-build.sh --device              # the iPhone/iPad connected by cable (or Wi-Fi)
#   ./scripts/ios-build.sh --device --device-id 00008110-001A2B3C4D5E6F70
#   ./scripts/ios-build.sh --archive             # App Store / TestFlight archive → Xcode Organizer
#   ./scripts/ios-build.sh --debug               # Debug build: loads JavaScript from Metro
#                                                #   (run `pnpm --filter @huddle/mobile start:dev`)
#
# Release builds embed the JavaScript bundle (no Metro needed). The server address comes from
# apps/mobile/.env (EXPO_PUBLIC_API_URL) and is baked in at build time; change it and rebuild.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MOBILE="$ROOT/apps/mobile"
IOS="$MOBILE/ios"
WORKSPACE="$IOS/Huddle.xcworkspace"
SCHEME="Huddle"
BUILD_DIR="$IOS/build"

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
info() { printf '  %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*" >&2; }
die() { printf '\n\033[31mError:\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  cat <<'EOF'
Options:
  --simulator [NAME]   Build for the Simulator (default) and run it on NAME or UDID
                       (default: $HUDDLE_IOS_SIMULATOR, a booted iPhone, or the newest iPhone)
  --device             Build for a connected device and install + launch it
  --device-id ID       Which device (UDID or name; default: the only connected one)
  --archive            Make an App Store archive (Release) and open it in Xcode's Organizer
  --upload             With --archive: also upload it to App Store Connect (TestFlight)
  --debug | --release  Build configuration (default: Release; --archive is always Release)
  --no-launch          Build (and install) only
  --clean              Clean before building
  -h, --help           Show this help
Extra arguments after -- go to xcodebuild, e.g.  -- -quiet
EOF
}

MODE=simulator
SIM_NAME="${HUDDLE_IOS_SIMULATOR:-}"
DEVICE_ID="${HUDDLE_IOS_DEVICE:-}"
CONFIGURATION=Release
LAUNCH=1
CLEAN=0
UPLOAD=0
EXTRA=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --simulator)
      MODE=simulator
      if [[ $# -gt 1 && "$2" != -* ]]; then SIM_NAME="$2"; shift; fi
      shift ;;
    --device) MODE=device; shift ;;
    --device-id) MODE=device; DEVICE_ID="${2:?--device-id needs a UDID or name}"; shift 2 ;;
    --archive) MODE=archive; shift ;;
    --upload) UPLOAD=1; shift ;;
    --debug) CONFIGURATION=Debug; shift ;;
    --release) CONFIGURATION=Release; shift ;;
    --no-launch) LAUNCH=0; shift ;;
    --clean) CLEAN=1; shift ;;
    -h | --help) usage; exit 0 ;;
    --) shift; EXTRA=("$@"); break ;;
    *) usage >&2; die "Unknown option: $1" ;;
  esac
done
[[ $UPLOAD -eq 1 && "$MODE" != archive ]] && die "--upload only works with --archive"
[[ "$MODE" == archive ]] && CONFIGURATION=Release

[[ "$(uname -s)" == "Darwin" ]] || die "Building the iOS app needs macOS with Xcode."
command -v xcodebuild >/dev/null || die "xcodebuild not found. Install Xcode and run scripts/ios-setup.sh."
[[ -d "$WORKSPACE" ]] || die "$WORKSPACE is missing. Run ./scripts/ios-setup.sh first (it runs pod install)."
if [[ -f "$IOS/Podfile.lock" && -f "$IOS/Pods/Manifest.lock" ]] && ! diff -q "$IOS/Podfile.lock" "$IOS/Pods/Manifest.lock" >/dev/null; then
  info "Pods are out of date; running pod install…"
  (cd "$IOS" && pod install) || die "pod install failed."
fi

if [[ "$CONFIGURATION" == Release ]]; then
  API_URL="$(sed -n 's/^[[:space:]]*EXPO_PUBLIC_API_URL[[:space:]]*=[[:space:]]*//p' "$MOBILE/.env" 2>/dev/null | tail -n 1)"
  if [[ -z "$API_URL" ]]; then
    warn "apps/mobile/.env has no EXPO_PUBLIC_API_URL; the app will use http://localhost:4000."
    warn "Run ./scripts/ios-setup.sh (or --reset-env) to set your server address."
  else
    info "Server baked into this build: $API_URL"
  fi
  if [[ "$MODE" == archive && "$API_URL" == http://* ]]; then
    warn "Archiving with a plain http:// server address. App Store/TestFlight builds should use https://."
  fi
else
  info "Debug build: start Metro with  pnpm --filter @huddle/mobile start:dev  (the dev client connects to it)."
fi

LOCAL_XC="$IOS/Signing.local.xcconfig"
if [[ "$MODE" != simulator ]]; then
  if ! grep -Eq '^DEVELOPMENT_TEAM *= *[A-Z0-9]{10}' "$LOCAL_XC" 2>/dev/null; then
    warn "No Apple team in ios/Signing.local.xcconfig. Run ./scripts/ios-setup.sh --team-id <TEAMID>,"
    warn "or choose a team in Xcode → Huddle target → Signing & Capabilities."
  fi
  if [[ "$MODE" == archive ]] && grep -q 'FreeTeam.entitlements' "$LOCAL_XC" 2>/dev/null; then
    die "A free (Personal) team can't make App Store / TestFlight builds. Join the Apple Developer Program and re-run ./scripts/ios-setup.sh --paid-team."
  fi
fi

# Plain xcodebuild output unless xcbeautify / xcpretty is installed.
pretty() {
  if command -v xcbeautify >/dev/null; then xcbeautify
  elif command -v xcpretty >/dev/null; then xcpretty
  else cat
  fi
}
xcb() {
  local status
  set +e
  xcodebuild -workspace "$WORKSPACE" -scheme "$SCHEME" -configuration "$CONFIGURATION" "$@" ${EXTRA[@]+"${EXTRA[@]}"} 2>&1 | pretty
  status=${PIPESTATUS[0]}
  set -e
  [[ $status -eq 0 ]] || die "xcodebuild failed (exit $status). See apps/mobile/README.md → Troubleshooting."
}
ACTIONS=(build)
[[ $CLEAN -eq 1 ]] && ACTIONS=(clean build)

app_bundle_id() { /usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$1/Info.plist"; }

# ------------------------------------------------------------------ Simulator
if [[ "$MODE" == simulator ]]; then
  # Pick a simulator: by UDID or name, else a booted iPhone, else the newest available iPhone.
  SIM_JSON="$(xcrun simctl list devices available --json)"
  UDID="$(SIM_NAME="$SIM_NAME" node -e '
    const want = process.env.SIM_NAME || "";
    const { devices } = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const all = Object.entries(devices)
      .filter(([rt]) => /SimRuntime\.iOS-/.test(rt))
      .flatMap(([rt, list]) => list.map((d) => ({ ...d, v: rt.replace(/.*iOS-/, "").split("-").map(Number) })))
      .sort((a, b) => b.v[0] - a.v[0] || (b.v[1] || 0) - (a.v[1] || 0));
    const pick = want
      ? all.find((d) => d.udid === want) || all.find((d) => d.name === want) || all.find((d) => d.name.toLowerCase().includes(want.toLowerCase()))
      : all.find((d) => d.state === "Booted" && /iPhone/.test(d.name)) || all.find((d) => /iPhone/.test(d.name));
    if (pick) console.log(pick.udid);
  ' <<<"$SIM_JSON")"
  [[ -n "$UDID" ]] || die "No matching iOS Simulator${SIM_NAME:+ for \"$SIM_NAME\"}. List them with: xcrun simctl list devices available
  (install a runtime with: xcodebuild -downloadPlatform iOS)"
  SIM_LABEL="$(xcrun simctl list devices | grep "$UDID" | sed 's/^ *//' | head -n 1 || true)"
  SIM_LABEL="${SIM_LABEL:-$UDID}"
  bold "Building $CONFIGURATION for the Simulator: $SIM_LABEL"
  xcb -sdk iphonesimulator -destination "id=$UDID" -derivedDataPath "$BUILD_DIR" "${ACTIONS[@]}"
  APP="$BUILD_DIR/Build/Products/$CONFIGURATION-iphonesimulator/$SCHEME.app"
  [[ -d "$APP" ]] || die "Built app not found at $APP"
  info "Built $APP"
  [[ $LAUNCH -eq 1 ]] || exit 0
  bold "Installing and launching"
  xcrun simctl boot "$UDID" 2>/dev/null || true # already booted is fine
  open -a Simulator --args -CurrentDeviceUDID "$UDID" || true
  xcrun simctl bootstatus "$UDID" -b >/dev/null
  xcrun simctl install "$UDID" "$APP"
  BUNDLE_ID="$(app_bundle_id "$APP")"
  xcrun simctl launch "$UDID" "$BUNDLE_ID"
  info "Running $BUNDLE_ID on the Simulator."
  exit 0
fi

# ------------------------------------------------------------------ Device
if [[ "$MODE" == device ]]; then
  # Find the hardware UDID (xcodebuild's destination id) with devicectl (Xcode 15+).
  DEV_JSON="$(mktemp)"
  trap 'rm -f "$DEV_JSON"' EXIT
  xcrun devicectl list devices --json-output "$DEV_JSON" >/dev/null 2>&1 || true
  # shellcheck disable=SC2016 # JavaScript, not shell
  PICK="$(WANT="$DEVICE_ID" node -e '
    let list = [];
    try { list = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).result.devices || []; } catch {}
    const want = process.env.WANT || "";
    const usable = list
      .map((d) => ({ udid: d.hardwareProperties?.udid, name: d.deviceProperties?.name || "", id: d.identifier, platform: d.hardwareProperties?.platform, paired: d.connectionProperties?.pairingState, tunnel: d.connectionProperties?.tunnelState }))
      .filter((d) => d.udid && d.platform === "iOS");
    const pick = want
      ? usable.find((d) => d.udid === want || d.id === want || d.name === want)
      : usable.find((d) => d.tunnel === "connected") || (usable.length === 1 ? usable[0] : undefined);
    if (pick) console.log(pick.udid, pick.name.replace(/\s+/g, "_"));
    else if (!want && usable.length > 1) { console.error("Several devices: " + usable.map((d) => `${d.name} (${d.udid})`).join(", ") + ". Pick one with --device-id."); }
  ' "$DEV_JSON" || true)"
  UDID="" DEV_NAME=""
  read -r UDID DEV_NAME <<<"$PICK" || true
  if [[ -z "$UDID" ]]; then
    die "No connected iPhone/iPad found${DEVICE_ID:+ matching \"$DEVICE_ID\"}.
  - Connect it by cable, unlock it and tap Trust This Computer.
  - Turn on Developer Mode: Settings → Privacy & Security → Developer Mode (then restart the phone).
  - Check it shows up in Xcode → Window → Devices and Simulators (or: xcrun devicectl list devices)."
  fi
  bold "Building $CONFIGURATION for ${DEV_NAME//_/ } ($UDID)"
  xcb -sdk iphoneos -destination "id=$UDID" -derivedDataPath "$BUILD_DIR" \
    -allowProvisioningUpdates -allowProvisioningDeviceRegistration "${ACTIONS[@]}"
  APP="$BUILD_DIR/Build/Products/$CONFIGURATION-iphoneos/$SCHEME.app"
  [[ -d "$APP" ]] || die "Built app not found at $APP"
  [[ $LAUNCH -eq 1 ]] || { info "Built $APP"; exit 0; }
  bold "Installing and launching"
  xcrun devicectl device install app --device "$UDID" "$APP"
  BUNDLE_ID="$(app_bundle_id "$APP")"
  if ! xcrun devicectl device process launch --device "$UDID" "$BUNDLE_ID"; then
    warn "Installed, but couldn't launch. If iOS says the developer isn't trusted: Settings → General →"
    warn "VPN & Device Management → (your Apple ID) → Trust. Then open Broken on the phone."
  fi
  exit 0
fi

# ------------------------------------------------------------------ Archive
ARCHIVE="$BUILD_DIR/Huddle.xcarchive"
bold "Archiving (Release, generic iOS device)"
xcb -sdk iphoneos -destination "generic/platform=iOS" -archivePath "$ARCHIVE" -allowProvisioningUpdates archive
info "Archive: $ARCHIVE"
if [[ $UPLOAD -eq 1 ]]; then
  bold "Uploading to App Store Connect"
  EXPORT_OPTS="$BUILD_DIR/ExportOptions.plist"
  TEAM="$(sed -n 's/^DEVELOPMENT_TEAM *= *//p' "$LOCAL_XC" 2>/dev/null | tail -n 1)"
  cat >"$EXPORT_OPTS" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>signingStyle</key><string>automatic</string>${TEAM:+
  <key>teamID</key><string>$TEAM</string>}
  <key>manageAppVersionAndBuildNumber</key><true/>
</dict>
</plist>
EOF
  set +e
  xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportOptionsPlist "$EXPORT_OPTS" -exportPath "$BUILD_DIR/export" -allowProvisioningUpdates 2>&1 | pretty
  status=${PIPESTATUS[0]}
  set -e
  [[ $status -eq 0 ]] || die "Upload failed. Create the app in App Store Connect first (same bundle id), and sign in to your Apple ID in Xcode → Settings → Accounts. Or use Distribute App in the Organizer."
  info "Uploaded. It appears in App Store Connect → TestFlight after processing (a few minutes)."
else
  info "Opening it in Xcode's Organizer: choose Distribute App → App Store Connect → Upload (TestFlight)."
  open "$ARCHIVE"
fi
