const test = require("node:test");
const assert = require("node:assert/strict");
const { chooseAction, classifyBlocker, checkboxesToTick, planProfileFill, hasWorkToDo } = require("../lib/decide");

const action = (label, extra = {}) => ({ label, visible: true, disabled: false, target: { tag: "button", text: label }, ...extra });
const input = (extra) => ({ type: "text", autocomplete: "", descriptor: "", hasValue: false, target: { tag: "input" }, ...extra });

test("chooseAction skips refusal and paid buttons", () => {
  assert.equal(chooseAction([action("同意しない"), action("同意して接続")]).label, "同意して接続");
  assert.equal(chooseAction([action("Cancel"), action("Buy premium"), action("Connect")]).label, "Connect");
  assert.equal(chooseAction([action("Login with LINE"), action("Log in with Facebook")]), null);
});

test("chooseAction prefers accept over generic next", () => {
  assert.equal(chooseAction([action("Next"), action("Accept")]).label, "Accept");
  assert.equal(chooseAction([action("Connect"), action("Continue to proceed")]).label, "Continue to proceed");
});

test("chooseAction keeps the Wi2 button ids ahead of label matching", () => {
  assert.equal(chooseAction([action("Next"), action("同意", { target: { tag: "a", id: "button_accept" } })]).target.id, "button_accept");
});

test("hasWorkToDo counts a disabled connect button or a terms box as work", () => {
  const scan = (extra) => ({ actions: [], inputs: [], checkboxes: [], ...extra });
  assert.equal(hasWorkToDo(scan({ actions: [action("Connect", { disabled: true })] })), true);
  assert.equal(hasWorkToDo(scan({ checkboxes: [{ label: "I agree to the terms", required: false }] })), true);
  assert.equal(hasWorkToDo(scan({ actions: [action("Cancel", { disabled: true })] })), false);
  assert.equal(hasWorkToDo(scan({})), false);
});

test("chooseAction ignores hidden and disabled buttons", () => {
  assert.equal(chooseAction([action("Connect", { visible: false }), action("Accept", { disabled: true })]), null);
});

test("classifyBlocker stops on payment, password, phone and email fields and on bot checks", () => {
  assert.equal(classifyBlocker({ inputs: [input({ autocomplete: "cc-number" })] }).reason, "payment");
  assert.equal(classifyBlocker({ inputs: [input({ descriptor: "カード番号" })] }).reason, "payment");
  assert.equal(classifyBlocker({ inputs: [input({ type: "password" })] }).reason, "credentials");
  assert.equal(classifyBlocker({ inputs: [input({ type: "tel" })] }).reason, "phone_verification");
  assert.equal(classifyBlocker({ inputs: [input({ type: "email" })] }).reason, "email_signup");
  assert.equal(classifyBlocker({ inputs: [input({ descriptor: "メールアドレス" })] }).reason, "email_signup");
  assert.equal(classifyBlocker({ inputs: [input({ descriptor: "birth year" })] }), null);
  assert.equal(classifyBlocker({ inputs: [], challenge: "widget" }).reason, "bot_check");
});

test("checkboxesToTick ticks terms and required boxes but not marketing opt-ins", () => {
  const boxes = [
    { label: "I agree to the Terms of Use", required: false },
    { label: "", required: true },
    { label: "Send me the newsletter", required: false },
    { label: "メルマガを受け取る", required: true },
    { label: "Remember me", required: false },
  ];
  assert.deepEqual(
    checkboxesToTick(boxes).map((box) => box.label),
    ["I agree to the Terms of Use", ""],
  );
});

test("planProfileFill picks birth year and gender selects from the profile", () => {
  const scan = {
    bodyText: "生年 性別",
    inputs: [],
    selects: [
      { target: { tag: "select", name: "birth" }, selected: "", options: [{ value: "1990", text: "1990年" }] },
      { target: { tag: "select", name: "gender" }, selected: "", options: [{ value: "f", text: "女性" }, { value: "m", text: "男性" }] },
    ],
  };
  const steps = planProfileFill(scan, { birthYear: "1990", gender: "Male" });
  assert.deepEqual(
    steps.map((step) => [step.action, step.target.name, step.profile, step.option]),
    [
      ["select", "birth", "birthYear", "1990年"],
      ["select", "gender", "gender", "男性"],
    ],
  );
});

test("planProfileFill does nothing on pages without demographic wording", () => {
  const scan = { bodyText: "Choose a language", inputs: [], selects: [{ target: {}, selected: "", options: [{ value: "1990", text: "1990" }] }] };
  assert.deepEqual(planProfileFill(scan, { birthYear: "1990", gender: "Male" }), []);
});
