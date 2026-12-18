import { CopyAgentPrompt } from "./CopyAgentPrompt";

const REPO_URL = "https://github.com/xiankai/public-wifi-handler";
const UPSTREAM_URL = "https://github.com/chen-rn/annoying-wifi";

export default function Home() {
  return (
    <main className="page page-spec theme-divided">
      <article className="paper">
        <header className="paper-head">
          <h1>public-wifi-handler</h1>
          <span className="paper-meta">
            macOS ·{" "}
            <a
              className="inline-link"
              href={REPO_URL}
              target="_blank"
              rel="noreferrer"
            >
              source
            </a>{" "}
            · forked from{" "}
            <a
              className="inline-link"
              href={UPSTREAM_URL}
              target="_blank"
              rel="noreferrer"
            >
              annoying-wifi
            </a>
          </span>
        </header>

        <section className="paper-body">
          <p>
            You know how cafe Wi-Fi makes you re-accept the same permission
            screen every hour or so? This does it for you with a small
            background script that clears the portal, so the disconnect is
            invisible.
          </p>
          <p>
            It checks every 30 seconds, notices the Starbucks, DOUTOR, Café de Crié,
            and Tully&apos;s/USEN portals through Apple&apos;s hotspot probe, then taps
            the right buttons with headless Chromium or the local portal API.
            Any other portal gets a generic clicker that accepts the terms and
            presses connect, stops if it asks for payment, a phone number, a
            password or an email, and saves the page whenever it fails. When
            Apple&apos;s sign-in window is open, macOS keeps every other app off
            the Wi-Fi, so it routes its own traffic out through the Wi-Fi
            address, reads the page address from that window, and if the
            portal still isn&apos;t cleared, presses the accept button inside
            the window under the same rules. It also reads the Wi-Fi
            network&apos;s name, which
            macOS hides without Location access. The installer asks macOS for
            both, and you only click Allow and flip one switch. If the
            clicker gets stuck and you have set up a local model, a small
            on-device LLM reads the page and picks the next click, limited to the
            same rules. Behind it you can add Claude Haiku, which it reaches
            through your phone&apos;s tether when the portal blocks the
            internet. It never tries to beat a CAPTCHA: when a portal shows a
            bot check, it opens that page in a visible window, asks you to click
            the check, and carries on from there. With your own inbox service
            configured, a portal that asks for an email gets its own inbox
            address, kept for that portal forever, and the helper opens the
            confirmation link from the mail itself. Once a portal is cleared, the
            steps are saved and replayed on the next visit without the model,
            and the portal is remembered for that network name, so a quiet
            network at another branch of the same chain goes straight to it.
            Point it at a private git repo and it keeps all of that there too,
            so a reinstall or a second Mac starts with what it already learned.
            A menu bar icon shows whether you are online, what it last
            cleared and why it needs a hand, and lets you pause it or check
            now.
          </p>
          <p>
            <CopyAgentPrompt className="inline-link" copiedLabel="Copied">
              Click here
            </CopyAgentPrompt>{" "}
            to copy the prompt to pass to your agent.
          </p>
        </section>

        <section className="paper-row">
          <span className="row-key">tuned for</span>
          <span className="row-val">
            <code>DOUTOR_FREE_Wi-Fi</code>
            <code>at_STARBUCKS_Wi2</code>
            <code>Wi2_Free</code>
            <code>Wi2free</code>
            <code>Wi2</code>
            <code>.cafe_de_crie_wifi</code>
            <code>tullys_Wi-Fi</code>
            <code>any other portal (generic)</code>
          </span>
        </section>

        <section className="paper-row">
          <span className="row-key">install</span>
          <span className="row-val">
            <CopyAgentPrompt className="inline-link" copiedLabel="Copied">
              copy prompt for your agent
            </CopyAgentPrompt>
          </span>
        </section>
      </article>
    </main>
  );
}
