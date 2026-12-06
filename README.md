# public-wifi-handler

Forked from [chen-rn/annoying-wifi](https://github.com/chen-rn/annoying-wifi). Installing over an annoying-wifi install moves its settings, recipes and inbox aliases across. The app's identity changes with the name, so macOS asks once more for Accessibility: turn on **Public WiFi Handler** when it does.

macOS LaunchAgent scripts for automatically accepting captive portals. DOUTOR, Starbucks, and Tully's/USEN have tuned flows; any other portal gets a generic clicker.

SSIDs with tuned flows:

- `DOUTOR_FREE_Wi-Fi`
- `at_STARBUCKS_Wi2`
- `Wi2_Free`
- `Wi2free`
- `Wi2`
- `tullys_Wi-Fi`

The launcher runs every 30 seconds, checks `http://captive.apple.com/hotspot-detect.html`, and tries to clear supported captive portals with a headless Playwright helper. It identifies supported portals from the captive response first, using Wi2/USEN/DOUTOR/Starbucks/Tully's markers such as `service.wi2.ne.jp`, `10.1.1.100`, `USEN Free Wi-Fi`, and `tullys_Wi-Fi`; The Wi-Fi network's name (SSID) is the fallback hint: macOS hides it from apps without Location permission, so `Public WiFi Handler.app` reads it, once per router, after you allow Location when `install.sh` asks. Client IP ranges are no longer used. On target-like networks it also requires a general internet probe to pass, because Tully's/USEN can allow Apple's success page before the wider internet works. If browser automation fails, it opens Captive Network Assistant and uses AppleScript to click portal buttons. Starbucks is handled as a two-step flow: `Connect`, then `Accept`. Tully's/USEN local portals are submitted directly to the `USPOT-02` local API first because the JavaScript app can render blank in headless Chromium; if that API path fails, the launcher falls back to the native popup flow.

## Other portals

A captive portal without Wi2/USEN markers goes to the same headless helper as a generic clicker. It ticks terms-of-use checkboxes (never newsletter or marketing opt-ins), fills birth year and gender selects from your config, and presses accept/connect/agree buttons in English or Japanese, skipping cancel, paid-plan and social-login buttons. It then waits for `captive.apple.com` to report success.

It stops without submitting anything when the page asks for card details, a password, a phone number or SMS code, or an email address (unless the agent inbox below is set up), and tells you why in the "Wi-Fi needs a hand" notification. These portals never get the native popup's blind clicks. After a failure it leaves that portal host alone for 10 minutes so the 30-second loop does not keep relaunching Chromium.

Sometimes macOS opens its own Wi-Fi sign-in window while the launcher's probes get no answer at all, usually because the network is still coming up. The launcher then retries the probes for up to 45 seconds (`PUBLIC_WIFI_PROBE_RETRY_SECONDS`). If they stay silent, or the window only opens after they gave up, it reads the page address out of the sign-in window and hands that to the headless helper. The window is read by `Public WiFi Handler.app`, which needs Accessibility permission. `install.sh` makes macOS show both of the app's prompts: click Allow for Location (used only to read the network's name) and turn on **Public WiFi Handler** in the Accessibility pane. Until then a window it can't read gets one "Turn on Public WiFi Handler in Accessibility" notification, which opens that pane when clicked. When the window shows no address, the launcher leaves it to you with one "Finish it in Apple's sign-in window" notification and never clicks into it blind. The tuned café fallback that clicks inside the window still runs through `osascript`, which has its own Accessibility entry.

Every portal it clears is also remembered for the network, in `~/Library/Application Support/public-wifi-handler/networks.tsv`: once under the network's name, so one visit covers every branch of a chain that shares it, and once under the router's MAC address, for a network whose name can't be read. Your Wi-Fi address and IP in the portal's address are stored as placeholders and filled in with the current ones. When the probes get no answer on a remembered network, the launcher first checks that the remembered portal answers and, if it does, goes straight to it; otherwise it carries on with the retry and the sign-in window as above.

Every failed browser attempt keeps a capture folder under `~/Library/Logs/public-wifi-handler-captures/<time>-<pid>/` with numbered HTML and PNG pairs (`01-initial`, `NN-before-click-N`, `NN-final`) and `result.json` with the outcome and the actions taken. Successful runs delete theirs, and only the newest 30 are kept.

## Recipes

Every portal the browser helper clears is saved as a recipe in `~/Library/Application Support/public-wifi-handler/recipes/<fingerprint>.json`. The fingerprint is the portal's host plus a hash of its form shape: input types and names, selects, checkboxes and the labels of its connect/accept buttons. It leaves out field values, hidden tokens, query strings and the SSID. A page that keeps adding controls after its first button appears is scanned again until two scans a second apart show the same form (within the 12-second first-action timeout), so the fingerprint and the first click both wait for the whole form. The recipe lists the steps that worked (tick, select, fill, click) and names profile fields like `birthYear` instead of storing the values, so changing your config changes what a replay fills in.

On the next visit to a portal with the same fingerprint the helper replays the recipe without the generic search and confirms through `captive.apple.com`; the status file then says `recipe_replay_success`. If a step's target is gone or the network is still blocked, it counts a failure on the recipe and saves a `replay-failed` capture. If the captive check passes anyway it stops there; otherwise it reloads the portal and falls back to the generic clicker, which re-records the recipe when it gets through. The payment, password, phone and email stop applies during replay too. A recipe from an email-signup portal names the `email` profile field and a `read_inbox` step, never the address or the link, and replays only while the inbox is set up.

## Local model for stuck portals

When the generic clicker finds nothing to press, or presses something and the network stays blocked, the helper can ask a local LLM. It reloads the portal and shows the model the page text and a numbered list of its buttons, checkboxes, dropdowns and text boxes, and the model answers with one tool call per turn: `click`, `check`, `select`, `fill` or `give_up`, up to 8 turns. The model can only point at a listed control and name a profile field (`birthYear`, `gender`, and `email` or `code` when the agent inbox gives it one); it never types free text. The helper refuses paid, cancel and social-login buttons, newsletter checkboxes, and any page with payment, password, phone or email fields, the same as the clicker, and tells the model what it refused. The email stop is lifted only by the agent inbox below. A portal the model clears is saved as a recipe like any other, so the next visit replays it without the model. Its browser result (`public-wifi-handler.last-browser-result.json`) says `"recipe": "agent_recorded"`.

It runs only when a model is configured in `~/.config/public-wifi-handler/config`, and it has to be on disk already, since nothing can be downloaded from behind a portal:

```sh
PUBLIC_WIFI_LLM_MODEL_PATH="$HOME/Library/Application Support/public-wifi-handler/models/Qwen3.5-4B-Q4_K_M.gguf"
```

With a model path the helper starts `llama-server` (`brew install llama.cpp`) on a free local port for that portal and stops it afterwards. To use a server that is already running instead (llama.cpp, Ollama, LM Studio), set `PUBLIC_WIFI_LLM_URL` to its OpenAI-compatible base URL, e.g. `http://127.0.0.1:11434/v1`, and `PUBLIC_WIFI_LLM_MODEL` to the model name it expects. With neither set, or when the server does not answer, the run ends as it did before and the result says `agent: unavailable`.

## Bot checks

The helper never tries to get past a bot check. When a portal shows a visible Cloudflare Turnstile, reCAPTCHA or hCaptcha widget that has not been answered (invisible ones and the reCAPTCHA badge don't count), or a page such as "Verify you are human" or a security checkpoint, the clicker, the recipe replay and the local model all stop. The helper then opens the same page, with its cookies, in a visible Chromium window and sends a "Wi-Fi needs a hand" notification asking you to click the check there. Clicking the notification does not open another browser. If the network comes online some other way meanwhile, for example through Apple's sign-in sheet, it stops waiting. Once the check is gone it carries on in that window with the recipe, the clicker and the model as usual, and closes the window when it is done. If nobody clicks within 3 minutes (`PUBLIC_WIFI_HANDOFF_TIMEOUT_MS`, `0` turns the window off) it stops with `blocker: bot_check`, and the portal goes into the usual 10-minute backoff.

## Email-signup portals

City and area Wi-Fi often asks for an email address and then sends a confirmation link, granting a 10 to 15 minute window to open it. With the agent inbox set up, the helper handles these instead of stopping:

- **One alias per portal.** While the Mac is online, the launcher keeps one spare inbox alias on the agent inbox (`inbox.example.com`), minted at most once an hour. The first email-signup portal on a host takes the spare and keeps it for good, across form changes, in `~/Library/Application Support/public-wifi-handler/aliases.json`. A new alias can't be minted from behind a portal, so with no spare the run stops at the email field as before. Aliases are never rotated: a portal that refuses the address (a daily cap, "already registered") ends the run with a notification.
- **The model fills it, the helper reads the mail.** The local model is offered the `email` field and a `read_inbox` tool. `read_inbox` waits up to 2 minutes (`PUBLIC_WIFI_INBOX_WAIT_MS`) for mail to that alias sent after the address was submitted, and the model never sees the mail. The helper opens the single confirmation link in the portal's own browser: a link on the portal's host, or else the one link that looks like a confirmation, never unsubscribe, privacy or social links. A mail with several candidates stops the run with `blocker: mail_unclear`. If the portal goes online right after the address is submitted, the helper still reads the mail and opens the link. If no mail comes in time, the run counts as cleared but is not saved as a recipe, so a replay never skips the confirmation.
- **Codes are limited.** When the mail has no link but a single code, the model is offered it through the `code` field. This path has no end-to-end test yet, and a page that labels the box 認証コード stops at the SMS check.
- **Links and the token stay out of the logs.** The result file and the log keep only the confirmation page's origin. The address can still show up in the page sample or a capture if the portal echoes it back.

To turn it on, store the agent inbox's bearer token in your login Keychain. Run this in your own terminal; it prompts for the value:

```sh
security add-generic-password -U -s public-wifi-handler-inbox -a agent-inbox -w
```

`PUBLIC_WIFI_INBOX_TOKEN` in the config file works too, and `PUBLIC_WIFI_INBOX_URL` points it at another deployment. Without a token, nothing calls the inbox.

## Notifications

When a portal is detected you get a single, grouped notification that updates in place:

- **Connecting to Wi-Fi…** — clearing the captive portal (silent)
- **Wi-Fi Connected** — portal cleared automatically (Glass)
- **Wi-Fi needs a hand** — could not finish automatically, with the reason (Basso)

`install.sh` builds a small `Public WiFi Handler.app` (under `~/.local/share/public-wifi-handler/`), compiled from [`helper/PublicWiFiHandler.swift`](helper/PublicWiFiHandler.swift) with the Xcode Command Line Tools' `swiftc`, and registers it with LaunchServices. It is rebuilt only when its source, icon or compiler changes, since a rebuild makes macOS forget its Accessibility permission (install.sh clears the stale entry and asks again). It also reads the sign-in window (see above) and opens the notification's target when you click one, so `terminal-notifier` shows a proper **Public WiFi Handler** name and Wi-Fi icon instead of "terminal-notifier". The icon is generated from [`assets/icon.svg`](assets/icon.svg). Without `terminal-notifier` installed, it falls back to a plain `osascript` notification.

Optional overrides can be placed in `~/.config/public-wifi-handler/config`:

```sh
PUBLIC_WIFI_BIRTH_YEAR=1990
PUBLIC_WIFI_GENDER=Male
```

## Install

```sh
./install.sh
```

Logs and status:

```sh
cat "$HOME/Library/Logs/public-wifi-handler.status"
tail -n 80 "$HOME/Library/Logs/public-wifi-handler.log"
cat "$HOME/Library/Logs/public-wifi-handler.last-browser-result.json"
open "$HOME/Library/Logs/public-wifi-handler-captures"
```

`install.sh` also links all of these into `logs/` in the checkout, along with `recipes/` and `aliases.json`, so they show up next to the code in an editor. The folder is gitignored and holds only symlinks, so the files themselves never enter the repo, and the agent keeps writing to `~/Library` even if the checkout moves.

## Tests

```sh
npm install
npm test
```

The tests serve synthetic portal pages from a local server and run both the Playwright helper and the launcher against them, with notification and popup commands stubbed out.

## Uninstall

```sh
launchctl bootout "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.$USER.public-wifi-handler.plist"
rm -f "$HOME/Library/LaunchAgents/com.$USER.public-wifi-handler.plist"
rm -f "$HOME/.local/bin/public-wifi-handler"
rm -rf "$HOME/.local/share/public-wifi-handler"
rm -rf "$HOME/Library/Application Support/public-wifi-handler"
security delete-generic-password -s public-wifi-handler-inbox
tccutil reset Accessibility "com.$USER.publicwifihandler"
```

Removing the data folder also forgets which inbox alias each portal uses, and aliases can't be deleted, so a reinstall would give those portals new ones. Keep `aliases.json` if you plan to reinstall.
