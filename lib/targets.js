function cssString(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function targetStrategies(page, target) {
  const strategies = [];
  if (target.id) strategies.push(page.locator(`[id="${cssString(target.id)}"]`));
  if (target.name) {
    const valueFilter = target.value && ["submit", "button", "radio", "checkbox"].includes(target.type) ? `[value="${cssString(target.value)}"]` : "";
    strategies.push(page.locator(`${target.tag}[name="${cssString(target.name)}"]${valueFilter}`));
  }
  if (target.text) {
    if (target.tag === "input") {
      strategies.push(page.locator(`input[value="${cssString(target.text)}"]`));
    } else {
      strategies.push(page.locator(target.tag, { hasText: new RegExp(`^\\s*${escapeRegExp(target.text)}\\s*$`) }));
    }
  }
  return strategies;
}

async function resolveTarget(page, target) {
  let fallback = null;
  for (const locator of targetStrategies(page, target)) {
    const count = await locator.count().catch(() => 0);
    if (count === 1) return locator;
    if (count > 1 && !fallback) fallback = locator.first();
  }
  return fallback;
}

module.exports = { resolveTarget };
