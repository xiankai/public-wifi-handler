const { chromium } = require("playwright");
const { createCapture } = require("./capture");
const { runGenericClicker, scanUntilActionable, scanUntilSettled } = require("./clicker");
const { hasWorkToDo } = require("./decide");
const { fingerprintFor } = require("./fingerprint");
const { readProfile } = require("./profile");
const { createRecipeStore } = require("./recipes");
const { replayRecipe } = require("./replay");
const { runAgent } = require("./agent");
const { openModel, ModelUnavailable } = require("./llm");
const { readCloudOptions, openCloudModel } = require("./cloud");
const { handOffChallenge } = require("./handoff");
const { captiveCheckPasses } = require("./verify");
const { readInboxOptions, inboxConfigured, inboxForPortal, createMailbox } = require("./inbox");
const { readRoute, startWifiRelay } = require("./wifi-route");

const DEFAULT_VERIFY_URL = "http://captive.apple.com/hotspot-detect.html";
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";

const EXIT_CODES = { cleared: 0, clicked: 0, error: 1, no_action: 2, blocked: 3, still_captive: 4 };

function wi2ConsentUrl(url) {
  try {
    const parsed = new URL(url);
    const match = parsed.pathname.match(/^(\/freewifi\/[^/]+\/)landing(?:-static)?\.html$/i);
    return match ? `${parsed.origin}${match[1]}index.html` : "";
  } catch {
    return "";
  }
}

function openPage(page, url, options) {
  return page.goto(url, { waitUntil: "domcontentloaded", timeout: options.navigationTimeoutMs });
}

async function waitForBrowserErrorPage(page) {
  await page.waitForURL(/^chrome-error:/, { timeout: 2000 }).catch(() => {});
}

async function opensSuccessfully(page, url, options) {
  try {
    const response = await openPage(page, url, options);
    return Boolean(response?.ok());
  } catch {
    await waitForBrowserErrorPage(page);
    return false;
  }
}

async function gotoPortal(page, url, options) {
  await openPage(page, url, options);
  const landingUrl = page.url();
  const consentUrl = wi2ConsentUrl(landingUrl);
  if (!consentUrl) return;
  const landingScan = await scanUntilActionable(page, options.quietMs);
  if (landingScan && hasWorkToDo(landingScan)) return;
  if (await opensSuccessfully(page, consentUrl, options)) return;
  await openPage(page, landingUrl, options);
}

