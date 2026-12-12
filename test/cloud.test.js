const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { cloudRoutes, anthropicTools, firstToolCall, readCloudOptions } = require("../lib/cloud");
const { startPortalServer, runHelper } = require("./support/portal-server");

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function refFor(prompt, text) {
  const line = prompt.split("\n").find((candidate) => /^[acsi]\d+: /.test(candidate) && candidate.includes(text));
  return line ? line.split(":")[0] : "none";
}

function freeWifiModel(prompt) {
  if (!prompt.includes("check c")) return ["check", { ref: refFor(prompt, "利用規約") }];
  return ["click", { ref: refFor(prompt, "Wi-Fiを使う") }];
}

async function cloudPortal(t, { local, cloud }) {
  const server = await startPortalServer("go-online");
  t.after(() => server.close());
  server.state.llm = local;
  server.state.cloud = cloud;
  server.state.redirectQuery = "?client_mac=AA-BB-CC-DD-EE-FF&ip=192.168.0.7";
  const recipeDir = tempDir(t, "recipes-");
  const run = (env = {}) =>
    runHelper(server.captiveUrl, {
      PUBLIC_WIFI_CAPTURE_DIR: tempDir(t, "capture-"),
      PUBLIC_WIFI_VERIFY_URL: server.captiveUrl,
      PUBLIC_WIFI_RECIPE_DIR: recipeDir,
      PUBLIC_WIFI_LLM_URL: `${server.origin}/v1`,
      PUBLIC_WIFI_CLOUD_MODEL: "claude-haiku-5-5",
      PUBLIC_WIFI_CLOUD_BASE_URL: server.origin,
      PUBLIC_WIFI_CLOUD_API_KEY: "test-key",
      PUBLIC_WIFI_FIRST_ACTION_TIMEOUT_MS: "1500",
      ...env,
    });
  return { server, run, recipeDir };
}

test("the cloud model clears a portal when no local model is reachable, and its trace becomes a recipe", async (t) => {
  const portal = await cloudPortal(t, { local: freeWifiModel, cloud: freeWifiModel });
  const run = await portal.run({ PUBLIC_WIFI_LLM_URL: "http://127.0.0.1:9/v1" });
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.equal(run.result.model, "cloud model");
  assert.equal(run.result.modelRoute, "default");
  assert.equal(run.result.localAgent, "unavailable");
  assert.equal(run.result.recipe, "agent_recorded");
  assert.match(run.result.reason, /The cloud model cleared the portal/);
  const asked = portal.server.state.cloudPrompts;
  assert.equal(asked.length, 2);
  assert.equal(asked[0].model, "claude-haiku-5-5");
  assert.deepEqual(asked[0].tools.map((tool) => tool.name), ["click", "check", "select", "fill", "give_up"]);
  assert.ok(asked.every(({ prompt }) => !prompt.includes("AA-BB-CC") && !prompt.includes("192.168.0.7")));
});

test("the cloud model takes over when the local model gives up", async (t) => {
  const portal = await cloudPortal(t, { local: () => ["give_up", { reason: "cannot tell" }], cloud: freeWifiModel });
  const run = await portal.run();
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.equal(run.result.model, "cloud model");
  assert.equal(run.result.localResult, "no_action");
  assert.match(run.result.localReason, /The local model gave up: cannot tell/);
  assert.equal(portal.server.state.llmPrompts.length, 1);
});

test("the cloud model is not asked when the local model clears the portal", async (t) => {
  const portal = await cloudPortal(t, { local: freeWifiModel, cloud: freeWifiModel });
  const run = await portal.run();
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.equal(run.result.model, "local model");
  assert.equal(portal.server.state.cloudPrompts.length, 0);
});

test("a refused cloud key leaves the local result standing", async (t) => {
  const portal = await cloudPortal(t, { local: () => ["give_up", { reason: "cannot tell" }], cloud: freeWifiModel });
  const run = await portal.run({ PUBLIC_WIFI_CLOUD_API_KEY: "wrong" });
  assert.equal(run.code, 2, run.stdout + run.stderr);
  assert.equal(run.result.cloudAgent, "unavailable");
  assert.match(run.result.cloudReason, /key was refused \(401\)/);
  assert.match(run.result.reason, /The local model gave up/);
  assert.ok(!JSON.stringify(run.result).includes("wrong"));
});

