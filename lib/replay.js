const { scanPage } = require("./page-scan");
const { classifyBlocker } = require("./decide");
const { resolveTarget } = require("./targets");
const { performStep, settle, StepError } = require("./clicker");
const { waitForOnline } = require("./verify");

async function waitForTarget(page, target, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const locator = await resolveTarget(page, target);
    if (locator && (await locator.isVisible().catch(() => false))) return;
    if (locator && target.tag === "input" && (await locator.count().catch(() => 0)) > 0) return;
    if (Date.now() >= deadline) throw new StepError(`recipe target not found: ${JSON.stringify(target)}`);
    await page.waitForTimeout(250).catch(() => {});
  }
}

async function replayRecipe(page, recipe, options) {
  const { profile, capture, settleMs, verifyUrl, verifyTimeoutMs, stepTimeoutMs = 8000 } = options;
  const clicked = [];

  for (const [index, step] of recipe.steps.entries()) {
    const scan = await scanPage(page).catch(() => null);
    const blocker = scan && classifyBlocker(scan.inputs);
    if (blocker) return { result: "blocked", blocker: blocker.reason, reason: blocker.message, clicked };

    await waitForTarget(page, step.target, stepTimeoutMs);
    if (step.action === "click") await capture.snapshot(page, `replay-before-click-${index + 1}`);
    await performStep(page, step, profile);
    if (step.action === "click") {
      clicked.push(step.label || "");
      await settle(page, settleMs);
    }
  }

  if (!verifyUrl) return { result: "clicked", reason: "Replayed the saved recipe.", clicked };
  if (await waitForOnline(verifyUrl, verifyTimeoutMs)) return { result: "cleared", reason: "Portal cleared with the saved recipe.", clicked };
  return { result: "still_captive", reason: "Replayed the saved recipe, but the network is still blocked.", clicked };
}

module.exports = { replayRecipe };