function numberFrom(value, fallback) {
  const parsed = Number.parseInt(value || "", 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function readOptions(env = process.env) {
  return {
    profile: readProfile(env),
    inbox: readInboxOptions(env, env.PUBLIC_WIFI_RECIPE_DIR || ""),
    captureDir: env.PUBLIC_WIFI_CAPTURE_DIR || "",
    recipeDir: env.PUBLIC_WIFI_RECIPE_DIR || "",
    verifyUrl: env.PUBLIC_WIFI_VERIFY_URL ?? DEFAULT_VERIFY_URL,
    route: readRoute(env),
    settleMs: numberFrom(env.PUBLIC_WIFI_SETTLE_MS, 3000),
    verifyTimeoutMs: numberFrom(env.PUBLIC_WIFI_VERIFY_TIMEOUT_MS, 10000),
    firstActionTimeoutMs: numberFrom(env.PUBLIC_WIFI_FIRST_ACTION_TIMEOUT_MS, 12000),
    quietMs: numberFrom(env.PUBLIC_WIFI_QUIET_MS, 1000),
    navigationTimeoutMs: numberFrom(env.PUBLIC_WIFI_NAVIGATION_TIMEOUT_MS, 20000),
    llmUrl: env.PUBLIC_WIFI_LLM_URL || "",
    llmModelPath: env.PUBLIC_WIFI_LLM_MODEL_PATH || "",
    llmModel: env.PUBLIC_WIFI_LLM_MODEL || "local",
    llamaServer: env.PUBLIC_WIFI_LLAMA_SERVER || "llama-server",
    llmStartTimeoutMs: numberFrom(env.PUBLIC_WIFI_LLM_START_TIMEOUT_MS, 60000),
    llmTimeoutMs: numberFrom(env.PUBLIC_WIFI_LLM_TIMEOUT_MS, 60000),
    cloud: readCloudOptions(env),
    maxAgentSteps: numberFrom(env.PUBLIC_WIFI_AGENT_MAX_STEPS, 8),
    handoffTimeoutMs: numberFrom(env.PUBLIC_WIFI_HANDOFF_TIMEOUT_MS, 180000),
    handoffHeadless: env.PUBLIC_WIFI_HANDOFF_HEADLESS === "1",
    notifyCommand: env.PUBLIC_WIFI_NOTIFY_COMMAND ?? "terminal-notifier",
    notifySender: env.PUBLIC_WIFI_NOTIFY_SENDER || "",
    clickUrlFile: env.PUBLIC_WIFI_CLICK_URL_FILE || "",
  };
}

function readMail(outcome) {
  return Boolean(outcome.trace?.some((step) => step.action === "read_inbox"));
}

function shownUrl(page, outcome) {
  if (!readMail(outcome)) return page.url();
  try {
    return new URL(page.url()).origin;
  } catch {
    return "";
  }
}

async function summarizePage(page, outcome) {
  if (!page) return {};
  return {
    title: await page.title().catch(() => ""),
    url: shownUrl(page, outcome),
    sample: (await page.locator("body").innerText({ timeout: 2000 }).catch(() => "")).slice(0, 500),
  };
}

function keepGoing(write) {
  try {
    write();
  } catch (error) {
    console.error(`recipe store write failed: ${error.message}`);
  }
}

function errorOutcome(error) {
  return {
    result: "error",
    reason: `Portal automation failed: ${String(error.message || error).split("\n")[0]}`,
    error: String(error.stack || error),
  };
}

async function tryRecipe(page, recipe, options, capture, store) {
  let replay;
  try {
    replay = await replayRecipe(page, recipe, { ...options, capture });
  } catch (error) {
    replay = { ...errorOutcome(error), result: "replay_failed" };
  }
  if (replay.result === "cleared") keepGoing(() => store.markSuccess(recipe));
  else if (replay.result !== "blocked") keepGoing(() => store.markFailure(recipe, replay.reason));
  return replay;
}

const AGENT_RETRIES = new Set(["no_action", "still_captive", "error"]);

function inboxEnabled(options) {
  return inboxConfigured(options.inbox);
}

function agentShouldTry(generic, options) {
  if (AGENT_RETRIES.has(generic.result)) return true;
  return generic.blocker === "email_signup" && inboxEnabled(options);
}

function lazyMailbox(options, identity) {
  if (!inboxEnabled(options)) return null;
  let lookup = null;
  return async () => {
    lookup ??= inboxForPortal(options.inbox, identity).catch(() => null);
    const inbox = await lookup;
    return inbox && createMailbox(options.inbox, inbox);
  };
}

async function tryAgent(page, url, options, capture, open) {
  let model;
  try {
    model = await open(options);
  } catch (error) {
    if (error instanceof ModelUnavailable) return { agent: "unavailable", agentReason: error.message };
    throw error;
  }
  const modelTag = { model: model.label, ...(model.route && { modelRoute: model.route }) };
  try {
    await gotoPortal(page, url, options);
    await scanUntilSettled(page, options.firstActionTimeoutMs, options.quietMs);
    return { ...(await runAgent(page, model, { ...options, capture })), agent: "ran", ...modelTag };
  } catch (error) {
    return { ...errorOutcome(error), agent: "failed", ...modelTag };
  } finally {
    model.stop();
  }
}

const FINAL_AGENT_RESULTS = new Set(["cleared", "clicked", "blocked"]);

function localSummary(local) {
  if (local.agent === "unavailable") return { localAgent: "unavailable", localReason: local.agentReason };
  return { localAgent: local.agent, localResult: local.result, localReason: local.reason };
}

async function tryModels(page, url, options, capture) {
  const local = await tryAgent(page, url, options, capture, openModel);
  if (FINAL_AGENT_RESULTS.has(local.result) || !options.cloud) return local;
  const cloud = await tryAgent(page, url, options, capture, openCloudModel);
  if (cloud.agent !== "unavailable") return { ...cloud, ...localSummary(local) };
  if (local.agent !== "unavailable") return { ...local, cloudAgent: "unavailable", cloudReason: cloud.agentReason };
  return { agent: "unavailable", agentReason: `${local.agentReason}; ${cloud.agentReason}` };
}

async function solvePortal(page, url, options, capture) {
  const store = createRecipeStore(options.recipeDir);
  const initialScan = await scanUntilSettled(page, options.firstActionTimeoutMs, options.quietMs);
  const identity = fingerprintFor(page.url(), initialScan);
  const recipe = store.load(identity.fingerprint);
  const tag = { fingerprint: identity.fingerprint };
  const withMail = { ...options, openMailbox: lazyMailbox(options, identity) };

  if (recipe) {
    const replay = await tryRecipe(page, recipe, withMail, capture, store);
    if (replay.result === "cleared" || replay.result === "blocked") return { ...replay, ...tag, recipe: "replayed", trace: recipe.steps };
    tag.replayResult = replay.result;
    tag.replayReason = replay.reason;
    await capture.snapshot(page, "replay-failed");
    if (options.verifyUrl && (await captiveCheckPasses(options.verifyUrl, options.route))) {
      const unconfirmed = recipe.steps.some((step) => step.action === "read_inbox");
      const reason = unconfirmed
        ? "Online after the saved recipe's email, but its confirmation mail never came; the portal may cut off."
        : "Portal cleared after the saved recipe.";
      return { result: "cleared", reason, ...tag, recipe: "replayed", trace: recipe.steps, ...(unconfirmed && { unconfirmed }) };
    }
    await gotoPortal(page, url, options);
  }

  const reloadedAfterReplay = Boolean(recipe);
  const generic = await runGenericClicker(page, {
    ...options,
    capture,
    firstActionTimeoutMs: reloadedAfterReplay ? options.firstActionTimeoutMs : 0,
  }).catch(errorOutcome);
  if (generic.result === "cleared") {
    keepGoing(() => store.record(identity, generic.trace, url));
    return { ...generic, ...tag, recipe: recipe ? "rerecorded" : "recorded" };
  }
  const unsolved = { ...generic, ...tag, recipe: recipe ? "replay_failed" : "none" };
  if (!agentShouldTry(generic, options)) return unsolved;

  const agent = await tryModels(page, url, withMail, capture);
  if (agent.agent === "unavailable") return { ...unsolved, ...agent };
  const genericTag = {
    genericResult: generic.result,
    genericReason: generic.reason,
    ...(generic.verifyReason && { genericVerifyReason: generic.verifyReason }),
    genericClicked: generic.clicked || [],
  };
  if (agent.result !== "cleared") return { ...agent, ...tag, ...genericTag, recipe: unsolved.recipe };
  if (agent.unconfirmed) return { ...agent, ...tag, ...genericTag, recipe: "not_recorded" };
  keepGoing(() => store.record(identity, agent.trace, url));
  return { ...agent, ...tag, ...genericTag, recipe: "agent_recorded" };
}

async function startRelay(route) {
  if (!route) return { relay: null, routeTag: {} };
  try {
    return { relay: await startWifiRelay(route), routeTag: { route: "wifi" } };
  } catch (error) {
    return { relay: null, routeTag: { route: "unrouted", routeError: error.message } };
  }
}

async function runPortal(url, baseOptions) {
  const capture = createCapture(baseOptions.captureDir);
  const { relay, routeTag } = await startRelay(baseOptions.route);
  const options = { ...baseOptions, proxyServer: relay?.server || "" };
  const browser = await chromium.launch({
    headless: true,
    args: ["--disable-blink-features=AutomationControlled", "--no-first-run", "--no-default-browser-check"],
    ...(relay && { proxy: { server: relay.server } }),
  });

  let page = null;
  let outcome;
  let handoff = null;
  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 900 },
      userAgent: USER_AGENT,
    });
    page = await context.newPage();
    await gotoPortal(page, url, options);
    await capture.snapshot(page, "initial");
    outcome = await solvePortal(page, url, options, capture);
    if (outcome.blocker === "bot_check" && options.handoffTimeoutMs > 0) {
      handoff = await handOffChallenge(page, { ...options, userAgent: USER_AGENT });
      if (handoff.state === "cleared") {
        page = handoff.page;
        outcome = { ...(await solvePortal(page, page.url(), options, capture)), handoff: "cleared" };
      } else if (handoff.state === "online") {
        outcome = { result: "cleared", reason: "The network came online while waiting on the bot check.", handoff: "online" };
      } else {
        outcome = { ...outcome, handoff: "timed_out", reason: "Portal shows a bot check and nobody clicked it in time." };
      }
    }
  } catch (error) {
    outcome = errorOutcome(error);
  }

  try {
    if (outcome.result !== "cleared") await capture.snapshot(page, "final");
    const result = await capture.writeResult({ ...outcome, ...routeTag, startUrl: url, ...(await summarizePage(page, outcome)) });
    return { exitCode: EXIT_CODES[result.result] ?? 1, result };
  } finally {
    if (handoff) await handoff.close();
    await browser.close();
    await relay?.close();
  }
}

module.exports = { runPortal, readOptions, EXIT_CODES, wi2ConsentUrl };
