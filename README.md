# annoying-wifi

macOS LaunchAgent scripts for automatically accepting captive portals. DOUTOR, Starbucks, and Tully's/USEN have tuned flows; any other portal gets a generic clicker.

SSIDs with tuned flows:

- `DOUTOR_FREE_Wi-Fi`
- `at_STARBUCKS_Wi2`
- `Wi2_Free`
- `Wi2free`
- `Wi2`
- `tullys_Wi-Fi`

The launcher runs every 30 seconds, checks `http://captive.apple.com/hotspot-detect.html`, and tries to clear supported captive portals with a headless Playwright helper. It identifies supported portals from the captive response first, using Wi2/USEN/DOUTOR/Starbucks/Tully's markers such as `service.wi2.ne.jp`, `10.1.1.100`, `USEN Free Wi-Fi`, and `tullys_Wi-Fi`; SSID and known client IP ranges are only fallback hints. On target-like networks it also requires a general internet probe to pass, because Tully's/USEN can allow Apple's success page before the wider internet works. If browser automation fails, it opens Captive Network Assistant and uses AppleScript to click portal buttons. Starbucks is handled as a two-step flow: `Connect`, then `Accept`. Tully's/USEN local portals are submitted directly to the `USPOT-02` local API first because the JavaScript app can render blank in headless Chromium; if that API path fails, the launcher falls back to the native popup flow.

## Other portals

A captive portal without Wi2/USEN markers goes to the same headless helper as a generic clicker. It ticks terms-of-use checkboxes (never newsletter or marketing opt-ins), fills birth year and gender selects from your config, and presses accept/connect/agree buttons in English or Japanese, skipping cancel, paid-plan and social-login buttons. It then waits for `captive.apple.com` to report success.

It stops without submitting anything when the page asks for card details, a password, a phone number or SMS code, or an email address, and tells you why in the "Wi-Fi needs a hand" notification. These portals never get the native popup's blind clicks. After a failure it leaves that portal host alone for 10 minutes so the 30-second loop does not keep relaunching Chromium.

Every failed browser attempt keeps a capture folder under `~/Library/Logs/annoying-wifi-captures/<time>-<pid>/` with numbered HTML and PNG pairs (`01-initial`, `NN-before-click-N`, `NN-final`) and `result.json` with the outcome and the actions taken. Successful runs delete theirs, and only the newest 30 are kept.

## Recipes

Every portal the browser helper clears is saved as a recipe in `~/Library/Application Support/annoying-wifi/recipes/<fingerprint>.json`. The fingerprint is the portal's host plus a hash of its form shape: input types and names, selects, checkboxes and the labels of its connect/accept buttons. It leaves out field values, hidden tokens, query strings and the SSID. A page that keeps adding controls after its first button appears is scanned again until two scans a second apart show the same form (within the 12-second first-action timeout), so the fingerprint and the first click both wait for the whole form. The recipe lists the steps that worked (tick, select, fill, click) and names profile fields like `birthYear` instead of storing the values, so changing your config changes what a replay fills in.

On the next visit to a portal with the same fingerprint the helper replays the recipe without the generic search and confirms through `captive.apple.com`; the status file then says `recipe_replay_success`. If a step's target is gone or the network is still blocked, it counts a failure on the recipe and saves a `replay-failed` capture. If the captive check passes anyway it stops there; otherwise it reloads the portal and falls back to the generic clicker, which re-records the recipe when it gets through. The payment, password, phone and email stop applies during replay too.

## Notifications

When a portal is detected you get a single, grouped notification that updates in place:

- **Connecting to Wi-Fi…** — clearing the captive portal (silent)
- **Wi-Fi Connected** — portal cleared automatically (Glass)
- **Wi-Fi needs a hand** — could not finish automatically, with the reason (Basso)

`install.sh` builds a small `Annoying WiFi.app` (under `~/.local/share/annoying-wifi/`) and registers it with LaunchServices, so `terminal-notifier` shows a proper **Annoying WiFi** name and Wi-Fi icon instead of "terminal-notifier". The icon is generated from [`assets/icon.svg`](assets/icon.svg). Without `terminal-notifier` installed, it falls back to a plain `osascript` notification.

Optional overrides can be placed in `~/.config/annoying-wifi/config`:

```sh
ANNOYING_WIFI_BIRTH_YEAR=1990
ANNOYING_WIFI_GENDER=Male
```

## Install

```sh
./install.sh
```

Logs and status:

```sh
cat "$HOME/Library/Logs/annoying-wifi.status"
tail -n 80 "$HOME/Library/Logs/annoying-wifi.log"
cat "$HOME/Library/Logs/annoying-wifi.last-browser-result.json"
open "$HOME/Library/Logs/annoying-wifi-captures"
```

## Tests

```sh
npm install
npm test
```

The tests serve synthetic portal pages from a local server and run both the Playwright helper and the launcher against them, with notification and popup commands stubbed out.

## Uninstall

```sh
launchctl bootout "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.$USER.annoying-wifi.plist"
rm -f "$HOME/Library/LaunchAgents/com.$USER.annoying-wifi.plist"
rm -f "$HOME/.local/bin/annoying-wifi"
rm -rf "$HOME/.local/share/annoying-wifi"
rm -rf "$HOME/Library/Application Support/annoying-wifi"
```
