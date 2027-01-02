#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p ../../_scratch
out="$(mktemp -d ../../_scratch/mac-approval.XXXXXXXX)"
swift=(xcrun swiftc -swift-version 6 -warnings-as-errors -target "$(uname -m)-apple-macos14")
"${swift[@]}" Sources/Review.swift Sources/Connection.swift Tests/ProtocolTests.swift -o "$out/protocol-tests"
"$out/protocol-tests"

app="$out/Harness Windows approvals.app"
mkdir -p "$app/Contents/MacOS"
plutil -lint Info.plist
cp Info.plist "$app/Contents/"
"${swift[@]}" -O Sources/*.swift -o "$app/Contents/MacOS/HarnessWindowsApprovals"

entitlements="$out/entitlements.plist"
plutil -create xml1 "$entitlements"
plutil -insert 'com\.apple\.security\.app-sandbox' -bool YES "$entitlements"
plutil -insert 'com\.apple\.security\.network\.client' -bool YES "$entitlements"
case "${1:-check}" in
    check)
        echo "Compile check only. This ad hoc build has no signed Keychain identity. Do not install."
        identity=-
        stamp=--timestamp=none
        ;;
    package)
        identity="${APPROVAL_IDENTITY:?Supply the Developer ID Application signing identity}"
        profile="${APPROVAL_PROFILE:?Supply the absolute path to the matching Developer ID profile}"
        [[ "$identity" == "Developer ID Application: "* ]]
        team="${APPROVAL_TEAM:?Supply the Apple developer team identifier}"
        [[ "$team" =~ ^[A-Z0-9]{10}$ ]]
        bundle="$(plutil -extract CFBundleIdentifier raw Info.plist)"
        cp "$profile" "$app/Contents/embedded.provisionprofile"
        plutil -insert 'com\.apple\.application-identifier' -string "$team.$bundle" "$entitlements"
        plutil -insert 'com\.apple\.developer\.team-identifier' -string "$team" "$entitlements"
        stamp=--timestamp
        ;;
    *) echo "Usage: build.sh [check|package]" >&2; exit 2 ;;
esac
codesign --force --options runtime "$stamp" --entitlements "$entitlements" --sign "$identity" "$app"
codesign --verify --strict --verbose=2 "$app"
codesign --display --entitlements - "$app"
if [[ "${1:-check}" == package ]]; then
    codesign --display --verbose=4 "$app" 2>&1 | grep -Fx "TeamIdentifier=$team"
    ditto -c -k --keepParent "$app" "$out/Harness Windows approvals.zip"
    shasum -a 256 "$out/Harness Windows approvals.zip"
fi
echo "Build directory: $out"