test("no model reachable anywhere is reported as unavailable with both reasons", async (t) => {
  const portal = await cloudPortal(t, { local: freeWifiModel, cloud: freeWifiModel });
  const started = Date.now();
  const run = await portal.run({ PUBLIC_WIFI_LLM_URL: "http://127.0.0.1:9/v1", PUBLIC_WIFI_CLOUD_BASE_URL: "http://127.0.0.1:9" });
  assert.equal(run.code, 2, run.stdout + run.stderr);
  assert.equal(run.result.agent, "unavailable");
  assert.match(run.result.agentReason, /no model endpoint.*; the cloud model is unreachable/);
  assert.ok(Date.now() - started < 20000);
});

test("a tether address that answers carries the cloud calls, and one that does not falls through to the default route", async (t) => {
  const portal = await cloudPortal(t, { local: freeWifiModel, cloud: freeWifiModel });
  const tethered = await portal.run({ PUBLIC_WIFI_LLM_URL: "http://127.0.0.1:9/v1", PUBLIC_WIFI_CLOUD_SOURCE_ADDRESS: "127.0.0.1" });
  assert.equal(tethered.code, 0, tethered.stdout + tethered.stderr);
  assert.equal(tethered.result.modelRoute, "tether");

  fs.rmSync(portal.recipeDir, { recursive: true, force: true });
  portal.server.state.online = false;
  const fallen = await portal.run({ PUBLIC_WIFI_LLM_URL: "http://127.0.0.1:9/v1", PUBLIC_WIFI_CLOUD_SOURCE_ADDRESS: "127.0.0.2" });
  assert.equal(fallen.code, 0, fallen.stdout + fallen.stderr);
  assert.equal(fallen.result.modelRoute, "default");
});

test("cloud routes prefer an iPhone tether, then the Wi-Fi route the helper was given", () => {
  const interfaces = {
    en0: [{ family: "IPv4", address: "10.0.0.5" }],
    en7: [{ family: "IPv4", address: "172.20.10.3" }],
    lo0: [{ family: "IPv4", address: "127.0.0.1" }],
  };
  const wifi = { localAddress: "10.0.0.5", dnsServers: ["10.0.0.1"] };
  assert.deepEqual(cloudRoutes({ dnsServers: [] }, wifi, interfaces), [
    { name: "tether", localAddress: "172.20.10.3", dnsServers: ["172.20.10.1"] },
    { name: "wifi", localAddress: "10.0.0.5", dnsServers: ["10.0.0.1"] },
  ]);
  assert.deepEqual(cloudRoutes({ dnsServers: [] }, null, { en0: interfaces.en0 }), [{ name: "default" }]);
  assert.deepEqual(cloudRoutes({ sourceAddress: "192.168.44.2", dnsServers: ["1.1.1.1"] }, null, interfaces)[0], {
    name: "tether",
    localAddress: "192.168.44.2",
    dnsServers: ["1.1.1.1"],
  });
  assert.equal(cloudRoutes({ dnsServers: [] }, { localAddress: "172.20.10.3", dnsServers: [] }, interfaces)[0].name, "wifi");
});

test("cloud options need a model name, and tools and replies map to the Messages API", () => {
  assert.equal(readCloudOptions({}), null);
  assert.equal(readCloudOptions({ PUBLIC_WIFI_CLOUD_MODEL: "claude-haiku-5-5", PUBLIC_WIFI_CLOUD_API_KEY: "k" }).apiKey, "k");
  const tool = { type: "function", function: { name: "click", description: "Press", parameters: { type: "object", properties: {}, required: [] } } };
  assert.deepEqual(anthropicTools([tool]), [{ name: "click", description: "Press", input_schema: { type: "object", properties: {}, required: [] } }]);
  assert.deepEqual(firstToolCall({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "click", input: { ref: "a1" } }] }), {
    name: "click",
    args: { ref: "a1" },
    text: "",
  });
  assert.equal(firstToolCall({ stop_reason: "refusal", content: [{ type: "tool_use", name: "click", input: {} }] }).name, "");
});
