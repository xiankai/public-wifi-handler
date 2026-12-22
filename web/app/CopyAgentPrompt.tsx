"use client";

import { useState } from "react";

const AGENT_PROMPT = `Install public-wifi-handler on this Mac.

1. Clone https://github.com/xiankai/public-wifi-handler.git into ~/Documents/projects (or wherever I keep code).
2. cd into the cloned directory and run ./install.sh.
3. The installer expects npm on PATH and will pull Playwright + Chromium. Let it run.
4. Confirm the LaunchAgent is loaded:
     launchctl list | grep public-wifi-handler
   And tail the status:
     cat "$HOME/Library/Logs/public-wifi-handler.status"

Cafe Wi-Fi sometimes makes you re-accept the same permission screen every hour or so. This runs every 30 seconds, detects the DOUTOR, Starbucks, and Tully's/USEN portals, and auto-accepts them with headless Chromium or the local portal API. Tuned SSIDs: DOUTOR_FREE_Wi-Fi, at_STARBUCKS_Wi2, Wi2_Free, Wi2free, Wi2, and tullys_Wi-Fi. Any other portal gets a generic clicker that accepts the terms and presses connect, stops on payment, phone or password fields, and saves the page to ~/Library/Logs/public-wifi-handler-captures when it fails. While Apple's sign-in window is open, macOS keeps every other app off the Wi-Fi, so the helper sends its traffic through a local relay bound to the Wi-Fi address and the network's own DNS server. When the probes get no answer but the window is open, it retries them for up to 45 seconds (PUBLIC_WIFI_PROBE_RETRY_SECONDS), then reads the page address from that window through Public WiFi Handler.app and hands it to the headless helper. If the portal is still not cleared, or the window can't be read, it presses the portal's button inside Apple's window through the same app, with the generic clicker's rules: terms boxes and accept/connect/start buttons only, never cancel, paid or social-login buttons, and a stop on card, password, phone or bot-check pages or any empty text field. The app needs two permissions, and install.sh asks for Location, opens the settings pane for the other and prints the steps: tell me to click Allow for Location (it only reads the Wi-Fi network's name, which macOS otherwise hides) and to let Public WiFi Handler control Captive Network Assistant (it reads Apple's sign-in window and presses the portal's button in it): on macOS 27.3 and later that is under System & App Protection Override, choosing only that app and never the entire Mac; on earlier versions it is the Public WiFi Handler switch under Accessibility. Building it needs swiftc from the Xcode Command Line Tools. A rebuilt app loses both permissions unless PUBLIC_WIFI_SIGNING_TEAM in the config names the team ID of my own Apple Development certificate, so ask me before setting that. When the clicker gets stuck and a local model is configured (PUBLIC_WIFI_LLM_MODEL_PATH to a GGUF file run with llama-server, or PUBLIC_WIFI_LLM_URL to an OpenAI-compatible endpoint), an on-device LLM picks the next click from the page's controls under the same rules. If that model gives up or is not set up and PUBLIC_WIFI_CLOUD_MODEL is set (e.g. claude-haiku-5-5, with an Anthropic API key in the Keychain under service public-wifi-handler-anthropic or PUBLIC_WIFI_CLOUD_API_KEY), the same loop runs on Claude Haiku, reached through an iPhone tether (any 172.20.10.x interface) first, then the Wi-Fi, then the default route, and never sent the page address's query string. A bot check (Turnstile, reCAPTCHA, hCaptcha, "verify you are human") is never attempted: the page opens in a visible Chromium window, a notification asks you to click it, and the run carries on once it is gone (PUBLIC_WIFI_HANDOFF_TIMEOUT_MS, default 3 minutes). Email fields stop the run too, unless you point it at your own inbox service (PUBLIC_WIFI_INBOX_URL, with its token in the Keychain under service public-wifi-handler-inbox; the README documents the three-endpoint API): then the launcher keeps one spare inbox alias minted while online, gives it to the first email-signup portal on a host and reuses it there forever, the local model fills it in and calls read_inbox, and the helper opens the mail's single confirmation link without showing the mail to the model; a run whose mail never comes is not saved as a recipe. Cleared portals are saved as recipes (keyed by portal host and form shape) and replayed on the next visit without the model, and each portal's address is remembered per network name and router (with this Mac's Wi-Fi address and IP as placeholders), so a network whose probes go quiet is sent straight to its remembered portal when that answers. With PUBLIC_WIFI_SYNC_REPO set to a private git repo (git's own credentials, never a token in the URL), it syncs recipes, per-portal inbox aliases and the portal memory there at most hourly while online: recipes merge both ways with the most recently used copy winning, two Macs settle on the alias a portal host was given first, the spare alias and all secrets stay local, and networks.tsv is backed up per Mac and restored only onto a Mac that has none. A menu bar icon (the same app, started at login by a second LaunchAgent, com.$USER.public-wifi-handler.menu) shows the state, the last portal cleared, what is remembered for this network and the permissions, with Check Now, Pause (an hour, or until the next network), Resume and Forget This Network; the same actions are public-wifi-handler pause 3600|next-network, resume and forget-network on the command line.`;

type Props = {
  children: React.ReactNode;
  copiedLabel?: React.ReactNode;
  className?: string;
};

export function CopyAgentPrompt({
  children,
  copiedLabel = "Copied",
  className = "action-link",
}: Props) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(AGENT_PROMPT);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      window.prompt("Copy the prompt below:", AGENT_PROMPT);
    }
  }

  return (
    <button type="button" className={className} onClick={handleCopy}>
      {copied ? copiedLabel : children}
    </button>
  );
}
