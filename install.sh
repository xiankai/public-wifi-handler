#!/bin/zsh
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
LABEL="com.${USER}.annoying-wifi"
PLIST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
APP_DIR="${HOME}/.local/share/annoying-wifi"

mkdir -p "${HOME}/.local/bin"
mkdir -p "${APP_DIR}"
mkdir -p "${HOME}/Library/LaunchAgents"
mkdir -p "${HOME}/Library/Logs"

cp "${ROOT_DIR}/annoying-wifi" "${HOME}/.local/bin/annoying-wifi"
cp "${ROOT_DIR}/annoying-wifi-browser-accept.js" "${APP_DIR}/annoying-wifi-browser-accept.js"
rm -rf "${APP_DIR}/lib"
cp -R "${ROOT_DIR}/lib" "${APP_DIR}/lib"
cp "${ROOT_DIR}/package.json" "${APP_DIR}/package.json"
chmod +x "${HOME}/.local/bin/annoying-wifi"
chmod +x "${APP_DIR}/annoying-wifi-browser-accept.js"

SENDER_ID="com.${USER}.annoyingwifi"
APP_BUNDLE="${APP_DIR}/Annoying WiFi.app"
CONTENTS="${APP_BUNDLE}/Contents"
APP_EXECUTABLE="${CONTENTS}/MacOS/annoying-wifi-notifier"
APP_STAMP_FILE="${APP_DIR}/app-bundle.stamp"
HELPER_SOURCE="${ROOT_DIR}/helper/AnnoyingWiFi.swift"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/LaunchServices.framework/Support/lsregister"

app_info_plist() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Annoying WiFi</string>
  <key>CFBundleDisplayName</key><string>Annoying WiFi</string>
  <key>CFBundleIdentifier</key><string>${SENDER_ID}</string>
  <key>CFBundleVersion</key><string>1.0</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>annoying-wifi-notifier</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSUIElement</key><true/>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
</dict>
</plist>
EOF
}

app_bundle_stamp() {
  {
    app_info_plist
    if command -v swiftc >/dev/null 2>&1; then swiftc --version 2>&1; cat "${HELPER_SOURCE}"; fi
    if [[ -f "${ROOT_DIR}/assets/icon.png" ]]; then shasum -a 256 "${ROOT_DIR}/assets/icon.png"; fi
  } | shasum -a 256 | awk '{ print $1 }'
}

write_click_handler_script() {
  cat > "${APP_EXECUTABLE}" <<'EOF'
#!/bin/sh
url=$(cat "${HOME}/Library/Logs/annoying-wifi.click-url" 2>/dev/null)
[ -n "${url}" ] && open "${url}"
exit 0
EOF
  chmod +x "${APP_EXECUTABLE}"
}

write_app_icon() {
  [[ -f "${ROOT_DIR}/assets/icon.png" ]] && command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1 || return 0
  local iconset
  iconset="$(mktemp -d)/AppIcon.iconset"
  mkdir -p "${iconset}"
  for s in 16 32 128 256 512; do
    sips -z "${s}" "${s}" "${ROOT_DIR}/assets/icon.png" --out "${iconset}/icon_${s}x${s}.png" >/dev/null 2>&1 || true
    sips -z "$((s * 2))" "$((s * 2))" "${ROOT_DIR}/assets/icon.png" --out "${iconset}/icon_${s}x${s}@2x.png" >/dev/null 2>&1 || true
  done
  iconutil -c icns "${iconset}" -o "${CONTENTS}/Resources/AppIcon.icns" >/dev/null 2>&1 || true
  rm -rf "$(dirname "${iconset}")"
}

