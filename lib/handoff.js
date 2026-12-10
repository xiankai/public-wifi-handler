const fs = require("node:fs");
const { execFile } = require("node:child_process");
const { chromium } = require("playwright");
const { scanPage } = require("./page-scan");
const { captiveCheckPasses } = require("./verify");

const BROWSER_ARGS = ["--disable-blink-features=AutomationControlled", "--no-first-run", "--no-default-browser-check"];
const TITLE = "Wi-Fi needs a hand";
const MESSAGE = "The portal shows a bot check. Click it in the window that just opened; the rest is automatic.";
const OSASCRIPT_NOTIFY = 'on run argv\ndisplay notification (item 1 of argv) with title (item 2 of argv) sound name "Basso"\nend run';

function notifyOwner({ notifyCommand, notifySender, clickUrlFile }) {
  if (clickUrlFile) fs.rmSync(clickUrlFile, { force: true });
  if (!notifyCommand) return;
  const args = ["-title", TITLE, "-message", MESSAGE, "-group", "PublicWiFiHandler", "-sound", "Basso"];
  if (notifySender) args.push("-sender", notifySender);
  execFile(notifyCommand, args, (error) => {
    if (error) execFile("osascript", ["-e", OSASCRIPT_NOTIFY, MESSAGE, TITLE], () => {});
  });
}

async function waitForOwner(page, { handoffTimeoutMs, verifyUrl, route }) {
  const deadline = Date.now() + handoffTimeoutMs;
  while (Date.now() < deadline) {
    if (verifyUrl && (await captiveCheckPasses(verifyUrl, route))) return "online";
    const scan = await scanPage(page).catch(() => null);
    if (scan && !scan.challenge) return "cleared";
    await page.waitForTimeout(1000).catch(() => {});
  }
  return "timed_out";
}

async function handOffChallenge(page, options) {
  const storageState = await page.context().storageState();
  const browser = await chromium.launch({
    headless: options.handoffHeadless,
    args: BROWSER_ARGS,
    ...(options.proxyServer && { proxy: { server: options.proxyServer } }),
  });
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
    const state = await waitForOwner(visible, options);
    return { page: visible, state, close: () => browser.close() };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

module.exports = { handOffChallenge };
