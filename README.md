# public-wifi-handler

**Stop clicking "I agree" on café Wi-Fi.** public-wifi-handler is a macOS background agent that notices when you are stuck behind a captive portal and clears it for you, in a headless browser, without ever typing a password, card number or phone number.

A fork of [chen-rn/annoying-wifi](https://github.com/chen-rn/annoying-wifi), extended into a general-purpose portal handler.

- **Tuned flows** for DOUTOR, Starbucks (Wi2) and Tully's/USEN in Japan: `DOUTOR_FREE_Wi-Fi`, `at_STARBUCKS_Wi2`, `Wi2_Free`, `Wi2free`, `Wi2` and `tullys_Wi-Fi`.
- **A generic clicker** for any other portal: ticks the terms box, presses connect, in English or Japanese.
- **Recipes:** every portal it clears is recorded and replayed on the next visit.
- **Portal memory** per network name and router, for networks whose probes go quiet.
- **Optional local LLM** for portals the clicker can't work out, running on your Mac, with an optional cloud model (Claude Haiku) behind it, reached over your phone's tether when the portal blocks it.
- **Optional email-signup support** through an inbox service you run yourself.
- **Optional sync** of recipes, inbox aliases and portal memory to a private git repo you choose, so a second Mac or a reinstall starts with them.
- **A menu bar icon** showing whether you're online, what it last cleared and why it needs a hand, with pause and check-now buttons.
- **Never** beats a CAPTCHA or enters payment details, passwords or phone numbers.

## Install

Requirements: macOS, Node.js with npm, and the Xcode Command Line Tools (`xcode-select --install`). `terminal-notifier` (`brew install terminal-notifier`) is optional and gives nicer notifications.

```sh
git clone https://github.com/xiankai/public-wifi-handler.git
cd public-wifi-handler
./install.sh
```

The installer pulls Playwright and Chromium, builds a small `Public WiFi Handler.app`, loads a LaunchAgent that runs every 30 seconds, and puts an icon in the menu bar. It then walks you through two permissions:

| Permission | Why |
|---|---|
| **Location** | macOS hides the Wi-Fi network's name from apps without it. It is used only to read that name. |
| **Control of Captive Network Assistant** | Lets the app read Apple's own Wi-Fi sign-in window and press the portal's button inside it. |

Click **Allow** for Location. The second permission is under Privacy & Security in System Settings, and everything else works without it:

- **macOS 27.3 and later:** in **System & App Protection Override**, let **Public WiFi Handler** control only **Captive Network Assistant**. macOS doesn't prompt for this, so the installer opens the pane, shows that app in Finder and prints the steps. It doesn't need control of your entire Mac.
- **Earlier versions:** turn on **Public WiFi Handler** under **Accessibility**. Those versions can't limit it to one app.

Upgrading from annoying-wifi moves your settings, recipes and inbox aliases across.

## How it works

1. **Detect.** Every 30 seconds the launcher fetches `http://captive.apple.com/hotspot-detect.html`. A redirect or a page other than Apple's "Success" means a portal.
2. **Identify.** Known portals are recognised from the captive response (`service.wi2.ne.jp`, `USEN Free Wi-Fi`, and so on), with the network name as a fallback hint. On those networks a second, general internet check also has to pass, because some of them let Apple's probe through before the rest of the internet. When the first check fails but no probe is redirected, the launcher checks once more and stops there if it passes. It also stops when that check fails but every probe that answered got its normal reply and no sign-in window is open, as happens while Wi-Fi comes back after sleep. The next run looks again.
3. **Clear.** The portal goes to a headless Chromium helper: a tuned flow, a saved recipe, or the generic clicker. Tully's/USEN pages are submitted straight to their local API, because the page renders blank in headless Chromium.
4. **Confirm.** The run only counts once `captive.apple.com` reports success.

### Apple's sign-in window

While Apple's sign-in window is open, macOS takes Wi-Fi out of use for every other app: only that window can reach the portal. So the helper sends its traffic through a small local relay that connects from the Wi-Fi address and asks the Wi-Fi network's own DNS server, instead of relying on macOS's main route.

When the probes get no answer at all but the window is open, the launcher retries them for up to 45 seconds, then reads the page address out of the window and hands it to the helper.

When the helper hasn't cleared the portal and the window is open, or the window's address can't be read, the launcher presses the portal's button inside the window. It reads the window's buttons, checkboxes and fields through Public WiFi Handler.app and applies the generic clicker's rules: tick the terms box, press accept/connect/start, skip cancel, paid and social-login buttons, and stop on card, password, phone or bot-check pages, or on any empty text field, since it never types. Because the click happens in Apple's window, macOS notices the network is open straight away. It does not fill in dropdowns; on a page that needs them it leaves the window to you with one notification.

The tuned café fallback also clicks inside Apple's window, through `osascript`, which needs its own entry in the same settings pane. It is the only path that clicks at fixed positions in the window.

### The generic clicker

Any portal without a tuned flow goes to the generic clicker. It ticks terms-of-use checkboxes (never newsletter or marketing opt-ins), fills birth year and gender dropdowns from your config, and presses accept/connect/agree buttons in English or Japanese. It skips cancel, paid-plan and social-login buttons.

It stops without submitting anything when a page asks for card details, a password, a phone number, an SMS code or an email address (unless an inbox is set up). The reason appears in a "Wi-Fi needs a hand" notification. After a failure it leaves that portal host alone for 10 minutes.

### Recipes

Every portal the helper clears is saved as a recipe in `~/Library/Application Support/public-wifi-handler/recipes/`. A recipe is keyed by the portal's host plus a hash of its form's shape, and stores the steps that worked: tick, select, fill, click. It names profile fields like `birthYear` instead of storing values. On the next visit it replays the recipe, and falls back to the clicker if the page changed.

### Portal memory

Each cleared portal's address is also remembered in `networks.tsv`, keyed by the router's MAC address and by the network name, so one visit covers every branch of a chain that shares a name. Your Wi-Fi address and IP in that address are stored as placeholders. When a remembered network's probes go quiet, the launcher checks that the remembered portal still answers and goes straight to it. A remembered portal that no longer clears the network is forgotten.

### Bot checks

The helper never tries to get past a Turnstile, reCAPTCHA, hCaptcha or "verify you are human" page. It opens the page, with its cookies, in a visible Chromium window and asks you to click the check, then carries on once it is gone. After 3 minutes with no click it gives up.

## Optional: a local model for stuck portals

When the clicker finds nothing to press, or presses something and the network stays blocked, the helper can ask a local LLM. The model sees the page text and a numbered list of its controls, and answers with one tool call per turn (`click`, `check`, `select`, `fill`, `give_up`), up to 8 turns. It can only point at a listed control and name a profile field, never type free text, and the same refusals apply. A portal the model clears becomes a recipe, so the next visit doesn't need the model.

The model must already be on disk, since nothing can be downloaded from behind a portal. Either give a GGUF file, which is run with `llama-server` (`brew install llama.cpp`):

```sh
PUBLIC_WIFI_LLM_MODEL_PATH="$HOME/models/Qwen3.5-4B-Q4_K_M.gguf"
```

or point at an OpenAI-compatible server you already run (llama.cpp, Ollama, LM Studio):

```sh
PUBLIC_WIFI_LLM_URL="http://127.0.0.1:11434/v1"
PUBLIC_WIFI_LLM_MODEL="qwen3.5:4b"
```

## Optional: a cloud model behind the local one

When the local model gives up or isn't set up, the helper can ask a cloud model instead: Claude Haiku through the Anthropic API. It gets the same page text, numbered controls and tools, and none of the page address's query string, where portals put the Mac's MAC and IP addresses. A portal it clears becomes a recipe like any other.

A portal usually blocks the API until you are through it, so the helper tries three ways out, in order, with a 3-second probe each:

1. **Your iPhone's tether.** Any interface with a Personal Hotspot address (`172.20.10.x`, USB or Bluetooth) carries the cloud calls only, with the phone's DNS. Everything else stays on the Wi-Fi.
2. **The Wi-Fi itself**, which works on portals that let traffic out for a while before you finish (an email-signup portal's 15-minute window, say).
3. **The default route**, when Apple's sign-in window isn't holding the Wi-Fi.

If none answers, the run ends as it would without a cloud model. To turn it on, add to the config file:

```sh
PUBLIC_WIFI_CLOUD_MODEL="claude-haiku-5-5"
```

and store an Anthropic API key in your login Keychain (this prompts for it):

```sh
security add-generic-password -U -s public-wifi-handler-anthropic -a anthropic -w
```

`PUBLIC_WIFI_CLOUD_API_KEY` in the config file also works. Each portal costs a few Haiku calls at most, and only on portals with no recipe that the local model could not clear.

## Optional: email-signup portals with your own inbox

City and area Wi-Fi often asks for an email address and sends a confirmation link. With an inbox service configured, the helper handles these too:

- While the Mac is online it keeps one spare inbox alias, minted at most once an hour.
- The first email-signup portal on a host takes the spare and keeps it for good, in `aliases.json`. Aliases are never rotated.
- The local model fills in the address and calls `read_inbox`. The helper waits up to 2 minutes for the mail, then opens its single confirmation link in the portal's own browser. The model never sees the mail.
- Mail with several candidate links stops the run rather than guessing. A single code with no link is offered to the model instead.
- Links and the token never reach the logs.

There is no default inbox service: bring your own. Any server that implements these three endpoints with bearer-token auth works:

| Request | Response |
|---|---|
| `POST /inboxes` | `{"alias": "k3x9", "address": "k3x9@mail.example.com"}` |
| `GET /inboxes/{alias}/messages?since={ms}` | `{"messages": [{"id": "…", "received_at_ms": 1767225600000, "from": "…", "subject": "…"}]}`, mail received after `since`; the handler reads the first entry, so list the earliest first |
| `GET /messages/{id}` | `{"received_at_ms": 1767225600000, "links": ["https://…"], "codes": ["123456"]}` |

Every request carries `Authorization: Bearer <token>`. A Cloudflare Email Worker with a catch-all routing rule and a D1 table is one small way to build it. Then point the handler at it:

```sh
PUBLIC_WIFI_INBOX_URL="https://inbox.example.com"
```

and store the token in your login Keychain (this prompts for it):

```sh
security add-generic-password -U -s public-wifi-handler-inbox -a inbox -w
```

`PUBLIC_WIFI_INBOX_TOKEN` in the config file also works. With no URL or no token, nothing calls an inbox.

## Optional: sync to a git repo

Recipes, the inbox alias each portal uses and the per-network portal memory live only on this Mac. Point the handler at a private git repo and it keeps a copy there, so a reinstall or a second Mac starts with everything already learned:

```sh
PUBLIC_WIFI_SYNC_REPO="https://git.example.com/you/public-wifi-data.git"
```

While the Mac is online it syncs at most once an hour, through a checkout in its data folder, and never during a portal run. Git authenticates as it does in your terminal (a credential helper or an SSH key), and never prompts; don't put a token in the URL. Use a private repo: the aliases are real inbox addresses.

- **Recipes** go both ways. When both sides have the same portal, the one used most recently wins.
- **Inbox aliases** go both ways per portal host. If two Macs each gave a host an alias, both settle on the one given first, so a portal keeps one alias. The spare alias stays on the Mac that minted it.
- **Portal memory** (`networks.tsv`) is backed up per Mac, and restored only onto a Mac that has none (the newest entry per network across the backups), so Forget This Network stays forgotten.
- The inbox token and the Anthropic key stay in the Keychain and are never synced.

Problems are logged and retried an hour later.

## Configuration

Settings go in `~/.config/public-wifi-handler/config` as shell assignments. All are optional.

| Setting | Default | What it does |
|---|---|---|
| `PUBLIC_WIFI_BIRTH_YEAR` | `1990` | Year picked in birth-year dropdowns. |
| `PUBLIC_WIFI_GENDER` | `Male` | Option picked in gender dropdowns. |
| `PUBLIC_WIFI_PROBE_RETRY_SECONDS` | `45` | How long to retry silent probes while Apple's sign-in window is open. |
| `PUBLIC_WIFI_WINDOW_WAIT_SECONDS` | `5` | How long to wait for Apple's sign-in window to appear before pressing in it. |
| `PUBLIC_WIFI_SIGNING_TEAM` | unset | Team ID of the certificate the installer signs the app with, so its permissions survive rebuilds. |
| `PUBLIC_WIFI_GENERIC_BACKOFF_SECONDS` | `600` | How long a failed portal host is left alone. |
| `PUBLIC_WIFI_HANDOFF_TIMEOUT_MS` | `180000` | How long to wait for you to click a bot check; `0` turns the visible window off. |
| `PUBLIC_WIFI_LLM_MODEL_PATH` | | GGUF model to run with `llama-server`. |
| `PUBLIC_WIFI_LLM_URL`, `PUBLIC_WIFI_LLM_MODEL` | | An OpenAI-compatible server and model name instead. |
| `PUBLIC_WIFI_CLOUD_MODEL` | | Cloud model to ask when the local one can't clear a portal, e.g. `claude-haiku-5-5`. |
| `PUBLIC_WIFI_CLOUD_API_KEY` | | Anthropic API key, if not in the Keychain (service `public-wifi-handler-anthropic`). |
| `PUBLIC_WIFI_CLOUD_SOURCE_ADDRESS`, `PUBLIC_WIFI_CLOUD_DNS_SERVERS` | | A tether address and DNS servers to reach the cloud model through, when it isn't an iPhone hotspot. |
| `PUBLIC_WIFI_SYNC_REPO` | | Private git repo to sync recipes, aliases and portal memory with. |
| `PUBLIC_WIFI_SYNC_BRANCH` | `main` | Branch to sync on. |
| `PUBLIC_WIFI_SYNC_SECONDS` | `3600` | Least time between syncs. |
| `PUBLIC_WIFI_INBOX_URL` | | Base URL of your inbox service. |
| `PUBLIC_WIFI_INBOX_TOKEN` | | Inbox token, if not in the Keychain. |
| `PUBLIC_WIFI_INBOX_WAIT_MS` | `120000` | How long to wait for a confirmation mail. |
| `PUBLIC_WIFI_NOTIFY_COMMAND` | `terminal-notifier` | Command used for notifications. |

## Notifications

One grouped notification updates in place:

- **Connecting to Wi-Fi…** while it works (silent)
- **Wi-Fi Connected** when the portal is cleared (Glass)
- **Wi-Fi needs a hand** with the reason, when it can't finish (Basso)

With `terminal-notifier`, clicking a notification that has a link (the portal's page, or the Settings pane to fix) opens it directly; those notifications show terminal-notifier's icon. The rest show Public WiFi Handler's.

## Menu bar

A shield in the menu bar shows the state at a glance: a checkmark when online, circling arrows while clearing a portal, an exclamation mark when it needs a hand, a pause sign when paused, and a cross when there is no internet or the agent has stopped checking. It is a shield rather than a Wi-Fi fan so it is not mistaken for the system Wi-Fi icon. Its menu shows:

- the network and the last check, and why it needs a hand when it does;
- the last portal it cleared, how, and when;
- what is remembered for this network (its portal and how many recipes), with **Forget This Network**;
- whether Location and access to Apple's sign-in window are allowed (click one to open its Settings pane), and whether a local model and an inbox are set;
- **Check Now**, **Pause** (for an hour, or until you join another network) and **Resume**;
- the log, the captures folder and the last portal's page.

**Quit Menu Bar Icon** hides it until the next login; the agent keeps running either way. The icon is the same `Public WiFi Handler.app`, started by its own LaunchAgent (`com.$USER.public-wifi-handler.menu`), so it needs no extra permissions. `PublicWiFiHandler --menu-text` prints the same menu as text.

## Pausing and forgetting

The menu's buttons run these commands, which also work from a terminal:

```sh
public-wifi-handler pause 3600          # leave portals alone for an hour
public-wifi-handler pause next-network  # leave this network alone until you join another
public-wifi-handler resume
public-wifi-handler forget-network      # drop the portal remembered for this network
```

While paused, each run leaves the portal alone and only updates the status file (`result=paused`, keeping the result from before the pause). A timed pause ends on the first run after it runs out, and a pause until the next network ends when the router and the network name both differ; either way the pause file is removed. The last portal cleared is kept in `~/Library/Logs/public-wifi-handler.last-success` (time, network, router, method and portal host).

## Logs and troubleshooting

```sh
cat "$HOME/Library/Logs/public-wifi-handler.status"
tail -n 80 "$HOME/Library/Logs/public-wifi-handler.log"
cat "$HOME/Library/Logs/public-wifi-handler.last-browser-result.json"
open "$HOME/Library/Logs/public-wifi-handler-captures"
```

Every failed browser attempt keeps a capture folder with numbered HTML and PNG snapshots and a `result.json` of what it tried. Only the newest 30 are kept. `install.sh` also links the logs, recipes and aliases into a gitignored `logs/` folder in the checkout.

`Public WiFi Handler.app` is rebuilt only when its source, icon, compiler or signing team changes. It is ad-hoc signed by default, so macOS treats each rebuild as a new app and forgets its permissions, and the installer asks again. If a rebuild fails, the app already installed stays in place.

To keep the permissions across rebuilds, sign it with your own Apple Development certificate (Xcode creates one for any Apple Account). Put its team ID in the config file and rerun `./install.sh`:

```sh
PUBLIC_WIFI_SIGNING_TEAM=ABCDE12345
```

Grant the permissions once more after the switch. A renewed certificate from the same team counts as the same app. If no valid certificate matches, the installer says so and leaves the installed app as it is.

## Development

```sh
npm install
npm test
```

The tests serve synthetic portal pages from a local server and run both the Playwright helper and the launcher against them, with notifications and system commands stubbed out. The landing page lives in `web/` (`bun run --cwd web build`).

## Uninstall

```sh
launchctl bootout "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.$USER.public-wifi-handler.plist"
launchctl bootout "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.$USER.public-wifi-handler.menu.plist"
pkill -f "PublicWiFiHandler --menu-bar"
rm -f "$HOME/Library/LaunchAgents/com.$USER.public-wifi-handler.plist" "$HOME/Library/LaunchAgents/com.$USER.public-wifi-handler.menu.plist"
rm -f "$HOME/.local/bin/public-wifi-handler"
rm -rf "$HOME/.local/share/public-wifi-handler"
rm -rf "$HOME/Library/Application Support/public-wifi-handler"
security delete-generic-password -s public-wifi-handler-inbox
security delete-generic-password -s public-wifi-handler-anthropic
tccutil reset Accessibility "com.$USER.publicwifihandler"
```

Removing the data folder also forgets each portal's inbox alias, so keep `aliases.json` if you plan to reinstall.

## Credits

Built on [chen-rn/annoying-wifi](https://github.com/chen-rn/annoying-wifi), which started the DOUTOR, Starbucks and Tully's flows.
