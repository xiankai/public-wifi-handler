"use client";

import { useState } from "react";

const AGENT_PROMPT = `Install annoying-wifi on this Mac.

1. Clone https://github.com/chen-rn/annoying-wifi into ~/Documents/projects (or wherever I keep code).
2. cd into the cloned directory and run ./install.sh.
3. The installer expects npm on PATH and will pull Playwright + Chromium. Let it run.
4. Confirm the LaunchAgent is loaded:
     launchctl list | grep annoying-wifi
   And tail the status:
     cat "$HOME/Library/Logs/annoying-wifi.status"

Cafe Wi-Fi sometimes makes you re-accept the same permission screen every hour or so. This runs every 30 seconds, detects the DOUTOR, Starbucks, and Tully's/USEN portals, and auto-accepts them with headless Chromium or the local portal API. Tuned SSIDs: DOUTOR_FREE_Wi-Fi, at_STARBUCKS_Wi2, Wi2_Free, Wi2free, Wi2, and tullys_Wi-Fi. Any other portal gets a generic clicker that accepts the terms and presses connect, stops on payment, phone, password or email fields, and saves the page to ~/Library/Logs/annoying-wifi-captures when it fails. Cleared portals are saved as recipes (keyed by portal host and form shape) and replayed on the next visit.`;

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
