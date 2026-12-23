#!/bin/zsh
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
LABEL="com.${USER}.public-wifi-handler"
PLIST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
MENU_LABEL="${LABEL}.menu"
MENU_PLIST="${HOME}/Library/LaunchAgents/${MENU_LABEL}.plist"
APP_DIR="${HOME}/.local/share/public-wifi-handler"
DATA_DIR="${HOME}/Library/Application Support/public-wifi-handler"
CONFIG_FILE="${HOME}/.config/public-wifi-handler/config"
LEGACY_LABEL="com.${USER}.annoying-wifi"
LEGACY_SENDER_ID="com.${USER}.annoyingwifi"

move_if_new_missing() {
  local from="$1"
  local to="$2"
  [[ -e "${from}" && ! -e "${to}" ]] || return 0
  mkdir -p "${to:h}"
  mv "${from}" "${to}"
  echo "Moved ${from} to ${to}."
}

migrate_legacy_config() {
  local legacy_dir="${HOME}/.config/annoying-wifi"
  [[ -d "${legacy_dir}" && ! -e "${CONFIG_FILE:h}" ]] || return 0
  move_if_new_missing "${legacy_dir}" "${CONFIG_FILE:h}"
  [[ -f "${CONFIG_FILE}" ]] || return 0
  sed -i '' -e 's/ANNOYING_WIFI_/PUBLIC_WIFI_/g' -e 's#/annoying-wifi/#/public-wifi-handler/#g' "${CONFIG_FILE}"
  echo "Renamed the settings in ${CONFIG_FILE} to PUBLIC_WIFI_*."
}

migrate_from_annoying_wifi() {
  local legacy_plist="${HOME}/Library/LaunchAgents/${LEGACY_LABEL}.plist"
  local log
  if [[ -f "${legacy_plist}" ]]; then
    launchctl bootout "gui/$(id -u)" "${legacy_plist}" >/dev/null 2>&1 || true
    rm -f "${legacy_plist}"
    echo "Stopped the old annoying-wifi LaunchAgent."
  fi
  move_if_new_missing "${HOME}/Library/Application Support/annoying-wifi" "${DATA_DIR}"
  migrate_legacy_config
  for log in "${HOME}"/Library/Logs/annoying-wifi[.-]*(N); do
    move_if_new_missing "${log}" "${log:h}/public-wifi-handler${${log:t}#annoying-wifi}"
  done
  rm -f "${HOME}/.local/bin/annoying-wifi" "${ROOT_DIR}"/logs/annoying-wifi[.-]*(N)
  if [[ -d "${HOME}/.local/share/annoying-wifi" ]]; then
    rm -rf "${HOME}/.local/share/annoying-wifi"
    tccutil reset Accessibility "${LEGACY_SENDER_ID}" >/dev/null 2>&1 || true
    echo "Removed the old Annoying WiFi.app and its Accessibility entry."
  fi
}

migrate_from_annoying_wifi

mkdir -p "${HOME}/.local/bin"
mkdir -p "${APP_DIR}"
mkdir -p "${HOME}/Library/LaunchAgents"
mkdir -p "${HOME}/Library/Logs"

cp "${ROOT_DIR}/public-wifi-handler" "${HOME}/.local/bin/public-wifi-handler"
cp "${ROOT_DIR}/public-wifi-handler-browser-accept.js" "${APP_DIR}/public-wifi-handler-browser-accept.js"
rm -rf "${APP_DIR}/lib"
cp -R "${ROOT_DIR}/lib" "${APP_DIR}/lib"
cp "${ROOT_DIR}/package.json" "${APP_DIR}/package.json"
chmod +x "${HOME}/.local/bin/public-wifi-handler"
chmod +x "${APP_DIR}/public-wifi-handler-browser-accept.js"

SENDER_ID="com.${USER}.publicwifihandler"
APP_BUNDLE="${APP_DIR}/Public WiFi Handler.app"
CONTENTS="${APP_BUNDLE}/Contents"
APP_EXECUTABLE="${CONTENTS}/MacOS/PublicWiFiHandler"
APP_STAMP_FILE="${APP_DIR}/app-bundle.stamp"
HELPER_SOURCE="${ROOT_DIR}/helper/PublicWiFiHandler.swift"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/LaunchServices.framework/Support/lsregister"

