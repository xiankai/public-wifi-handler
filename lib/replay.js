const { scanPage } = require("./page-scan");
const { classifyBlocker } = require("./decide");
const { resolveTarget } = require("./targets");
const { performStep, settle, StepError } = require("./clicker");
const { waitForOnline } = require("./verify");
const { runMailStep } = require("./mail-step");

const EMAIL_STOP = { result: "blocked", blocker: "email_signup", reason: "Portal asks for an email address and no inbox alias is available; stopped." };

function needsEmail(recipe) {
  return recipe.steps.some((step) => step.profile === "email" || step.action === "read_inbox");
}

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
  const { capture, settleMs, verifyUrl, route, verifyTimeoutMs, stepTimeoutMs = 8000, openMailbox } = options;
  const profile = { ...options.profile };
  const clicked = [];
  const mailbox = needsEmail(recipe) && openMailbox ? await openMailbox() : null;
  if (needsEmail(recipe) && !mailbox) return { ...EMAIL_STOP, clicked };
  if (mailbox) profile.email = mailbox.address;

  for (const [index, step] of recipe.steps.entries()) {
    const scan = await scanPage(page).catch(() => null);
    const blocker = scan && classifyBlocker(scan, { allowEmail: Boolean(mailbox) });
    if (blocker) return { result: "blocked", blocker: blocker.reason, reason: blocker.message, clicked };

    if (step.action === "read_inbox") {
      const mail = await runMailStep(page, mailbox, profile, options);
      if (mail.blocker) return { result: "blocked", blocker: mail.blocker.reason, reason: mail.blocker.message, clicked };
      if (!mail.done) throw new StepError(mail.note);
      continue;
    }

    await waitForTarget(page, step.target, stepTimeoutMs);
    if (step.action === "click") await capture.snapshot(page, `replay-before-click-${index + 1}`);
    await performStep(page, step, profile);
    if (step.profile === "email") mailbox.noteSubmitted();
    if (step.action === "click") {
      clicked.push(step.label || "");
      await settle(page, settleMs);
    }
  }

  if (!verifyUrl) return { result: "clicked", reason: "Replayed the saved recipe.", clicked };
  if ((await waitForOnline(verifyUrl, verifyTimeoutMs, { route })).ok) return { result: "cleared", reason: "Portal cleared with the saved recipe.", clicked };
  return { result: "still_captive", reason: "Replayed the saved recipe, but the network is still blocked.", clicked };
}

module.exports = { replayRecipe };
