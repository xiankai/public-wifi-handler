const { execFile } = require("node:child_process");
const { chromium } = require("playwright");
const { scanPage } = require("./page-scan");

const BROWSER_ARGS = ["--disable-blink-features=AutomationControlled", "--no-first-run", "--no-default-browser-check"];
const TITLE = "Wi-Fi needs a hand";
const MESSAGE = "The portal shows a bot check. Click it in the window that just opened; the rest is automatic.";
const OSASCRIPT_NOTIFY = 'on run argv\ndisplay notification (item 1 of argv) with title (item 2 of argv) sound name "Basso"\nend run';

function notifyOwner({ notifyCommand, notifySender }) {
  if (!notifyCommand) return;
  const args = ["-title", TITLE, "-message", MESSAGE, "-group", "annoying-wifi-notifier", "-sound", "Basso"];
  if (notifySender) args.push("-sender", notifySender);
  execFile(notifyCommand, args, (error) => {
    if (error) execFile("osascript", ["-e", OSASCRIPT_NOTIFY, MESSAGE, TITLE], () => {});
  });
}

async function waitUntilCleared(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const scan = await scanPage(page).catch(() => null);
    if (scan && !scan.challenge) return true;
    await page.waitForTimeout(1000).catch(() => {});
  }
  return false;
}

async function handOffChallenge(page, options) {
  const storageState = await page.context().storageState();
  const browser = await chromium.launch({ headless: options.handoffHeadless, args: BROWSER_ARGS });
  try {
    const context = await browser.newContext({
      storageState,
      ignoreHTTPSErrors: true,
      viewport: { width: 1000, height: 800 },
      userAgent: options.userAgent,
    });
    const visible = await context.newPage();
    await visible.goto(page.url(), { waitUntil: "domcontentloaded", timeout: options.navigationTimeoutMs });
    await visible.bringToFront().catch(() => {});
    notifyOwner(options);
    const cleared = await waitUntilCleared(visible, options.handoffTimeoutMs);
    return { page: visible, cleared, close: () => browser.close() };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

module.exports = { handOffChallenge };
