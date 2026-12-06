const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { controlsOf, stepFor } = require("../lib/agent");
const { startPortalServer, runHelper } = require("./support/portal-server");

const profile = { birthYear: "1990", gender: "Male" };

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const button = (label) => ({ label, visible: true, disabled: false, target: { tag: "button", text: label } });

const scan = {
  title: "Portal",
  bodyText: "",
  actions: [button("Premium pass ¥300"), button("Go online")],
  checkboxes: [
    { label: "Send me offers by newsletter", target: { tag: "input", name: "news" } },
    { label: "I accept the terms", target: { tag: "input", name: "terms" } },
  ],
  selects: [{ label: "Birth year", target: { tag: "select", name: "birth" }, options: [{ value: "1990", text: "1990" }] }],
  inputs: [{ type: "text", descriptor: "nickname", hasValue: false, target: { tag: "input", name: "nick" } }],
};

const decide = (name, args) => stepFor({ name, args }, controlsOf(scan).controls, profile);

test("agent tools refuse paid buttons, opt-ins, free text and unknown refs", () => {
  assert.match(decide("click", { ref: "a1" }).refused, /not allowed/);
  assert.match(decide("check", { ref: "c1" }).refused, /marketing/);
  assert.match(decide("fill", { ref: "i1", field: "email" }).refused, /email is not a profile field you have/);
  assert.match(decide("select", { ref: "s1", field: "gender" }).refused, /no gender option/);
  assert.match(decide("click", { ref: "a9" }).refused, /no such control/);
  assert.match(decide("click", { ref: "i1" }).refused, /not a button/);
  assert.match(decide("click", { ref: "c1" }).refused, /marketing/);
  assert.equal(decide("click", { ref: "c2" }).step.action, "check");
});

test("agent tools turn allowed calls into recipe steps with profile references", () => {
  assert.deepEqual(decide("click", { ref: "a2" }).step, { action: "click", target: { tag: "button", text: "Go online" }, label: "Go online" });
  assert.deepEqual(decide("check", { ref: "c2" }).step.action, "check");
  assert.deepEqual(decide("select", { ref: "s1", field: "birthYear" }).step, {
    action: "select",
    target: { tag: "select", name: "birth" },
    profile: "birthYear",
  });
});

function refFor(prompt, text) {
  const line = prompt.split("\n").find((candidate) => /^[acsi]\d+: /.test(candidate) && candidate.includes(text));
  return line ? line.split(":")[0] : "none";
}

function freeWifiModel(prompt) {
  if (!prompt.includes("check c")) return ["check", { ref: refFor(prompt, "利用規約") }];
  return ["click", { ref: refFor(prompt, "Wi-Fiを使う") }];
}

async function agentPortal(t, scenario, model) {
  const server = await startPortalServer(scenario);
  t.after(() => server.close());
  server.state.llm = model;
  const recipeDir = tempDir(t, "recipes-");
  const run = async (env = {}) => {
    server.state.online = false;
    server.state.submissions = [];
    server.state.llmPrompts = [];
    return runHelper(server.captiveUrl, {
      ANNOYING_WIFI_CAPTURE_DIR: tempDir(t, "capture-"),
      ANNOYING_WIFI_VERIFY_URL: server.captiveUrl,
      ANNOYING_WIFI_RECIPE_DIR: recipeDir,
      ANNOYING_WIFI_LLM_URL: `${server.origin}/v1`,
      ANNOYING_WIFI_FIRST_ACTION_TIMEOUT_MS: "1500",
      ...env,
    });
  };
  return { server, run, recipeDir };
}

test("the local model clears a portal the generic clicker cannot, and the recipe replays without it", async (t) => {
  const portal = await agentPortal(t, "go-online", freeWifiModel);

  const first = await portal.run();
  assert.equal(first.code, 0, first.stdout + first.stderr);
  assert.equal(first.result.genericResult, "no_action");
  assert.equal(first.result.recipe, "agent_recorded");
  assert.deepEqual(first.result.clicked, ["→ Wi-Fiを使う"]);
  assert.deepEqual(portal.server.state.submissions, [{ agree: "1", free: "1" }]);
  assert.equal(portal.server.state.llmPrompts.length, 2);

  const second = await portal.run();
  assert.equal(second.code, 0, second.stdout + second.stderr);
  assert.equal(second.result.recipe, "replayed");
  assert.equal(portal.server.state.llmPrompts.length, 0);
  assert.deepEqual(portal.server.state.submissions, [{ agree: "1", free: "1" }]);
});

test("a model that reaches for the paid button is refused and told so", async (t) => {
  const portal = await agentPortal(t, "go-online", (prompt, turn) =>
    turn === 1 ? ["click", { ref: refFor(prompt, "プレミアム") }] : freeWifiModel(prompt),
  );
  const run = await portal.run();
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.match(run.result.history[0], /refused click a\d+: "プレミアムパス ¥300" is disabled, unlabelled or not allowed/);
  assert.match(portal.server.state.llmPrompts[1], /refused click/);
  assert.deepEqual(portal.server.state.submissions, [{ agree: "1", free: "1" }]);
});

test("a model that gives up leaves the portal untouched and no recipe", async (t) => {
  const portal = await agentPortal(t, "go-online", () => ["give_up", { reason: "needs a room number" }]);
  const run = await portal.run();
  assert.equal(run.code, 2, run.stdout + run.stderr);
  assert.match(run.result.reason, /gave up: needs a room number/);
  assert.deepEqual(portal.server.state.submissions, []);
  assert.deepEqual(fs.readdirSync(portal.recipeDir), []);
});

test("an email portal stops before the model is asked", async (t) => {
  const portal = await agentPortal(t, "email-signup", freeWifiModel);
  const run = await portal.run();
  assert.equal(run.code, 3, run.stdout + run.stderr);
  assert.equal(run.result.blocker, "email_signup");
  assert.equal(portal.server.state.llmPrompts.length, 0);
});

test("an unreachable model endpoint falls back to the generic result quickly", async (t) => {
  const portal = await agentPortal(t, "go-online", freeWifiModel);
  const started = Date.now();
  const run = await portal.run({ ANNOYING_WIFI_LLM_URL: "http://127.0.0.1:9/v1" });
  assert.equal(run.code, 2, run.stdout + run.stderr);
  assert.equal(run.result.agent, "unavailable");
  assert.match(run.result.agentReason, /no model endpoint/);
  assert.ok(Date.now() - started < 20000);
});

test("a model file that will not start is reported as unavailable", async (t) => {
  const portal = await agentPortal(t, "go-online", freeWifiModel);
  const run = await portal.run({ ANNOYING_WIFI_LLM_URL: "", ANNOYING_WIFI_LLM_MODEL_PATH: "/nonexistent.gguf", ANNOYING_WIFI_LLAMA_SERVER: "/usr/bin/false" });
  assert.equal(run.code, 2, run.stdout + run.stderr);
  assert.equal(run.result.agent, "unavailable");
  assert.match(run.result.agentReason, /did not start/);
});
