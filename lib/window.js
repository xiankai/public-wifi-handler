const { CHALLENGE_TEXT, DEMOGRAPHIC_PAGE, chooseAction, classifyBlocker, checkboxesToTick } = require("./decide");

const ACTION_ROLES = new Set(["AXButton", "AXLink"]);
const INPUT_ROLES = new Set(["AXTextField", "AXTextArea", "AXComboBox"]);

function windowScan(page) {
  const controls = Array.isArray(page.controls) ? page.controls : [];
  const bodyText = String(page.bodyText || "");
  return {
    bodyText,
    challenge: CHALLENGE_TEXT.test(bodyText) ? "interstitial" : "",
    actions: controls
      .filter((control) => ACTION_ROLES.has(control.role))
      .map((control) => ({
        index: control.index,
        label: control.label || "",
        visible: true,
        disabled: control.enabled === false,
        target: { tag: control.role === "AXLink" ? "a" : "button", id: control.id || "", text: control.label || "" },
      })),
    checkboxes: controls
      .filter((control) => control.role === "AXCheckBox" && !control.checked && control.enabled !== false)
      .map((control) => ({ index: control.index, label: control.label || "", required: false })),
    inputs: controls
      .filter((control) => INPUT_ROLES.has(control.role))
      .map((control) => ({
        type: control.type || "text",
        autocomplete: "",
        hasValue: Boolean(control.hasValue),
        descriptor: [control.id, control.placeholder, control.label].filter(Boolean).join(" ").toLowerCase(),
      })),
    selects: controls.filter((control) => control.role === "AXPopUpButton"),
  };
}

function chooseWindowStep(page) {
  const scan = windowScan(page);
  const blocker = classifyBlocker(scan);
  if (blocker) return { action: "blocked", reason: blocker.message };
  if (scan.inputs.some((input) => !input.hasValue)) {
    return { action: "blocked", reason: "The sign-in window wants something typed in; finish it there." };
  }
  if (scan.selects.length > 0 && DEMOGRAPHIC_PAGE.test(scan.bodyText)) {
    return { action: "none", reason: "The page wants dropdowns filled in, which the window press does not do." };
  }
  const [box] = checkboxesToTick(scan.checkboxes);
  if (box) return { action: "check", index: box.index, label: box.label };
  const action = chooseAction(scan.actions);
  if (action) return { action: "click", index: action.index, label: action.label };
  return { action: "none", reason: "Found no button to press in the sign-in window." };
}

function stepLine(step) {
  const clean = (text) => String(text ?? "").replace(/[\t\n\r]+/g, " ");
  return [step.action, step.index ?? "", clean(step.label ?? step.reason)].join("\t");
}

module.exports = { windowScan, chooseWindowStep, stepLine };
