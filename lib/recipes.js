const fs = require("node:fs");
const path = require("node:path");

const RECIPE_VERSION = 1;
const STEP_FIELDS = ["action", "target", "profile", "label"];

function recipeSteps(trace) {
  return trace.map((step) => Object.fromEntries(STEP_FIELDS.filter((field) => step[field] !== undefined).map((field) => [field, step[field]])));
}

function withoutQuery(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "";
  }
}

function createRecipeStore(dir) {
  const fileFor = (fingerprint) => path.join(dir, `${fingerprint}.json`);

  function load(fingerprint) {
    if (!dir) return null;
    try {
      const recipe = JSON.parse(fs.readFileSync(fileFor(fingerprint), "utf8"));
      return recipe.version === RECIPE_VERSION && Array.isArray(recipe.steps) && recipe.steps.length > 0 ? recipe : null;
    } catch {
      return null;
    }
  }

  function write(recipe) {
    if (!dir) return recipe;
    fs.mkdirSync(dir, { recursive: true });
    const file = fileFor(recipe.fingerprint);
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(recipe, null, 2)}\n`);
    fs.renameSync(temp, file);
    return recipe;
  }

  function record({ fingerprint, host, shape }, trace, startUrl) {
    const now = new Date().toISOString();
    const previous = load(fingerprint);
    return write({
      version: RECIPE_VERSION,
      fingerprint,
      host,
      shape,
      startUrl: withoutQuery(startUrl),
      steps: recipeSteps(trace),
      recordedAt: now,
      lastSuccessAt: now,
      successes: (previous?.successes || 0) + 1,
      failures: previous?.failures || 0,
      lastFailureAt: previous?.lastFailureAt || null,
      lastFailure: previous?.lastFailure || null,
    });
  }

  function markSuccess(recipe) {
    return write({ ...recipe, lastSuccessAt: new Date().toISOString(), successes: (recipe.successes || 0) + 1 });
  }

  function markFailure(recipe, reason) {
    return write({ ...recipe, lastFailureAt: new Date().toISOString(), lastFailure: reason, failures: (recipe.failures || 0) + 1 });
  }

  return { load, record, markSuccess, markFailure };
}

module.exports = { createRecipeStore, recipeSteps };
