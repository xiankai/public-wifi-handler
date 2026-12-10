const { scanPage } = require("./page-scan");
const { classifyBlocker, isUsableAction, isOptOutCheckbox, isEmailInput } = require("./decide");
const { chooseOption, profileChoices } = require("./profile");
const { performStep, settle } = require("./clicker");
const { askForToolCall } = require("./llm");
const { captiveCheckPasses, waitForOnline } = require("./verify");
const { runMailStep } = require("./mail-step");

const PROFILE_FIELDS = ["birthYear", "gender"];

const BASE_PROMPT = [
  "You get a laptop through a public Wi-Fi captive portal so it can reach the internet.",
  "Each turn you see the page text and a numbered list of its controls. Call exactly one tool.",
  "Prefer the free option. Never choose a paid plan, a purchase, a social-media sign-in or a cancel/decline button.",
  "Tick only checkboxes that accept terms of use; never newsletters or marketing.",
];

function systemPrompt(fields, hasInbox) {
  return [
    ...BASE_PROMPT,
    `Fill and select only from the profile fields you are offered (${fields.join(", ")}). You cannot type free text.`,
    hasInbox
      ? "After you submit the email address, call read_inbox: the helper waits for the portal's mail and opens its confirmation link or gives you its code."
      : "",
    `Call give_up if the page needs anything else: ${hasInbox ? "" : "an email, "}a password, a phone number, a room number, payment.`,
  ]
    .filter(Boolean)
    .join(" ");
}

const refArg = { ref: { type: "string", description: "The control's ref, e.g. a2" } };
const fieldArg = (fields) => ({ field: { type: "string", enum: fields, description: "Which profile field to use" } });

function fillableFields(profile) {
  return ["birthYear", "email", "code"].filter((field) => profile[field]);
}

function toolsFor(profile, hasInbox) {
  const fields = fillableFields(profile);
  return [
    ["click", "Press a button or link.", refArg, ["ref"]],
    ["check", "Tick a terms-of-use checkbox.", refArg, ["ref"]],
    ["select", "Choose the profile's answer in a dropdown.", { ...refArg, ...fieldArg(PROFILE_FIELDS) }, ["ref", "field"]],
    ["fill", `Type a profile field (${fields.join(", ")}) into a text box.`, { ...refArg, ...fieldArg(fields) }, ["ref", "field"]],
    hasInbox && ["read_inbox", "Wait for the portal's confirmation mail after submitting the email address.", {}, []],
    ["give_up", "Stop: the portal needs something you cannot give.", { reason: { type: "string" } }, ["reason"]],
  ]
    .filter(Boolean)
    .map(([name, description, properties, required]) => ({
      type: "function",
      function: { name, description, parameters: { type: "object", properties, required } },
    }));
}

function controlsOf(scan) {
  const controls = new Map();
  const lines = [];
  const add = (prefix, items, describe) =>
    items.forEach((item, index) => {
      const ref = `${prefix}${index + 1}`;
      controls.set(ref, { kind: prefix, item });
      lines.push(`${ref}: ${describe(item)}`);
    });
  add(
    "a",
    scan.actions.filter((action) => action.visible),
    (action) => `${action.target.tag} "${action.label || "(no label)"}"${action.disabled ? " (disabled)" : ""}`,
  );
  add("c", scan.checkboxes, (box) => `checkbox "${box.label}"${box.required ? " (required)" : ""}`);
  add("s", scan.selects, (select) => `dropdown "${select.label}" options: ${select.options.map((option) => option.text).slice(0, 12).join(" | ")}`);
  add("i", scan.inputs, (input) => `text box (${input.type}) "${input.descriptor.trim()}"${input.hasValue ? " (filled)" : ""}`);
  return { controls, listing: lines.join("\n") };
}

function userMessage(scan, page, listing, history) {
  return [
    `Page: ${scan.title} (${page.url()})`,
    `Text: ${scan.bodyText.slice(0, 1500)}`,
    `Controls:\n${listing || "(none)"}`,
    history.length > 0 ? `Done so far:\n${history.join("\n")}` : "Nothing done yet.",
  ].join("\n\n");
}

function stepFor(call, controls, profile) {
  const control = controls.get(String(call.args.ref || ""));
  const refuse = (why) => ({ refused: `${call.name} ${call.args.ref || ""}: ${why}` });
  if (!control) return refuse("no such control");
  const { kind, item } = control;
  if (call.name === "click" && kind === "c") return stepFor({ ...call, name: "check" }, controls, profile);

  if (call.name === "click") {
    if (kind !== "a") return refuse("not a button");
    if (!isUsableAction(item)) return refuse(`"${item.label}" is disabled, unlabelled or not allowed`);
    return { step: { action: "click", target: item.target, label: item.label } };
  }
  if (call.name === "check") {
    if (kind !== "c") return refuse("not a checkbox");
    if (isOptOutCheckbox(item)) return refuse(`"${item.label}" looks like a marketing opt-in`);
    return { step: { action: "check", target: item.target, label: item.label } };
  }
  if (call.name === "select") {
    if (kind !== "s") return refuse("not a dropdown");
    if (!PROFILE_FIELDS.includes(call.args.field)) return refuse("unknown profile field");
    if (!chooseOption(item.options, profileChoices(profile, call.args.field))) return refuse(`no ${call.args.field} option in it`);
    return { step: { action: "select", target: item.target, profile: call.args.field } };
  }
  if (call.name === "fill") {
    if (kind !== "i") return refuse("not a text box");
    const field = call.args.field;
    if (!fillableFields(profile).includes(field)) return refuse(`${field || "that"} is not a profile field you have`);
    if (field === "email" && !isEmailInput(item)) return refuse("that is not an email box");
    return { step: { action: "fill", target: item.target, profile: field } };
  }
  return refuse("unknown tool");
}

