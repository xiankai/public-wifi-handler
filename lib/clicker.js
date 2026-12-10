const { formShape } = require("./fingerprint");
const { scanPage } = require("./page-scan");
const { chooseAction, classifyBlocker, checkboxesToTick, planProfileFill, hasWorkToDo, isWaitingCandidate } = require("./decide");
const { chooseOption, profileChoices } = require("./profile");
const { resolveTarget } = require("./targets");
const { captiveCheckPasses, waitForOnline } = require("./verify");

const MESSAGES = {
  cleared: "Portal cleared.",
  clicked: "Clicked through the portal.",
  still_captive: "Clicked through the portal, but the network is still blocked.",
  no_action: "Found no button to press on this portal.",
  still_disabled: "The connect button stayed disabled after filling in the form.",
};

class StepError extends Error {}

async function performStep(page, step, profile) {
  const locator = await resolveTarget(page, step.target);
  if (!locator) throw new StepError(`could not find ${step.action} target ${JSON.stringify(step.target)}`);

  if (step.action === "select") {
    const options = await locator.evaluate((el) =>
      Array.from(el.options).map((option) => ({ value: option.value, text: option.textContent.trim() })),
    );
    const option = chooseOption(options, profileChoices(profile, step.profile));
    if (!option) throw new StepError(`no ${step.profile} option in ${JSON.stringify(step.target)}`);
    await locator.selectOption(option.value, { timeout: 3000 });
    return;
  }
  if (step.action === "fill") {
    await locator.fill(profile[step.profile], { timeout: 3000 });
    return;
  }
  if (step.action === "check") {
    await locator.check({ timeout: 3000 }).catch(() => locator.check({ timeout: 3000, force: true }));
    return;
  }
  if (step.action === "click") {
    await locator.click({ timeout: 10000 });
    return;
  }
  throw new StepError(`unknown step action ${step.action}`);
}

async function settle(page, settleMs) {
  await page.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(settleMs);
}

async function scanUntilActionable(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let scan = null;
  for (;;) {
    scan = await scanPage(page).catch(() => scan);
    if (scan && hasWorkToDo(scan)) return scan;
    if (Date.now() >= deadline) return scan;
    await page.waitForTimeout(250).catch(() => {});
  }
}

function sameShape(a, b) {
  return Boolean(a && b) && formShape(a).join("\n") === formShape(b).join("\n");
}

async function scanUntilSettled(page, timeoutMs, quietMs) {
  const deadline = Date.now() + timeoutMs;
  let scan = await scanUntilActionable(page, timeoutMs);
  while (scan && hasWorkToDo(scan) && Date.now() < deadline) {
    await page.waitForTimeout(Math.min(quietMs, Math.max(0, deadline - Date.now()))).catch(() => {});
    const next = await scanPage(page).catch(() => null);
    if (!next) continue;
    if (sameShape(scan, next)) return next;
    scan = next;
  }
  return scan;
}

async function scanForAction(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const scan = await scanPage(page).catch(() => null);
    const action = scan && chooseAction(scan.actions);
    if (action || Date.now() >= deadline) return action || null;
    await page.waitForTimeout(250).catch(() => {});
  }
}

async function runGenericClicker(page, options) {
  const { profile, capture, verifyUrl, route, settleMs, verifyTimeoutMs, firstActionTimeoutMs, maxClicks = 4 } = options;
  const trace = [];
  const clicked = [];

  for (let attempt = 0; attempt < maxClicks; attempt += 1) {
    const scan = await scanUntilActionable(page, attempt === 0 ? firstActionTimeoutMs : 4000);
    if (!scan) break;

    const blocker = classifyBlocker(scan);
    if (blocker) return { result: "blocked", blocker: blocker.reason, reason: blocker.message, trace, clicked };

    const preparation = [
      ...planProfileFill(scan, profile),
      ...checkboxesToTick(scan.checkboxes).map((box) => ({ action: "check", target: box.target, label: box.label })),
    ];
    for (const step of preparation) {
      await performStep(page, step, profile);
      trace.push(step);
    }

    const action = preparation.length > 0 ? await scanForAction(page, 4000) : chooseAction(scan.actions);
    if (!action) {
      if (clicked.length === 0 && scan.actions.some(isWaitingCandidate)) {
        return { result: "no_action", reason: MESSAGES.still_disabled, trace, clicked };
      }
      break;
    }

    await capture.snapshot(page, `before-click-${attempt + 1}`);
    const click = { action: "click", target: action.target, label: action.label };
    await performStep(page, click, profile);
    trace.push(click);
    clicked.push(action.label);
    await settle(page, settleMs);
    await capture.snapshot(page, `after-click-${attempt + 1}`);

    if (verifyUrl && (await captiveCheckPasses(verifyUrl, route))) break;
  }

  if (clicked.length === 0) return { result: "no_action", reason: MESSAGES.no_action, trace, clicked };
  if (!verifyUrl) return { result: "clicked", reason: MESSAGES.clicked, trace, clicked };
  const check = await waitForOnline(verifyUrl, verifyTimeoutMs, { route });
  if (check.ok) return { result: "cleared", reason: MESSAGES.cleared, trace, clicked };
  return { result: "still_captive", reason: MESSAGES.still_captive, verifyReason: check.reason, trace, clicked };
}

module.exports = { runGenericClicker, scanUntilActionable, scanUntilSettled, performStep, settle, StepError };