app_info_plist() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Public WiFi Handler</string>
  <key>CFBundleDisplayName</key><string>Public WiFi Handler</string>
  <key>CFBundleIdentifier</key><string>${SENDER_ID}</string>
  <key>CFBundleVersion</key><string>1.0</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>PublicWiFiHandler</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSUIElement</key><true/>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>NSLocationUsageDescription</key><string>Public WiFi Handler reads the Wi-Fi network's name to recognise cafe and public Wi-Fi portals it has cleared before.</string>
  <key>NSLocationAlwaysAndWhenInUseUsageDescription</key><string>Public WiFi Handler reads the Wi-Fi network's name to recognise cafe and public Wi-Fi portals it has cleared before.</string>
</dict>
</plist>
EOF
}

configured_signing_team() {
  (
    set +eu
    [[ -f "${CONFIG_FILE}" ]] && source "${CONFIG_FILE}" >/dev/null 2>&1
    print -r -- "${PUBLIC_WIFI_SIGNING_TEAM:-}"
  )
}

certificate_team() {
  security find-certificate -a -Z -p \
    | awk -v hash="$1" '/^SHA-1 hash:/ { wanted = ($3 == hash) } wanted && /BEGIN CERT/, /END CERT/' \
    | openssl x509 -noout -subject -nameopt multiline 2>/dev/null \
    | awk '/organizationalUnitName/ { print $3; exit }'
}

signing_identity_for_team() {
  local hash
  for hash in $(security find-identity -v -p codesigning | awk '$2 ~ /^[0-9A-F]+$/ && length($2) == 40 { print $2 }'); do
    [[ "$(certificate_team "${hash}")" == "$1" ]] || continue
    print -r -- "${hash}"
    return 0
  done
  return 1
}

can_sign_with() {
  local sample result=0
  sample="$(mktemp -t public-wifi-handler-signing.XXXXXX)"
  cp /usr/bin/true "${sample}"
  codesign --force --timestamp=none --sign "$1" "${sample}" || result=1
  rm -f "${sample}"
  return "${result}"
}

sign_app_bundle() {
  if [[ "${SIGNING_IDENTITY}" == "-" ]]; then
    codesign --force --sign - --identifier "${SENDER_ID}" "${APP_BUNDLE}"
    return
  fi
  codesign --force --timestamp=none --sign "${SIGNING_IDENTITY}" --identifier "${SENDER_ID}" \
    --requirements "=designated => identifier \"${SENDER_ID}\" and anchor apple generic and certificate leaf[subject.OU] = \"${SIGNING_TEAM}\"" \
    "${APP_BUNDLE}"
}

app_requirement() {
  codesign -d -r- "${APP_BUNDLE}" 2>/dev/null | sed -n 's/^#* *designated => //p'
}

app_bundle_stamp() {
  {
    app_info_plist
    if [[ -n "${SIGNING_TEAM}" ]]; then print -r -- "signing team ${SIGNING_TEAM}"; fi
    if command -v swiftc >/dev/null 2>&1; then swiftc --version 2>&1; cat "${HELPER_SOURCE}"; fi
    if [[ -f "${ROOT_DIR}/assets/icon.png" ]]; then shasum -a 256 < "${ROOT_DIR}/assets/icon.png"; fi
  } | shasum -a 256 | awk '{ print $1 }'
}

