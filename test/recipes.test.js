const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fingerprintFor } = require("../lib/fingerprint");
const { createRecipeStore } = require("../lib/recipes");
const { startPortalServer, runHelper } = require("./support/portal-server");

function scanWith({ inputs = [], selects = [], checkboxes = [], actions = [] }) {
  return { bodyText: "", inputs, selects, checkboxes, actions };
}

const connect = (label, extra = {}) => ({ label, visible: true, disabled: false, target: { tag: "button", text: label, ...extra } });

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("fingerprint ignores values, query strings and non-action links", () => {
  const first = fingerprintFor(
    "http://portal.example.jp/login?session=abc",
    scanWith({
      inputs: [{ type: "text", target: { name: "birth" }, hasValue: false }],
      actions: [connect("Connect"), connect("Today's news 12/01", { tag: "a" })],
    }),
  );
  const second = fingerprintFor(
    "http://portal.example.jp/login?session=xyz",
    scanWith({
      inputs: [{ type: "text", target: { name: "birth" }, hasValue: true }],
      actions: [connect("Connect"), connect("Today's news 12/02", { tag: "a" })],
    }),
  );
  assert.equal(first.fingerprint, second.fingerprint);
  assert.match(first.fingerprint, /^portal\.example\.jp-[0-9a-f]{16}$/);
});

test("fingerprint changes with the form shape or the host", () => {
  const base = scanWith({ actions: [connect("Connect")] });
  const withEmail = scanWith({ inputs: [{ type: "email", target: { name: "mail" } }], actions: [connect("Connect")] });
  const a = fingerprintFor("http://portal.example.jp/", base).fingerprint;
  assert.notEqual(a, fingerprintFor("http://portal.example.jp/", withEmail).fingerprint);
  assert.notEqual(a, fingerprintFor("http://other.example.jp/", base).fingerprint);
});

test("recipe store keeps profile references, not the values chosen", (t) => {
  const store = createRecipeStore(tempDir(t, "recipes-"));
  const identity = { fingerprint: "portal.example.jp-0123456789abcdef", host: "portal.example.jp", shape: [] };
  store.record(
    identity,
    [
      { action: "select", target: { tag: "select", name: "birth" }, profile: "birthYear", option: "1990年" },
      { action: "click", target: { tag: "button", text: "Connect" }, label: "Connect" },
    ],
    "http://portal.example.jp/login?token=s3cr3t&stamac=aa:bb:cc:dd:ee:ff",
  );
  const recipe = store.load(identity.fingerprint);
  assert.equal(recipe.startUrl, "http://portal.example.jp/login");
  assert.doesNotMatch(JSON.stringify(recipe), /s3cr3t|aa:bb:cc/);
  assert.deepEqual(recipe.steps[0], { action: "select", target: { tag: "select", name: "birth" }, profile: "birthYear" });
  assert.equal(recipe.successes, 1);
  assert.equal(JSON.stringify(recipe).includes("1990"), false);

  store.markFailure(recipe, "target missing");
  assert.equal(store.load(identity.fingerprint).failures, 1);
  assert.equal(createRecipeStore("").load(identity.fingerprint), null);
});

async function portalWithRecipes(t, scenario) {
  const server = await startPortalServer(scenario);
  t.after(() => server.close());
  const recipeDir = tempDir(t, "recipes-");
  const run = async (env = {}) => {
    server.state.online = false;
    server.state.submissions = [];
    const captureDir = tempDir(t, "capture-");
    const result = await runHelper(server.captiveUrl, {
      ANNOYING_WIFI_CAPTURE_DIR: captureDir,
      ANNOYING_WIFI_VERIFY_URL: server.captiveUrl,
      ANNOYING_WIFI_RECIPE_DIR: recipeDir,
      ...env,
    });
    return { ...result, captures: fs.readdirSync(captureDir).sort() };
  };
  const recipes = () => fs.readdirSync(recipeDir).map((file) => JSON.parse(fs.readFileSync(path.join(recipeDir, file), "utf8")));
  return { server, recipeDir, run, recipes };
}

test("a cleared portal is recorded, then replayed from the recipe", async (t) => {
  const portal = await portalWithRecipes(t, "click-through");

  const first = await portal.run();
  assert.equal(first.code, 0, first.stdout + first.stderr);
  assert.equal(first.result.recipe, "recorded");
  const [recipe] = portal.recipes();
  assert.equal(recipe.fingerprint, first.result.fingerprint);
  assert.match(recipe.fingerprint, /^127\.0\.0\.1-/);
  assert.deepEqual(
    recipe.steps.map((step) => step.action),
    ["check", "click"],
  );

  const second = await portal.run();
  assert.equal(second.code, 0, second.stdout + second.stderr);
  assert.equal(second.result.recipe, "replayed");
  assert.equal(second.result.fingerprint, first.result.fingerprint);
  assert.deepEqual(portal.server.state.submissions, [{ session: "abc123", terms: "yes" }]);
  assert.ok(second.captures.includes("02-replay-before-click-2.html"), second.captures.join(","));
  assert.equal(portal.recipes()[0].successes, 2);
});

