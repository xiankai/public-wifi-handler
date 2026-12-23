const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { startPortalServer, runHelper } = require("./support/portal-server");

async function runScenario(t, scenario, env = {}) {
  const server = await startPortalServer(scenario);
  t.after(() => server.close());
  const captureDir = fs.mkdtempSync(path.join(os.tmpdir(), "portal-capture-"));
  t.after(() => fs.rmSync(captureDir, { recursive: true, force: true }));
  const run = await runHelper(server.captiveUrl, {
    PUBLIC_WIFI_CAPTURE_DIR: captureDir,
    PUBLIC_WIFI_VERIFY_URL: server.captiveUrl,
    ...env,
  });
  return { ...run, server, captureDir, captures: fs.readdirSync(captureDir).sort() };
}

test("click-through portal: ticks the terms box, skips the newsletter, clicks Connect", async (t) => {
  const run = await runScenario(t, "click-through");
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.equal(run.result.result, "cleared");
  assert.equal(run.server.state.online, true);
  assert.deepEqual(run.result.clicked, ["Connect"]);
  assert.deepEqual(run.server.state.submissions, [{ session: "abc123", terms: "yes" }]);
});

async function runWi2Landing(t, serverState = {}) {
  const server = await startPortalServer("wi2-index");
  t.after(() => server.close());
  Object.assign(server.state, serverState);
  const captureDir = fs.mkdtempSync(path.join(os.tmpdir(), "portal-capture-"));
  t.after(() => fs.rmSync(captureDir, { recursive: true, force: true }));
  const landingUrl = `${server.origin}/freewifi/cafe-de-wifi/landing-static.html`;
  const run = await runHelper(landingUrl, {
    PUBLIC_WIFI_CAPTURE_DIR: captureDir,
    PUBLIC_WIFI_VERIFY_URL: server.captiveUrl,
  });
  return { ...run, server, landingUrl };
}

const WI2_CONSENT_REQUEST = "GET /freewifi/cafe-de-wifi/index.html";

test("Wi2 landing page: goes to the brand's consent page and clicks Accept", async (t) => {
  const run = await runWi2Landing(t);
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.equal(run.result.result, "cleared");
  assert.deepEqual(run.result.clicked, ["Accept"]);
  assert.ok(run.server.state.requests.includes("POST /wi2auth/xhr/login"));
});

test("Wi2 landing page with its own Accept button: presses it without leaving", async (t) => {
  const run = await runWi2Landing(t, { wi2Landing: "wi2-index.html", wi2Consent: "missing" });
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.deepEqual(run.result.clicked, ["Accept"]);
  assert.ok(!run.server.state.requests.includes(WI2_CONSENT_REQUEST));
});

for (const wi2Consent of ["missing", "dropped"]) {
  test(`Wi2 landing page: returns to it when the consent page is ${wi2Consent}`, async (t) => {
    const run = await runWi2Landing(t, { wi2Consent });
    assert.equal(run.code, 2, run.stdout + run.stderr);
    assert.equal(run.result.result, "no_action");
    assert.equal(run.result.url, run.landingUrl);
    assert.ok(run.server.state.requests.includes(WI2_CONSENT_REQUEST));
  });
}

test("two-step portal: clicks Connect then Accept", async (t) => {
  const run = await runScenario(t, "two-step");
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.deepEqual(run.result.clicked, ["Connect", "Accept"]);
  assert.equal(run.server.state.online, true);
});

test("Japanese demographics portal: fills birth year and gender from the profile", async (t) => {
  const run = await runScenario(t, "demographics-ja", { PUBLIC_WIFI_BIRTH_YEAR: "1995", PUBLIC_WIFI_GENDER: "Female" });
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.deepEqual(run.server.state.submissions, [{ birth: "1995", gender: "f", agree: "1" }]);
  assert.deepEqual(run.result.clicked, ["同意して接続"]);
  assert.deepEqual(
    run.result.trace.map((step) => [step.action, step.profile || step.label]),
    [
      ["select", "birthYear"],
      ["select", "gender"],
      ["check", "利用規約に同意する"],
      ["click", "同意して接続"],
    ],
  );
});

test("submit disabled until the terms box is ticked: ticks, then clicks the enabled button", async (t) => {
  const run = await runScenario(t, "disabled-until-ticked");
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.deepEqual(run.result.clicked, ["Connect"]);
  assert.deepEqual(run.server.state.submissions, [{ terms: "yes" }]);
});

test("JS-rendered portal: waits for the button to appear", async (t) => {
  const run = await runScenario(t, "js-rendered");
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.deepEqual(run.result.clicked, ["インターネットに接続"]);
});

for (const [scenario, blocker] of [
  ["payment", "payment"],
  ["email-signup", "email_signup"],
  ["sms", "phone_verification"],
]) {
  test(`${scenario} portal: stops without submitting and keeps a capture`, async (t) => {
    const run = await runScenario(t, scenario);
    assert.equal(run.code, 3, run.stdout + run.stderr);
    assert.equal(run.result.result, "blocked");
    assert.equal(run.result.blocker, blocker);
    assert.deepEqual(run.result.clicked, []);
    assert.deepEqual(run.server.state.submissions, []);
    assert.deepEqual(run.captures, ["01-initial.html", "01-initial.png", "02-final.html", "02-final.png", "result.json"]);
  });
}

