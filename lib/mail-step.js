const { settle } = require("./clicker");

const UNCLEAR = { reason: "mail_unclear", message: "The portal's mail has no single confirmation link or code; stopped." };

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

async function runMailStep(page, mailbox, profile, options) {
  const mail = await mailbox.read(hostOf(page.url()));
  if (mail.kind === "unclear") return { blocker: UNCLEAR, note: "read_inbox: the mail was unclear" };
  if (mail.kind === "none") return { note: "read_inbox: no mail arrived" };
  if (mail.kind === "unreachable") return { note: "read_inbox: could not reach the inbox from this network" };
  if (mail.kind === "code") {
    profile.code = mail.code;
    return { done: true, note: "read_inbox: the mail has a code; fill it with field code" };
  }
  try {
    await page.goto(mail.link, { waitUntil: "domcontentloaded", timeout: options.navigationTimeoutMs || 20000 });
  } catch {
    return { note: "read_inbox: could not open the confirmation link" };
  }
  await settle(page, options.settleMs);
  return { done: true, note: "read_inbox: opened the confirmation link from the mail" };
}

module.exports = { runMailStep };
