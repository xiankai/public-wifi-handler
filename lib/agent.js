const { scanPage } = require("./page-scan");
const { classifyBlocker, isUsableAction, isOptOutCheckbox } = require("./decide");
const { chooseOption, profileChoices } = require("./profile");
const { performStep, settle } = require("./clicker");
const { askForToolCall } = require("./llm");
const { captiveCheckPasses, waitForOnline } = require("./verify");

const PROFILE_FIELDS = ["birthYear", "gender"];

const SYSTEM_PROMPT = [
  "You get a laptop through a public Wi-Fi captive portal so it can reach the internet.",
  "Each turn you see the page text and a numbered list of its controls. Call exactly one tool.",
  "Prefer the free option. Never choose a paid plan, a purchase, a social-media sign-in or a cancel/decline button.",
  "Tick only checkboxes that accept terms of use; never newsletters or marketing.",
  "Fill and select only from the profile fields you are offered (birthYear, gender). You cannot type free text.",
  "Call give_up if the page needs anything else: an email, a password, a phone number, a room number, payment.",
].join(" ");

const refArg = { ref: { type: "string", description: "The control's ref, e.g. a2" } };
const fieldArg = (fields) => ({ field: { type: "string", enum: fields, description: "Which profile field to use" } });

const TOOLS = [
  ["click", "Press a button or link.", refArg, ["ref"]],
  ["check", "Tick a terms-of-use checkbox.", refArg, ["ref"]],
  ["select", "Choose the profile's answer in a dropdown.", { ...refArg, ...fieldArg(PROFILE_FIELDS) }, ["ref", "field"]],
  ["fill", "Type the profile's birth year into a text box.", { ...refArg, ...fieldArg(["birthYear"]) }, ["ref", "field"]],
  ["give_up", "Stop: the portal needs something you cannot give.", { reason: { type: "string" } }, ["reason"]],
].map(([name, description, properties, required]) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
}));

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
    if (call.args.field !== "birthYear") return refuse("only birthYear can be typed");
    return { step: { action: "fill", target: item.target, profile: "birthYear" } };
  }
  return refuse("unknown tool");
}

async function runAgent(page, model, options) {
  const { profile, capture, verifyUrl, settleMs, verifyTimeoutMs, maxAgentSteps, llmModel, llmTimeoutMs } = options;
  const trace = [];
  const clicked = [];
  const history = [];
  const outcome = (result, reason, extra = {}) => ({ result, reason, trace, clicked, agentSteps: history.length, history, ...extra });

  for (let turn = 0; turn < maxAgentSteps; turn += 1) {
    const scan = await scanPage(page).catch(() => null);
    if (!scan) return outcome("error", "Could not read the portal page.");
    const blocker = classifyBlocker(scan.inputs);
    if (blocker) return outcome("blocked", blocker.message, { blocker: blocker.reason });

    const { controls, listing } = controlsOf(scan);
    const call = await askForToolCall(model.baseUrl, {
      model: llmModel,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userMessage(scan, page, listing, history) },
      ],
      tools: TOOLS,
      timeoutMs: llmTimeoutMs,
    });

    if (call.name === "give_up") {
      history.push(`gave up: ${call.args.reason || ""}`);
      return outcome("no_action", `The local model gave up: ${call.args.reason || "no reason given"}`);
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
    if (step.action !== "click") continue;

    clicked.push(step.label);
    await settle(page, settleMs);
    if (verifyUrl && (await captiveCheckPasses(verifyUrl))) break;
  }

  if (clicked.length === 0) return outcome("no_action", "The local model found nothing to press.");
  if (!verifyUrl) return outcome("clicked", "The local model clicked through the portal.");
  const online = await waitForOnline(verifyUrl, verifyTimeoutMs);
  return online
    ? outcome("cleared", "The local model cleared the portal.")
    : outcome("still_captive", "The local model clicked through, but the network is still blocked.");
}

module.exports = { runAgent, controlsOf, stepFor, TOOLS };
