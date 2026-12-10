const { CHALLENGE_TEXT } = require("./decide");

function scanPageInBrowser({ challengeSource, challengeFlags }) {
  const challengeText = new RegExp(challengeSource, challengeFlags);
  const isShown = (el) => {
    if (!el || !el.isConnected) return false;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const clean = (text) => String(text || "").replace(/\s+/g, " ").trim();
  const describe = (el) => {
    const tag = el.tagName.toLowerCase();
    return {
      tag,
      id: el.id || "",
      name: el.getAttribute("name") || "",
      type: (el.getAttribute("type") || "").toLowerCase(),
      value: tag === "input" ? el.getAttribute("value") || "" : "",
      text: clean(
        tag === "input"
          ? el.value || el.getAttribute("alt") || ""
          : el.innerText || el.textContent || el.getAttribute("aria-label") || "",
      ).slice(0, 80),
    };
  };
  const labelElementFor = (el) => {
    if (el.id) {
      const byFor = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (byFor) return byFor;
    }
    return el.closest("label");
  };
  const labelTextFor = (el) => {
    const label = labelElementFor(el);
    if (label) return clean(label.innerText);
    return el.parentElement ? clean(el.parentElement.innerText).slice(0, 200) : "";
  };

  const challengeKind = () => {
    const isInvisibleWidget = (el) =>
      Boolean(el.closest(".grecaptcha-badge, [data-size='invisible']")) || /[?&]size=invisible/.test(el.getAttribute("src") || "");
    const widget = Array.from(
      document.querySelectorAll(
        ".cf-turnstile, .g-recaptcha, .h-captcha, iframe[src*='challenges.cloudflare.com'], iframe[src*='recaptcha'], iframe[src*='hcaptcha.com']",
      ),
    ).find((el) => isShown(el) && !isInvisibleWidget(el));
    const answered = Array.from(
      document.querySelectorAll("[name='cf-turnstile-response'], [name='g-recaptcha-response'], [name='h-captcha-response']"),
    ).some((field) => field.value);
    if (widget) return answered ? "" : "widget";
    const text = `${document.title} ${document.body ? document.body.innerText.slice(0, 2000) : ""}`;
    if (challengeText.test(text)) return "interstitial";
    return "";
  };

  const actions = Array.from(
    document.querySelectorAll("button, a, input[type='submit'], input[type='button'], input[type='image'], [role='button']"),
  ).map((el) => {
    const target = describe(el);
    return {
      target,
      label: target.text || clean(el.getAttribute("aria-label") || el.getAttribute("title")),
      visible: isShown(el),
      disabled: Boolean(el.disabled || el.getAttribute("aria-disabled") === "true"),
    };
  });

  const selects = Array.from(document.querySelectorAll("select"))
    .filter(isShown)
    .map((el) => ({
      target: describe(el),
      label: labelTextFor(el),
      selected: el.value,
      options: Array.from(el.options).map((option) => ({ value: option.value, text: clean(option.textContent) })),
    }));

  const checkboxes = Array.from(document.querySelectorAll("input[type='checkbox']"))
    .filter((el) => !el.checked && !el.disabled && (isShown(el) || isShown(labelElementFor(el))))
    .map((el) => ({ target: describe(el), label: labelTextFor(el), required: el.required }));

  const inputs = Array.from(document.querySelectorAll("input, textarea"))
    .filter((el) => !["hidden", "submit", "button", "image", "checkbox", "radio", "reset"].includes((el.type || "").toLowerCase()))
    .filter(isShown)
    .map((el) => ({
      target: describe(el),
      type: (el.type || "text").toLowerCase(),
      autocomplete: (el.getAttribute("autocomplete") || "").toLowerCase(),
      hasValue: Boolean(el.value),
      descriptor: [el.name, el.id, el.placeholder, el.getAttribute("aria-label"), labelTextFor(el)]
        .map(clean)
        .join(" ")
        .toLowerCase(),
    }));

  return {
    title: document.title,
    bodyText: clean(document.body ? document.body.innerText : "").slice(0, 4000),
    actions,
    selects,
    checkboxes,
    inputs,
    challenge: challengeKind(),
  };
}

async function scanPage(page) {
  return page.evaluate(scanPageInBrowser, { challengeSource: CHALLENGE_TEXT.source, challengeFlags: CHALLENGE_TEXT.flags });
}

module.exports = { scanPage };