build_app_bundle() {
  rm -rf "${APP_BUNDLE}"
  mkdir -p "${CONTENTS}/MacOS" "${CONTENTS}/Resources"
  app_info_plist > "${CONTENTS}/Info.plist"
  plutil -lint "${CONTENTS}/Info.plist" >/dev/null
  write_app_icon
  if ! command -v swiftc >/dev/null 2>&1; then
    write_click_handler_script
    echo "swiftc is missing, so Annoying WiFi.app has no Accessibility helper. Install the Xcode Command Line Tools and rerun." >&2
    return 1
  fi
  if ! swiftc -O -o "${APP_EXECUTABLE}" "${HELPER_SOURCE}"; then
    write_click_handler_script
    echo "Compiling the Accessibility helper failed, so Annoying WiFi.app has none. Fix the error above and rerun." >&2
    return 1
  fi
  codesign --force --sign - --identifier "${SENDER_ID}" "${APP_BUNDLE}" >/dev/null 2>&1
  echo "Built Annoying WiFi.app with its Accessibility helper."
}

APP_STAMP="$(app_bundle_stamp)"
if [[ ! -x "${APP_EXECUTABLE}" || "$(cat "${APP_STAMP_FILE}" 2>/dev/null)" != "${APP_STAMP}" ]]; then
  if build_app_bundle; then
    print -r -- "${APP_STAMP}" > "${APP_STAMP_FILE}"
  else
    rm -f "${APP_STAMP_FILE}"
  fi
fi
[[ -x "${LSREGISTER}" ]] && "${LSREGISTER}" -f "${APP_BUNDLE}" >/dev/null 2>&1 || true

request_accessibility() {
  file "${APP_EXECUTABLE}" | grep -q "Mach-O" || return 0
  local answer_file answer
  answer_file="$(mktemp -t annoying-wifi-access.XXXXXX)"
  open -n -W -g --stdout "${answer_file}" "${APP_BUNDLE}" --args --request-access >/dev/null 2>&1 || true
  repeat 30; do
    [[ -s "${answer_file}" ]] && break
    sleep 0.1
  done
  answer="$(head -n 1 "${answer_file}")"
  rm -f "${answer_file}"
  if [[ "${answer}" == "trusted" ]]; then
    echo "Annoying WiFi already has Accessibility permission."
  else
    echo "macOS is asking to let Annoying WiFi use accessibility features, so it can read the portal address from Apple's Wi-Fi sign-in window."
    echo "Click Open System Settings and turn on Annoying WiFi. Nothing else is needed."
  fi
}

if command -v npm >/dev/null 2>&1; then
  npm install --prefix "${APP_DIR}"
  npx --prefix "${APP_DIR}" playwright install chromium
else
  echo "npm is required for the Playwright helper" >&2
  exit 1
fi

LOG_LINKS_DIR="${ROOT_DIR}/logs"
DATA_DIR="${HOME}/Library/Application Support/annoying-wifi"
mkdir -p "${LOG_LINKS_DIR}"
for target in \
  "${HOME}/Library/Logs/annoying-wifi.log" \
  "${HOME}/Library/Logs/annoying-wifi.status" \
  "${HOME}/Library/Logs/annoying-wifi.last-browser-result.json" \
  "${HOME}/Library/Logs/annoying-wifi-captures" \
  "${DATA_DIR}/recipes" \
  "${DATA_DIR}/aliases.json"; do
  ln -sfn "${target}" "${LOG_LINKS_DIR}/${target:t}"
done

cat > "${PLIST}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${HOME}/.local/bin/annoying-wifi</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>StartInterval</key>
  <integer>30</integer>
  <key>StandardOutPath</key>
  <string>${HOME}/Library/Logs/annoying-wifi.out.log</string>
  <key>StandardErrorPath</key>
  <string>${HOME}/Library/Logs/annoying-wifi.err.log</string>
</dict>
</plist>
EOF

plutil -lint "${PLIST}"
launchctl bootout "gui/$(id -u)" "${PLIST}" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$(id -u)" "${PLIST}"
launchctl kickstart -k "gui/$(id -u)/${LABEL}"

request_accessibility
cat "${HOME}/Library/Logs/annoying-wifi.status" 2>/dev/null || true