function submittedEmailUnconfirmed(trace) {
  return trace.some((step) => step.profile === "email") && !trace.some((step) => step.action === "read_inbox");
}

async function runAgent(page, model, options) {
  const { capture, verifyUrl, route, settleMs, verifyTimeoutMs, maxAgentSteps, llmModel, llmTimeoutMs, openMailbox } = options;
  const profile = { ...options.profile };
  const trace = [];
  const clicked = [];
  const history = [];
  let mailbox = null;
  let online = false;
  const outcome = (result, reason, extra = {}) => ({ result, reason, trace, clicked, agentSteps: history.length, history, ...extra });

  async function readInbox() {
    const mail = await runMailStep(page, mailbox, profile, options);
    history.push(mail.note);
    if (mail.done) trace.push({ action: "read_inbox" });
    return mail;
  }

  for (let turn = 0; turn < maxAgentSteps; turn += 1) {
    const scan = await scanPage(page).catch(() => null);
    if (!scan) return outcome("error", "Could not read the portal page.");
    let blocker = classifyBlocker(scan, { allowEmail: Boolean(mailbox) });
    if (blocker?.reason === "email_signup" && openMailbox) {
      mailbox = await openMailbox();
      if (mailbox) profile.email = mailbox.address;
      blocker = classifyBlocker(scan, { allowEmail: Boolean(mailbox) });
    }
    if (blocker) return outcome("blocked", blocker.message, { blocker: blocker.reason });

    const { controls, listing } = controlsOf(scan);
    const call = await askForToolCall(model.baseUrl, {
      model: llmModel,
      messages: [
        { role: "system", content: systemPrompt(fillableFields(profile), Boolean(mailbox)) },
        { role: "user", content: userMessage(scan, page, listing, history) },
      ],
      tools: toolsFor(profile, Boolean(mailbox)),
      timeoutMs: llmTimeoutMs,
    });

    if (call.name === "give_up") {
      history.push(`gave up: ${call.args.reason || ""}`);
      return outcome("no_action", `The local model gave up: ${call.args.reason || "no reason given"}`);
    }
    if (call.name === "read_inbox") {
      if (!mailbox) {
        history.push("refused read_inbox: no email was asked for");
        continue;
      }
      const mail = await readInbox();
      if (mail.blocker) return outcome("blocked", mail.blocker.message, { blocker: mail.blocker.reason });
      if (mail.done && verifyUrl && (await captiveCheckPasses(verifyUrl, route))) {
        online = true;
        break;
      }
      continue;
    }
    const { step, refused } = stepFor(call, controls, profile);
    if (refused) {
      history.push(`refused ${refused}`);
      continue;
    }

    if (step.action === "click") await capture.snapshot(page, `agent-before-click-${turn + 1}`);
    try {
      await performStep(page, step, profile);
    } catch (error) {
      history.push(`failed ${step.action} ${call.args.ref}: ${String(error.message).split("\n")[0]}`);
      continue;
    }
    trace.push(step);
    history.push(`${step.action} ${call.args.ref} "${step.label || step.profile}"`);
    if (step.profile === "email") mailbox.noteSubmitted();
    if (step.action !== "click") continue;

    clicked.push(step.label);
    await settle(page, settleMs);
    if (!verifyUrl || !(await captiveCheckPasses(verifyUrl, route))) continue;
    if (mailbox?.pending) {
      const mail = await readInbox();
      if (mail.blocker) return outcome("blocked", mail.blocker.message, { blocker: mail.blocker.reason });
    }
    online = true;
    break;
  }

  if (clicked.length === 0) return outcome("no_action", "The local model found nothing to press.");
  if (!verifyUrl) return outcome("clicked", "The local model clicked through the portal.");
  if (mailbox?.pending) return outcome("still_captive", "The local model submitted the email but never read the confirmation mail.");
  if (!online && !(await waitForOnline(verifyUrl, verifyTimeoutMs, { route })).ok) {
    return outcome("still_captive", "The local model clicked through, but the network is still blocked.");
  }
  if (submittedEmailUnconfirmed(trace)) {
    return outcome("cleared", "Online after the email, but no confirmation mail came in time; not saved as a recipe, and the portal may cut off.", { unconfirmed: true });
  }
  return outcome("cleared", "The local model cleared the portal.");
}

module.exports = { runAgent, controlsOf, stepFor, toolsFor, systemPrompt };
