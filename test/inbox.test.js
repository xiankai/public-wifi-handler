const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { confirmationLink, readMessage, createAliasStore, aliasForPortal } = require("../lib/inbox");
const { startPortalServer, runHelper } = require("./support/portal-server");

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the confirmation link is the single portal or confirm-looking link, never a guess between several", () => {
  const portal = "portal.example";
  assert.deepEqual(confirmationLink(["https://portal.example/c/abc", "https://portal.example/privacy", "https://facebook.com/x"], portal), {
    link: "https://portal.example/c/abc",
  });
  assert.deepEqual(confirmationLink(["https://evil.example/verify?t=1", "https://portal.example/r/1"], portal), { link: "https://portal.example/r/1" });
  assert.deepEqual(confirmationLink(["https://mailer.example/news", "https://mailer.example/verify?t=1"], portal), {
    link: "https://mailer.example/verify?t=1",
  });
  assert.deepEqual(confirmationLink(["https://portal.example/a", "https://portal.example/b"], portal), { ambiguous: true });
  assert.deepEqual(confirmationLink(["mailto:x@example.com", "javascript:alert(1)"], portal), {});
  assert.deepEqual(readMessage({ links: [], codes: ["482913"] }, portal), { kind: "code", code: "482913" });
  assert.deepEqual(readMessage({ links: [], codes: ["1", "2"] }, portal), { kind: "unclear" });
});

test("a portal host keeps its alias when its form changes, and a new host takes the spare", async (t) => {
  const store = createAliasStore(path.join(tempDir(t, "aliases-"), "aliases.json"));
  let creates = 0;
  const client = { create: async () => ({ alias: `a${++creates}`, address: `a${creates}@email.test` }) };
  store.save({ spare: { alias: "spare", address: "spare@email.test" }, portals: {}, lastMintAttemptAt: 0 });

  assert.equal((await aliasForPortal(client, store, { host: "one.example", fingerprint: "one-aaa" })).alias, "spare");
  assert.equal((await aliasForPortal(client, store, { host: "one.example", fingerprint: "one-bbb" })).alias, "spare");
  assert.deepEqual(store.load().portals["one.example"].fingerprints, ["one-aaa", "one-bbb"]);
  assert.equal(creates, 0);

  assert.equal((await aliasForPortal(client, store, { host: "two.example", fingerprint: "two-aaa" })).alias, "a1");
  assert.equal(store.load().spare, null);
});

async function emailPortal(t, scenario = "email-confirm") {
  const server = await startPortalServer(scenario);
  t.after(() => server.close());
  const dataDir = tempDir(t, "data-");
  const recipeDir = path.join(dataDir, "recipes");
  server.state.llm = (prompt) => {
    const ref = (text) => (prompt.split("\n").find((line) => /^[acsi]\d+: /.test(line) && line.includes(text)) || "none:").split(":")[0];
    if (!prompt.includes('fill i1 "email"')) return ["fill", { ref: ref("メールアドレス"), field: "email" }];
    if (!prompt.includes("check c")) return ["check", { ref: ref("利用規約") }];
    return ["click", { ref: ref("登録する") }];
  };
  const env = {
    ANNOYING_WIFI_RECIPE_DIR: recipeDir,
    ANNOYING_WIFI_INBOX_URL: `${server.origin}/inbox`,
    ANNOYING_WIFI_INBOX_TOKEN: "test-token",
    ANNOYING_WIFI_INBOX_WAIT_MS: "4000",
  };
  const run = async (extra = {}) => {
    server.state.online = false;
    server.state.submissions = [];
    server.state.llmPrompts = [];
    return runHelper(server.captiveUrl, {
      ANNOYING_WIFI_CAPTURE_DIR: tempDir(t, "capture-"),
      ANNOYING_WIFI_VERIFY_URL: server.captiveUrl,
      ANNOYING_WIFI_LLM_URL: `${server.origin}/v1`,
      ANNOYING_WIFI_FIRST_ACTION_TIMEOUT_MS: "1500",
      ...env,
      ...extra,
    });
  };
  const topUp = async () => {
    server.state.online = true;
    return runHelper(["--top-up-inbox"], env);
  };
  const aliases = () => JSON.parse(fs.readFileSync(path.join(dataDir, "aliases.json"), "utf8"));
  return { server, run, topUp, aliases, recipeDir };
}

test("with no spare alias and no way out, an email portal still stops and nothing is minted", async (t) => {
  const portal = await emailPortal(t);
  const run = await portal.run();
  assert.equal(run.code, 3, run.stdout + run.stderr);
  assert.equal(run.result.blocker, "email_signup");
  assert.equal(portal.server.state.inbox.creates, 0);
  assert.deepEqual(portal.server.state.submissions, []);
});

