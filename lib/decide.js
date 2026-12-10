const { chooseOption, profileChoices } = require("./profile");

const ACTION_PRIORITY = [
  /continue to proceed/i,
  /connect to the internet|インターネットに接続|インターネットを利用/i,
  /\b(accept|agree)\b|同意(する|して|します)|承諾/i,
  /\bconnect\b|接続/i,
  /利用開始|利用する|\bstart\b|はじめる|始める/i,
  /\b(next|continue|proceed)\b|次へ|進む/i,
];

const ACTION_DENY =
  /cancel|decline|disagree|do not|don't|reject|\bback\b|\bclose\b|戻る|キャンセル|同意しない|拒否|閉じる|disconnect|切断|有料|購入|課金|プレミアム|[¥￥]\s*\d|\d\s*円|purchase|\bbuy\b|premium|\bpaid\b|subscribe|\bpay\b|log ?in with|sign ?in with|facebook|twitter|google|\bline\b|apple id|\bx\b/i;

const BLOCKERS = [
  {
    reason: "payment",
    message: "Portal asks for payment details; stopped.",
    matches: (input) =>
      input.autocomplete.startsWith("cc-") ||
      /card ?(number|no)|cardnumber|cc-?num|\bcvc\b|\bcvv\b|security code|expir|カード番号|セキュリティコード|有効期限|クレジット/.test(input.descriptor),
  },
  {
    reason: "credentials",
    message: "Portal asks for a password; stopped.",
    matches: (input) => input.type === "password",
  },
  {
    reason: "phone_verification",
    message: "Portal asks for a phone number or SMS code; stopped.",
    matches: (input) => input.type === "tel" || /phone|mobile|\btel\b|\bsms\b|電話|携帯|認証コード/.test(input.descriptor),
  },
  {
    reason: "email_signup",
    message: "Portal asks for an email address; stopped.",
    matches: isEmailInput,
  },
];

function isEmailInput(input) {
  return input.type === "email" || /e-?mail|メール/.test(input.descriptor);
}

const CHECKBOX_ALLOW = /agree|accept|terms|consent|policy|conditions|同意|規約|承諾|利用条件|確認しました/i;
const CHECKBOX_DENY = /newsletter|mail ?magazine|marketing|promotion|offers|メルマガ|メールマガジン|配信|広告|キャンペーン/i;

const BIRTH_YEAR_HINTS = ["birth", "year", "生年", "誕生"];
const DEMOGRAPHIC_PAGE = /birth|gender|\bsex\b|性別|生年|年齢|USEN Free Wi-Fi|USEN CORPORATION|TULLY/i;

const KNOWN_BUTTON_IDS = ["button_accept", "button_connect"];

function isUsableAction(action) {
  return action.visible && !action.disabled && Boolean(action.label) && !ACTION_DENY.test(action.label);
}

function isCandidateAction(action) {
  return (
    isUsableAction(action) &&
    (KNOWN_BUTTON_IDS.includes(action.target.id) || ACTION_PRIORITY.some((pattern) => pattern.test(action.label)))
  );
}

function isWaitingCandidate(action) {
  return action.disabled && isCandidateAction({ ...action, disabled: false });
}

function hasWorkToDo(scan) {
  return Boolean(
    chooseAction(scan.actions) ||
      classifyBlocker(scan) ||
      checkboxesToTick(scan.checkboxes).length > 0 ||
      scan.actions.some(isWaitingCandidate),
  );
}

function chooseAction(actions) {
  const usable = actions.filter(isUsableAction);
  for (const id of KNOWN_BUTTON_IDS) {
    const match = usable.find((action) => action.target.id === id);
    if (match) return match;
  }
  for (const pattern of ACTION_PRIORITY) {
    const match = usable.find((action) => pattern.test(action.label));
    if (match) return match;
  }
  return null;
}

const CHALLENGE_TEXT =
  /verify you are human|are you a robot|i'm not a robot|not a robot|security checkpoint|just a moment\.\.\.|ロボットではありません|ロボットでないことを確認/i;

const BOT_CHECK = { reason: "bot_check", message: "Portal shows a bot check (CAPTCHA); it needs your click." };

function classifyBlocker(scan, { allowEmail = false } = {}) {
  if (scan.challenge) return BOT_CHECK;
  for (const blocker of BLOCKERS) {
    if (allowEmail && blocker.reason === "email_signup") continue;
    if (scan.inputs.some((input) => blocker.matches(input))) return { reason: blocker.reason, message: blocker.message };
  }
  return null;
}

function isOptOutCheckbox(box) {
  return CHECKBOX_DENY.test(box.label);
}

function checkboxesToTick(checkboxes) {
  return checkboxes.filter((box) => !isOptOutCheckbox(box) &&(box.required || CHECKBOX_ALLOW.test(box.label)));
}

function planProfileFill(scan, profile) {
  if (!DEMOGRAPHIC_PAGE.test(scan.bodyText)) return [];

  const steps = [];
  const usedSelects = new Set();
  const handled = new Set();
  for (const field of ["birthYear", "gender"]) {
    const index = scan.selects.findIndex(
      (select, selectIndex) => !usedSelects.has(selectIndex) && chooseOption(select.options, profileChoices(profile, field)),
    );
    if (index === -1) continue;
    usedSelects.add(index);
    handled.add(field);
    const option = chooseOption(scan.selects[index].options, profileChoices(profile, field));
    if (scan.selects[index].selected === option.value) continue;
    steps.push({ action: "select", target: scan.selects[index].target, profile: field, option: option.text });
  }

  if (!handled.has("birthYear")) {
    const input = scan.inputs.find((candidate) => !candidate.hasValue && BIRTH_YEAR_HINTS.some((hint) => candidate.descriptor.includes(hint)));
    if (input) steps.push({ action: "fill", target: input.target, profile: "birthYear" });
  }

  return steps;
}

module.exports = { CHALLENGE_TEXT, DEMOGRAPHIC_PAGE, isEmailInput, chooseAction, isUsableAction, isOptOutCheckbox, isCandidateAction, isWaitingCandidate, hasWorkToDo, classifyBlocker, checkboxesToTick, planProfileFill };