write_click_handler_script() {
  cat > "${APP_EXECUTABLE}" <<'EOF'
#!/bin/sh
url=$(cat "${HOME}/Library/Logs/public-wifi-handler.click-url" 2>/dev/null)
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

restore_previous_app() {
  local previous_bundle="$1"
  rm -rf "${APP_BUNDLE}"
  if [[ -e "${previous_bundle}" ]] && ! mv "${previous_bundle}" "${APP_BUNDLE}"; then
    echo "Could not put the previous Public WiFi Handler.app back. It is saved at ${previous_bundle}." >&2
    return 1
  fi
  rm -rf "${previous_bundle:h}"
}

keep_previous_app_or_click_handler() {
  local previous_bundle="$1" reason="$2" next_step="$3"
  if [[ -x "${previous_bundle}/Contents/MacOS/${APP_EXECUTABLE:t}" ]]; then
    restore_previous_app "${previous_bundle}" || return 1
    echo "${reason}, so the installed Public WiFi Handler.app was left as it was. ${next_step}" >&2
    return
  fi
  write_click_handler_script
  rm -rf "${previous_bundle:h}"
  echo "${reason}, so Public WiFi Handler.app has no Accessibility helper. ${next_step}" >&2
}

build_app_bundle() {
  local previous_requirement previous_bundle
  SIGNING_IDENTITY="-"
  if [[ -n "${SIGNING_TEAM}" ]]; then
    if ! SIGNING_IDENTITY="$(signing_identity_for_team "${SIGNING_TEAM}")"; then
      echo "No valid code signing certificate for team ${SIGNING_TEAM} (PUBLIC_WIFI_SIGNING_TEAM), so Public WiFi Handler.app was not rebuilt." >&2
      return 1
    fi
    if ! can_sign_with "${SIGNING_IDENTITY}"; then
      echo "macOS refused to sign with the certificate for team ${SIGNING_TEAM}, so Public WiFi Handler.app was not rebuilt. Rerun and allow codesign to use the key." >&2
      return 1
    fi
  fi
  previous_requirement="$(app_requirement || true)"
  previous_bundle="$(mktemp -d)/previous.app"
  if [[ -e "${APP_BUNDLE}" ]]; then mv "${APP_BUNDLE}" "${previous_bundle}"; fi
  mkdir -p "${CONTENTS}/MacOS" "${CONTENTS}/Resources"
  app_info_plist > "${CONTENTS}/Info.plist"
  plutil -lint "${CONTENTS}/Info.plist" >/dev/null
  write_app_icon
  if ! command -v swiftc >/dev/null 2>&1; then
    keep_previous_app_or_click_handler "${previous_bundle}" "swiftc is missing" "Install the Xcode Command Line Tools and rerun."
    return 1
  fi
  if ! swiftc -O -o "${APP_EXECUTABLE}" "${HELPER_SOURCE}"; then
    keep_previous_app_or_click_handler "${previous_bundle}" "Compiling the Accessibility helper failed" "Fix the error above and rerun."
    return 1
  fi
  if ! sign_app_bundle; then
    restore_previous_app "${previous_bundle}" || return 1
    echo "Signing Public WiFi Handler.app failed, so the installed app was left as it was. Fix the error above and rerun." >&2
    return 1
  fi
  rm -rf "${previous_bundle:h}"
  if [[ "$(app_requirement)" != "${previous_requirement}" ]]; then
    tccutil reset Accessibility "${SENDER_ID}" >/dev/null 2>&1 || true
  fi
  echo "Built Public WiFi Handler.app with its Accessibility helper."
}

quit_menu_bar() {
  pkill -f "${APP_EXECUTABLE} --menu-bar" >/dev/null 2>&1 || true
}

SIGNING_TEAM="$(configured_signing_team)"
APP_STAMP="$(app_bundle_stamp)"
quit_menu_bar
if [[ ! -x "${APP_EXECUTABLE}" || "$(cat "${APP_STAMP_FILE}" 2>/dev/null)" != "${APP_STAMP}" ]]; then
  if build_app_bundle; then
    print -r -- "${APP_STAMP}" > "${APP_STAMP_FILE}"
  else
    rm -f "${APP_STAMP_FILE}"
  fi
fi
[[ -x "${LSREGISTER}" ]] && "${LSREGISTER}" -f "${APP_BUNDLE}" >/dev/null 2>&1 || true

macos_limits_control_to_chosen_apps() {
  autoload -Uz is-at-least
  is-at-least 27.3 "$(sw_vers -productVersion)"
}

guide_window_access() {
  echo "Sign-in window access: not allowed yet. Everything else works without it."
  open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility" || true
  if ! macos_limits_control_to_chosen_apps; then
    echo "  In the System Settings window that just opened, turn on Public WiFi Handler."
    return 0
  fi
  open -R "/System/Library/CoreServices/Captive Network Assistant.app" || true
  echo "  System Settings and a Finder window just opened. To allow only Apple's sign-in window:"
  echo "    1. In System Settings, click the details button next to Public WiFi Handler."
  echo "    2. Click + in the sheet, then drag Captive Network Assistant from Finder into the Open window and click Open."
  echo "    3. Choose Always if asked, then click Done."
  echo "  Don't turn on control of your entire Mac; the app doesn't need it."
}

request_permissions() {
  file "${APP_EXECUTABLE}" | grep -q "Mach-O" || return 0
  local answer_file answer
  answer_file="$(mktemp -t public-wifi-handler-access.XXXXXX)"
  echo "Public WiFi Handler needs two permissions:"
  echo "  1. Location: click Allow if macOS asks. It is used only to read the Wi-Fi network's name."
  echo "  2. Control of Captive Network Assistant, to read and press Apple's sign-in window."
  open -n -W -g --stdout "${answer_file}" "${APP_BUNDLE}" --args --request-access >/dev/null 2>&1 || true
  repeat 1600; do
    [[ -s "${answer_file}" ]] && break
    sleep 0.1
  done
  answer="$(head -n 1 "${answer_file}")"
  rm -f "${answer_file}"
  case "${answer}" in
    *location=authorized*) echo "Location: allowed." ;;
    *location=denied*) echo "Location: denied. Network names stay hidden; turn on Public WiFi Handler under Privacy & Security > Location Services to change that." ;;
    *) echo "Location: no answer yet (${answer:-none}). Rerun ./install.sh to ask again." ;;
  esac
  case "${answer}" in
    *accessibility=trusted*) echo "Sign-in window access: allowed." ;;
    *) guide_window_access ;;
  esac
}