test("an email portal gets the spare alias, the confirmation link is opened, and the replay reuses both", async (t) => {
  const portal = await emailPortal(t);
  const topUp = await portal.topUp();
  assert.equal(topUp.code, 0, topUp.stdout + topUp.stderr);
  assert.deepEqual(topUp.result, { inbox: "minted" });
  assert.deepEqual((await portal.topUp()).result, { inbox: "ready" });
  assert.equal(portal.server.state.inbox.creates, 1);

  const first = await portal.run();
  assert.equal(first.code, 0, first.stdout + first.stderr);
  assert.equal(first.result.genericResult, "blocked");
  assert.equal(first.result.recipe, "agent_recorded");
  assert.deepEqual(portal.server.state.submissions, [{ mail: "a1@email.test", agree: "1" }]);
  assert.equal(portal.server.state.confirmed, 1);
  assert.ok(first.result.history.includes("read_inbox: opened the confirmation link from the mail"));
  assert.doesNotMatch(first.stdout, /tok1|a1@email\.test|test-token/);
  assert.deepEqual(
    first.result.trace.map((step) => step.profile || step.action),
    ["email", "check", "click", "read_inbox"],
  );

  const second = await portal.run();
  assert.equal(second.code, 0, second.stdout + second.stderr);
  assert.equal(second.result.recipe, "replayed");
  assert.equal(portal.server.state.llmPrompts.length, 0);
  assert.equal(portal.server.state.confirmed, 2);
  assert.equal(portal.server.state.inbox.creates, 1);

  const aliases = portal.aliases();
  assert.equal(aliases.spare, null);
  assert.equal(aliases.portals["127.0.0.1"].alias, "a1");
  const recipe = JSON.parse(fs.readFileSync(path.join(portal.recipeDir, fs.readdirSync(portal.recipeDir)[0]), "utf8"));
  assert.doesNotMatch(JSON.stringify(recipe), /a1@email\.test/);
});

test("a mail with more than one candidate link is not opened", async (t) => {
  const portal = await emailPortal(t);
  portal.server.state.mailLinks = (origin) => [`${origin}/confirm/a`, `${origin}/confirm/b`];
  await portal.topUp();
  const run = await portal.run();
  assert.equal(run.code, 3, run.stdout + run.stderr);
  assert.equal(run.result.blocker, "mail_unclear");
  assert.equal(portal.server.state.confirmed, 0);
  assert.equal(fs.existsSync(portal.recipeDir) && fs.readdirSync(portal.recipeDir).length, false);
});

for (const [scenario, blocker] of [
  ["email-and-card", "payment"],
  ["email-and-sms", "phone_verification"],
]) {
  test(`with the inbox on, a portal that also wants ${blocker} still stops`, async (t) => {
    const portal = await emailPortal(t, scenario);
    await portal.topUp();
    const run = await portal.run();
    assert.equal(run.code, 3, run.stdout + run.stderr);
    assert.equal(run.result.blocker, blocker);
    assert.deepEqual(portal.server.state.submissions, []);
    assert.equal(portal.aliases().spare.alias, "a1");
  });
}

function recipeOf(portal) {
  const file = path.join(portal.recipeDir, fs.readdirSync(portal.recipeDir)[0]);
  return { file, recipe: JSON.parse(fs.readFileSync(file, "utf8")) };
}

test("online at submit but no mail ever comes: cleared, flagged, and not saved as a recipe", async (t) => {
  const portal = await emailPortal(t);
  portal.server.state.deliverMail = false;
  await portal.topUp();
  const run = await portal.run();
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.equal(run.result.unconfirmed, true);
  assert.equal(run.result.recipe, "not_recorded");
  assert.ok(run.result.history.includes("read_inbox: no mail arrived"));
  assert.equal(fs.existsSync(portal.recipeDir) && fs.readdirSync(portal.recipeDir).length, false);
});

test("a replay whose mail never comes is flagged unconfirmed and counted against the recipe", async (t) => {
  const portal = await emailPortal(t);
  await portal.topUp();
  assert.equal((await portal.run()).result.recipe, "agent_recorded");

  portal.server.state.deliverMail = false;
  const replay = await portal.run();
  assert.equal(replay.code, 0, replay.stdout + replay.stderr);
  assert.equal(replay.result.recipe, "replayed");
  assert.equal(replay.result.unconfirmed, true);
  assert.equal(recipeOf(portal).recipe.failures, 1);
});

test("an email recipe that breaks before the mail falls back to the model, which reads the mail afresh", async (t) => {
  const portal = await emailPortal(t);
  await portal.topUp();
  assert.equal((await portal.run()).result.recipe, "agent_recorded");

  const { file, recipe } = recipeOf(portal);
  const click = recipe.steps.find((step) => step.action === "click");
  click.target = { ...click.target, text: "gone" };
  fs.writeFileSync(file, JSON.stringify(recipe));

  const run = await portal.run();
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.equal(run.result.replayResult, "replay_failed");
  assert.equal(run.result.recipe, "agent_recorded");
  assert.equal(portal.server.state.confirmed, 2);
  assert.deepEqual(
    recipeOf(portal).recipe.steps.map((step) => step.profile || step.action),
    ["email", "check", "click", "read_inbox"],
  );
  assert.equal(portal.server.state.inbox.creates, 1);
});
