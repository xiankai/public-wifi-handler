const { chromium } = require("playwright");
const { createCapture } = require("./capture");
const { runGenericClicker } = require("./clicker");
const { readProfile } = require("./profile");

const DEFAULT_VERIFY_URL = "http://captive.apple.com/hotspot-detect.html";
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";

const EXIT_CODES = { cleared: 0, clicked: 0, error: 1, no_action: 2, blocked: 3, still_captive: 4 };

function numberFrom(value, fallback) {
  const parsed = Number.parseInt(value || "", 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function readOptions(env = process.env) {
  return {
    profile: readProfile(env),
    captureDir: env.ANNOYING_WIFI_CAPTURE_DIR || "",
    verifyUrl: env.ANNOYING_WIFI_VERIFY_URL ?? DEFAULT_VERIFY_URL,
    settleMs: numberFrom(env.ANNOYING_WIFI_SETTLE_MS, 3000),
    verifyTimeoutMs: numberFrom(env.ANNOYING_WIFI_VERIFY_TIMEOUT_MS, 10000),
    firstActionTimeoutMs: numberFrom(env.ANNOYING_WIFI_FIRST_ACTION_TIMEOUT_MS, 12000),
    navigationTimeoutMs: numberFrom(env.ANNOYING_WIFI_NAVIGATION_TIMEOUT_MS, 20000),
  };
}

async function summarizePage(page) {
  if (!page) return {};
  return {
    title: await page.title().catch(() => ""),
    url: page.url(),
    sample: (await page.locator("body").innerText({ timeout: 2000 }).catch(() => "")).slice(0, 500),
  };
}

async function runPortal(url, options) {
  const capture = createCapture(options.captureDir);
  const browser = await chromium.launch({
    headless: true,
    args: ["--disable-blink-features=AutomationControlled", "--no-first-run", "--no-default-browser-check"],
  });

  let page = null;
  let outcome;
  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 900 },
      userAgent: USER_AGENT,
    });
    page = await context.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: options.navigationTimeoutMs });
    await capture.snapshot(page, "initial");
    outcome = await runGenericClicker(page, { ...options, capture });
  } catch (error) {
    outcome = { result: "error", reason: `Portal automation failed: ${String(error.message || error).split("\n")[0]}`, error: String(error.stack || error) };
  }

  try {
    if (outcome.result !== "cleared") await capture.snapshot(page, "final");
    const result = await capture.writeResult({ ...outcome, startUrl: url, ...(await summarizePage(page)) });
    return { exitCode: EXIT_CODES[result.result] ?? 1, result };
  } finally {
    await browser.close();
  }
}

module.exports = { runPortal, readOptions, EXIT_CODES };