if command -v npm >/dev/null 2>&1; then
  npm install --prefix "${APP_DIR}"
  npx --prefix "${APP_DIR}" playwright install chromium
else
  echo "npm is required for the Playwright helper" >&2
  exit 1
fi

LOG_LINKS_DIR="${ROOT_DIR}/logs"
mkdir -p "${LOG_LINKS_DIR}"
for target in \
  "${HOME}/Library/Logs/public-wifi-handler.log" \
  "${HOME}/Library/Logs/public-wifi-handler.status" \
  "${HOME}/Library/Logs/public-wifi-handler.last-browser-result.json" \
  "${HOME}/Library/Logs/public-wifi-handler-captures" \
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
    <string>${HOME}/.local/bin/public-wifi-handler</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>StartInterval</key>
  <integer>30</integer>
  <key>StandardOutPath</key>
  <string>${HOME}/Library/Logs/public-wifi-handler.out.log</string>
  <key>StandardErrorPath</key>
  <string>${HOME}/Library/Logs/public-wifi-handler.err.log</string>
</dict>
</plist>
EOF

plutil -lint "${PLIST}"
launchctl bootout "gui/$(id -u)" "${PLIST}" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$(id -u)" "${PLIST}"
launchctl kickstart -k "gui/$(id -u)/${LABEL}"

cat > "${MENU_PLIST}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${MENU_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/open</string>
    <string>-n</string>
    <string>-g</string>
    <string>${APP_BUNDLE}</string>
    <string>--args</string>
    <string>--menu-bar</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
</dict>
</plist>
EOF

plutil -lint "${MENU_PLIST}"
launchctl bootout "gui/$(id -u)" "${MENU_PLIST}" >/dev/null 2>&1 || true
if file "${APP_EXECUTABLE}" | grep -q "Mach-O"; then
  launchctl bootstrap "gui/$(id -u)" "${MENU_PLIST}"
fi

request_permissions
cat "${HOME}/Library/Logs/public-wifi-handler.status" 2>/dev/null || true