test("portal with no button: reports no_action and captures the page", async (t) => {
  const run = await runScenario(t, "no-button");
  assert.equal(run.code, 2, run.stdout + run.stderr);
  assert.equal(run.result.result, "no_action");
  assert.ok(run.captures.includes("02-final.html"));
  const saved = JSON.parse(fs.readFileSync(path.join(run.captureDir, "result.json"), "utf8"));
  assert.equal(saved.result, "no_action");
  assert.match(fs.readFileSync(path.join(run.captureDir, "02-final.html"), "utf8"), /ask a staff member/);
});

test("portal that stays captive after the click: reports still_captive with why, and the pages before and after the click", async (t) => {
  const run = await runScenario(t, "still-captive");
  assert.equal(run.code, 4, run.stdout + run.stderr);
  assert.equal(run.result.result, "still_captive");
  assert.equal(run.result.verifyReason, "HTTP 302");
  assert.deepEqual(run.server.state.submissions, [{}]);
  assert.deepEqual(run.captures, [
    "01-initial.html",
    "01-initial.png",
    "02-before-click-1.html",
    "02-before-click-1.png",
    "03-after-click-1.html",
    "03-after-click-1.png",
    "04-final.html",
    "04-final.png",
    "result.json",
  ]);
});

test("unreachable portal: reports an error with the network failure text", async (t) => {
  const captureDir = fs.mkdtempSync(path.join(os.tmpdir(), "portal-capture-"));
  t.after(() => fs.rmSync(captureDir, { recursive: true, force: true }));
  const server = await startPortalServer("no-button");
  await server.close();
  const run = await runHelper(server.captiveUrl, {
    PUBLIC_WIFI_CAPTURE_DIR: captureDir,
    PUBLIC_WIFI_NAVIGATION_TIMEOUT_MS: "3000",
  });
  assert.equal(run.code, 1);
  assert.equal(run.result.result, "error");
  assert.match(run.stdout, /net::ERR_CONNECTION_REFUSED/);
  assert.ok(fs.existsSync(path.join(captureDir, "result.json")));
});

test("bot check: hands the page to a visible browser, then clears the portal once it is solved", async (t) => {
  const run = await runScenario(t, "bot-check");
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.equal(run.result.handoff, "cleared");
  assert.deepEqual(run.result.clicked, ["Connect"]);
  assert.deepEqual(run.server.state.submissions, [{ "cf-turnstile-response": "token" }]);
});

test("bot check nobody solves: stops after the handoff wait without submitting", async (t) => {
  const run = await runScenario(t, "bot-check-stuck", { PUBLIC_WIFI_HANDOFF_TIMEOUT_MS: "2000" });
  assert.equal(run.code, 3, run.stdout + run.stderr);
  assert.equal(run.result.blocker, "bot_check");
  assert.equal(run.result.handoff, "timed_out");
  assert.deepEqual(run.server.state.submissions, []);
});

test("invisible reCAPTCHA badge is not a bot check: clicks through without a handoff", async (t) => {
  const run = await runScenario(t, "invisible-recaptcha", { PUBLIC_WIFI_HANDOFF_TIMEOUT_MS: "2000" });
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.equal(run.result.handoff, undefined);
  assert.deepEqual(run.server.state.submissions, [{ "g-recaptcha-response": "", terms: "yes" }]);
});

test("bot check the owner gets past some other way: ends the wait once the network is online", async (t) => {
  const server = await startPortalServer("bot-check-stuck");
  t.after(() => server.close());
  const clickUrlFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "click-url-")), "click-url");
  fs.writeFileSync(clickUrlFile, "http://portal.example/");
  const running = runHelper(server.captiveUrl, {
    PUBLIC_WIFI_VERIFY_URL: server.captiveUrl,
    PUBLIC_WIFI_HANDOFF_TIMEOUT_MS: "20000",
    PUBLIC_WIFI_CLICK_URL_FILE: clickUrlFile,
  });
  const goOnline = setTimeout(() => {
    server.state.online = true;
  }, 3000);
  t.after(() => clearTimeout(goOnline));
  const run = await running;
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.equal(run.result.handoff, "online");
  assert.equal(fs.existsSync(clickUrlFile), false);
  assert.deepEqual(server.state.submissions, []);
});

test("bot check with the handoff turned off: stops at once", async (t) => {
  const run = await runScenario(t, "bot-check-stuck", { PUBLIC_WIFI_HANDOFF_TIMEOUT_MS: "0" });
  assert.equal(run.code, 3, run.stdout + run.stderr);
  assert.equal(run.result.blocker, "bot_check");
  assert.equal(run.result.handoff, undefined);
});
