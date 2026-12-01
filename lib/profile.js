function readProfile(env = process.env) {
  const birthYear = /^\d{4}$/.test(env.ANNOYING_WIFI_BIRTH_YEAR || "") ? env.ANNOYING_WIFI_BIRTH_YEAR : "1990";
  const gender = env.ANNOYING_WIFI_GENDER || "Male";
  return { birthYear, gender };
}

function profileChoices(profile, field) {
  if (field === "birthYear") return [profile.birthYear, `${profile.birthYear}Year`];
  if (field === "gender") return [profile.gender, /^m/i.test(profile.gender) ? "男性" : "女性"];
  return [];
}

function normalizeOptionText(text) {
  return String(text || "").trim().toLowerCase();
}

function optionMatches(option, preferredText) {
  const optionText = normalizeOptionText(option.text);
  const optionValue = normalizeOptionText(option.value);
  const preferred = normalizeOptionText(preferredText);

  if (!preferred) return false;
  if (optionText === preferred || optionValue === preferred) return true;
  if (/^\d{4}$/.test(preferred)) return optionText.includes(preferred) || optionValue.includes(preferred);
  if (preferred === "male") return /(^|[^a-z])male([^a-z]|$)/i.test(option.text) || option.text.includes("男性");
  if (preferred === "female") return /(^|[^a-z])female([^a-z]|$)/i.test(option.text) || option.text.includes("女性");
  return optionText.includes(preferred) || optionValue.includes(preferred);
}

function chooseOption(options, preferredTexts) {
  return options.find((option) => preferredTexts.some((text) => optionMatches(option, text))) || null;
}

module.exports = { readProfile, profileChoices, optionMatches, chooseOption };