test("a disabled-until-ticked portal replays the tick before the click", async (t) => {
  const portal = await portalWithRecipes(t, "disabled-until-ticked");
  assert.equal((await portal.run()).result.recipe, "recorded");
  const replay = await portal.run();
  assert.equal(replay.code, 0, replay.stdout + replay.stderr);
  assert.equal(replay.result.recipe, "replayed");
  assert.deepEqual(portal.server.state.submissions, [{ terms: "yes" }]);
});

test("a two-step portal replays across both pages", async (t) => {
  const portal = await portalWithRecipes(t, "two-step");
  assert.equal((await portal.run()).result.recipe, "recorded");
  const replay = await portal.run();
  assert.equal(replay.code, 0, replay.stdout + replay.stderr);
  assert.equal(replay.result.recipe, "replayed");
  assert.deepEqual(replay.result.clicked, ["Connect", "Accept"]);
});

test("replay fills identity fields from the current profile", async (t) => {
  const portal = await portalWithRecipes(t, "demographics-ja");
  const first = await portal.run({ ANNOYING_WIFI_BIRTH_YEAR: "1990", ANNOYING_WIFI_GENDER: "Male" });
  assert.equal(first.result.recipe, "recorded");
  assert.deepEqual(portal.server.state.submissions, [{ birth: "1990", gender: "m", agree: "1" }]);

  const second = await portal.run({ ANNOYING_WIFI_BIRTH_YEAR: "1995", ANNOYING_WIFI_GENDER: "Female" });
  assert.equal(second.code, 0, second.stdout + second.stderr);
  assert.equal(second.result.recipe, "replayed");
  assert.deepEqual(portal.server.state.submissions, [{ birth: "1995", gender: "f", agree: "1" }]);
});

test("a broken recipe falls back to the generic clicker and is re-recorded", async (t) => {
  const portal = await portalWithRecipes(t, "click-through");
  const first = await portal.run();
  const [recipe] = portal.recipes();
  const broken = {
    ...recipe,
    steps: recipe.steps.map((step) => (step.action === "click" ? { ...step, target: { tag: "button", text: "Gone" } } : step)),
  };
  fs.writeFileSync(path.join(portal.recipeDir, `${first.result.fingerprint}.json`), JSON.stringify(broken));

  const second = await portal.run({ ANNOYING_WIFI_FIRST_ACTION_TIMEOUT_MS: "1000" });
  assert.equal(second.code, 0, second.stdout + second.stderr);
  assert.equal(second.result.result, "cleared");
  assert.equal(second.result.recipe, "rerecorded");
  assert.equal(second.result.replayResult, "replay_failed");
  assert.ok(second.captures.some((file) => file.endsWith("replay-failed.html")), second.captures.join(","));

  const [repaired] = portal.recipes();
  assert.equal(repaired.failures, 1);
  assert.match(repaired.lastFailure, /recipe target not found/);
  assert.equal(repaired.steps.find((step) => step.action === "click").target.text, "Connect");
});

test("a portal that adds a select after its button keeps one fingerprint across visits", async (t) => {
  const portal = await portalWithRecipes(t, "delayed-select");
  const env = { ANNOYING_WIFI_BIRTH_YEAR: "1990" };
  const first = await portal.run(env);
  assert.equal(first.code, 0, first.stdout + first.stderr);
  assert.equal(first.result.recipe, "recorded");
  assert.deepEqual(portal.server.state.submissions, [{ birth: "1990" }]);
  assert.ok(portal.recipes()[0].shape.includes("select:birth"), JSON.stringify(portal.recipes()[0].shape));

  const second = await portal.run(env);
  assert.equal(second.code, 0, second.stdout + second.stderr);
  assert.equal(second.result.fingerprint, first.result.fingerprint);
  assert.equal(second.result.recipe, "replayed");
  assert.equal(portal.recipes().length, 1);
});

test("a portal that was never cleared leaves no recipe", async (t) => {
  const portal = await portalWithRecipes(t, "still-captive");
  const run = await portal.run();
  assert.equal(run.code, 4);
  assert.equal(run.result.recipe, "none");
  assert.deepEqual(portal.recipes(), []);
});
