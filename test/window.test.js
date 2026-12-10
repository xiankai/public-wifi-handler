const test = require("node:test");
const assert = require("node:assert/strict");
const { chooseWindowStep, stepLine } = require("../lib/window");

const button = (index, label, extra = {}) => ({ index, role: "AXButton", label, enabled: true, ...extra });
const page = (controls, bodyText = "") => ({ bodyText, controls });

test("picks the Fibergate Start Service button in English and Japanese", () => {
  assert.deepEqual(chooseWindowStep(page([button(0, "Start Service")])), { action: "click", index: 0, label: "Start Service" });
  assert.deepEqual(chooseWindowStep(page([button(3, "インターネットに接続")])), { action: "click", index: 3, label: "インターネットに接続" });
});

test("ticks a terms box before pressing, and leaves a newsletter box alone", () => {
  const controls = [
    { index: 0, role: "AXCheckBox", label: "Send me the newsletter", checked: false },
    { index: 1, role: "AXCheckBox", label: "I agree to the terms of use", checked: false },
    button(2, "Connect"),
  ];
  assert.deepEqual(chooseWindowStep(page(controls)), { action: "check", index: 1, label: "I agree to the terms of use" });
  controls[1].checked = true;
  assert.deepEqual(chooseWindowStep(page(controls)), { action: "click", index: 2, label: "Connect" });
});

test("skips cancel, paid and social buttons, and disabled ones", () => {
  const controls = [button(0, "Cancel"), button(1, "Buy premium"), button(2, "Sign in with Google"), button(3, "Accept", { enabled: false })];
  assert.equal(chooseWindowStep(page(controls)).action, "none");
});

test("stops on password, phone and card fields and on bot checks", () => {
  const field = (type, placeholder = "") => ({ index: 0, role: "AXTextField", label: "", type, placeholder });
  assert.equal(chooseWindowStep(page([field("password"), button(1, "Connect")])).action, "blocked");
  assert.equal(chooseWindowStep(page([field("tel"), button(1, "Connect")])).action, "blocked");
  assert.equal(chooseWindowStep(page([field("text", "Card number"), button(1, "Connect")])).action, "blocked");
  assert.equal(chooseWindowStep(page([button(0, "Connect")], "Verify you are human")).action, "blocked");
});

test("refuses any empty text field, even one with no telling label, since it cannot type", () => {
  const unlabelled = { index: 0, role: "AXTextField", label: "", type: "text", placeholder: "", hasValue: false };
  assert.equal(chooseWindowStep(page([unlabelled, button(1, "Connect")])).action, "blocked");
  assert.equal(chooseWindowStep(page([{ ...unlabelled, hasValue: true }, button(1, "Connect")])).action, "click");
});

test("leaves demographic dropdowns to the tuned flows", () => {
  const controls = [{ index: 0, role: "AXPopUpButton", label: "生年" }, button(1, "同意して接続")];
  assert.equal(chooseWindowStep(page(controls, "生年と性別を選択してください")).action, "none");
});

test("stepLine prints one tab-separated line", () => {
  assert.equal(stepLine({ action: "click", index: 2, label: "Start Service" }), "click\t2\tStart Service");
  assert.equal(stepLine({ action: "none", reason: "Found\tnothing" }), "none\t\tFound nothing");
});
