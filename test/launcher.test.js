const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile, execFileSync } = require("node:child_process");
const { ROOT, startPortalServer } = require("./support/portal-server");

const STUBS = {
  "terminal-notifier": "exit 0",
  osascript: "echo no_match",
  open: "exit 0",
  networksetup: "exit 0",
  ifconfig: "exit 0",
  pgrep: "exit 1",
  route: "exit 0",
  arp: "exit 0",
};

function makeSandbox(t, stubs = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "launcher-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  const logs = path.join(dir, "logs");
  fs.mkdirSync(bin);
  fs.mkdirSync(logs);
  const calls = path.join(dir, "calls.log");
  for (const [name, body] of Object.entries({ ...STUBS, ...stubs })) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> "${calls}"\n${body}\n`, { mode: 0o755 });
  }
  return { dir, bin, logs, calls };
}

function runLauncher(sandbox, server, extraEnv = {}, args = []) {
  const env = {
    HOME: process.env.HOME,
    USER: process.env.USER || "tester",
    PUBLIC_WIFI_PATH_PREFIX: `${sandbox.bin}:${path.dirname(process.execPath)}`,
    PUBLIC_WIFI_APP_DIR: ROOT,
    PUBLIC_WIFI_CONFIG_FILE: path.join(sandbox.dir, "missing-config"),
    PUBLIC_WIFI_LOG_DIR: sandbox.logs,
    PUBLIC_WIFI_DATA_DIR: path.join(sandbox.dir, "data"),
    PUBLIC_WIFI_CAPTIVE_CHECK_URL: server.captiveUrl,
    PUBLIC_WIFI_GENERAL_CHECK_URL: `${server.origin}/example`,
    PUBLIC_WIFI_GSTATIC_CHECK_URL: `${server.origin}/generate_204`,
    PUBLIC_WIFI_SETTLE_MS: "200",
    PUBLIC_WIFI_VERIFY_TIMEOUT_MS: "2000",
    PUBLIC_WIFI_FIRST_ACTION_TIMEOUT_MS: "3000",
    PUBLIC_WIFI_INBOX_KEYCHAIN_SERVICE: "",
    ...extraEnv,
  };
  return new Promise((resolve) => {
    execFile("/bin/zsh", [path.join(ROOT, "public-wifi-handler"), ...args], { env, timeout: 90000 }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr });
    });
  });
}

function readStatus(sandbox) {
  const text = fs.readFileSync(path.join(sandbox.logs, "public-wifi-handler.status"), "utf8");
  return Object.fromEntries(
    text
      .trim()
      .split("\n")
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}

function readCalls(sandbox) {
  return fs.existsSync(sandbox.calls) ? fs.readFileSync(sandbox.calls, "utf8").trim().split("\n") : [];
}

function captureRuns(sandbox) {
  const dir = path.join(sandbox.logs, "public-wifi-handler-captures");
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}

test("launcher clears an unrecognized click-through portal and drops the capture", async (t) => {
  const sandbox = makeSandbox(t);
  const server = await startPortalServer("click-through");
  t.after(() => server.close());

  const run = await runLauncher(sandbox, server);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).result, "browser_accept_success");
  assert.equal(server.state.online, true);
  assert.deepEqual(captureRuns(sandbox), []);

  const calls = readCalls(sandbox);
  const connected = calls.find((call) => call.startsWith("terminal-notifier") && call.includes("Wi-Fi Connected"));
  assert.ok(connected, calls.join("\n"));
  assert.ok(connected.includes(`-open ${server.origin}/`), connected);
  assert.ok(!connected.includes("-sender"), connected);
  assert.ok(!calls.some((call) => /^(open|osascript) /.test(call)), calls.join("\n"));
});

test("launcher replays the saved recipe on the next visit", async (t) => {
  const sandbox = makeSandbox(t);
  const server = await startPortalServer("click-through");
  t.after(() => server.close());

  await runLauncher(sandbox, server);
  assert.equal(readStatus(sandbox).result, "browser_accept_success");
  assert.equal(fs.readdirSync(path.join(sandbox.dir, "data", "recipes")).length, 1);

  server.state.online = false;
  const run = await runLauncher(sandbox, server);
  assert.equal(run.code, 0, run.stderr);
  const status = readStatus(sandbox);
  assert.equal(status.result, "recipe_replay_success");
  assert.match(status.detail, /^fingerprint=127\.0\.0\.1-[0-9a-f]{16} /);
});

test("launcher stops on a payment portal, keeps the capture, and backs off", async (t) => {
  const sandbox = makeSandbox(t);
  const server = await startPortalServer("payment");
  t.after(() => server.close());

  const first = await runLauncher(sandbox, server);
  assert.equal(first.code, 0, first.stderr);
  const status = readStatus(sandbox);
  assert.equal(status.result, "generic_portal_blocked");
  assert.deepEqual(server.state.submissions, []);

  const runs = captureRuns(sandbox);
  assert.equal(runs.length, 1);
  const runDir = path.join(sandbox.logs, "public-wifi-handler-captures", runs[0]);
  assert.match(status.detail, new RegExp(`capture=${runDir}`));
  assert.equal(JSON.parse(fs.readFileSync(path.join(runDir, "result.json"), "utf8")).blocker, "payment");

  const calls = readCalls(sandbox);
  assert.ok(calls.some((call) => call.includes("Wi-Fi needs a hand") && call.includes("payment")), calls.join("\n"));
  assert.ok(!calls.some((call) => /^(open|osascript) /.test(call)), calls.join("\n"));

  const second = await runLauncher(sandbox, server);
  assert.equal(second.code, 0, second.stderr);
  assert.equal(readStatus(sandbox).result, "generic_portal_backoff");
  assert.equal(captureRuns(sandbox).length, 1);
});

test("launcher reports online without touching the portal helper", async (t) => {
  const sandbox = makeSandbox(t);
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.online = true;

  const run = await runLauncher(sandbox, server);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).result, "online_no_captive");
  assert.ok(!server.state.requests.some((request) => request.includes("/portal/")));
});

test("launcher stays quiet when one online check fails but the probes answer normally", async (t) => {
  const sandbox = makeSandbox(t);
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.online = true;
  server.state.droppedCaptiveChecks = 1;

  const run = await runLauncher(sandbox, server);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(server.state.droppedCaptiveChecks, 0);
  assert.equal(readStatus(sandbox).result, "online_no_captive");
  assert.deepEqual(captureRuns(sandbox), []);
  assert.ok(!readCalls(sandbox).some((call) => /^(terminal-notifier|open|osascript) /.test(call)), readCalls(sandbox).join("\n"));
  assert.ok(!fs.existsSync(path.join(sandbox.logs, "public-wifi-handler.generic-backoff")));
});

test("launcher stays quiet when Apple's page keeps failing but no probe shows a portal", async (t) => {
  const sandbox = makeSandbox(t);
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.online = true;
  server.state.droppedCaptiveChecks = 3;

  const run = await runLauncher(sandbox, server);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(server.state.droppedCaptiveChecks, 0);
  assert.equal(readStatus(sandbox).result, "no_portal_window");
  assert.deepEqual(captureRuns(sandbox), []);
  assert.ok(!readCalls(sandbox).some((call) => /^(terminal-notifier|open|osascript) /.test(call)), readCalls(sandbox).join("\n"));
  assert.ok(!fs.existsSync(path.join(sandbox.logs, "public-wifi-handler.generic-backoff")));

  const next = await runLauncher(sandbox, server);
  assert.equal(next.code, 0, next.stderr);
  assert.equal(readStatus(sandbox).result, "online_no_captive");
});

test("launcher still clears a portal that replaces Apple's page while the other probes answer normally", async (t) => {
  const sandbox = makeSandbox(t);
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.replacesCaptivePage = true;

  const run = await runLauncher(sandbox, server);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).result, "browser_accept_success");
  assert.equal(server.state.online, true);
});

test("launcher mints one spare inbox alias while online, then leaves it be", async (t) => {
  const sandbox = makeSandbox(t);
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.online = true;
  const inbox = { PUBLIC_WIFI_INBOX_URL: `${server.origin}/inbox`, PUBLIC_WIFI_INBOX_TOKEN: "test-token" };

  const first = await runLauncher(sandbox, server, inbox);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(readStatus(sandbox).result, "online_no_captive");
  assert.equal(server.state.inbox.creates, 1);
  const aliases = JSON.parse(fs.readFileSync(path.join(sandbox.dir, "data", "aliases.json"), "utf8"));
  assert.equal(aliases.spare.alias, "a1");

  await runLauncher(sandbox, server, { ...inbox, PUBLIC_WIFI_INBOX_TOP_UP_SECONDS: "0" });
  assert.equal(server.state.inbox.creates, 1);
});

test("launcher pushes portal data to the sync repo while online, at most once per interval", async (t) => {
  const sandbox = makeSandbox(t);
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.online = true;
  const remote = path.join(sandbox.dir, "sync-remote.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const recipeDir = path.join(sandbox.dir, "data", "recipes");
  fs.mkdirSync(recipeDir, { recursive: true });
  fs.writeFileSync(path.join(recipeDir, "cafe.example-1.json"), JSON.stringify({ version: 1, fingerprint: "cafe.example-1", steps: [{ action: "click" }] }));

  const first = await runLauncher(sandbox, server, { PUBLIC_WIFI_SYNC_REPO: remote });
  assert.equal(first.code, 0, first.stderr);
  assert.match(execFileSync("git", ["-C", remote, "ls-tree", "-r", "--name-only", "main"], { encoding: "utf8" }), /recipes\/cafe\.example-1\.json/);

  fs.writeFileSync(path.join(recipeDir, "later.example-1.json"), JSON.stringify({ version: 1, fingerprint: "later.example-1", steps: [{ action: "click" }] }));
  await runLauncher(sandbox, server, { PUBLIC_WIFI_SYNC_REPO: remote });
  assert.doesNotMatch(execFileSync("git", ["-C", remote, "ls-tree", "-r", "--name-only", "main"], { encoding: "utf8" }), /later/);
});

test("launcher without an inbox token never calls the inbox", async (t) => {
  const sandbox = makeSandbox(t);
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.online = true;

  await runLauncher(sandbox, server, { PUBLIC_WIFI_INBOX_URL: `${server.origin}/inbox` });
  assert.equal(server.state.inbox.creates, 0);
  assert.ok(!fs.existsSync(path.join(sandbox.dir, "data", "aliases.json")));
});

const WINDOW_OPEN = { pgrep: "exit 0" };
const QUICK_RETRY = { PUBLIC_WIFI_PROBE_RETRY_SECONDS: "3", PUBLIC_WIFI_PROBE_RETRY_INTERVAL: "1" };

test("launcher retries silent probes while the sign-in window is open, then clears the portal", async (t) => {
  const sandbox = makeSandbox(t, WINDOW_OPEN);
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.silentProbesUntil = Date.now() + 1500;

  const run = await runLauncher(sandbox, server, QUICK_RETRY);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).result, "browser_accept_success");
  assert.equal(server.state.online, true);
  assert.ok(!readCalls(sandbox).some((call) => /^osascript /.test(call)), readCalls(sandbox).join("\n"));
});

test("launcher reads the portal address from the sign-in window when probes stay silent", async (t) => {
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  const sandbox = makeSandbox(t, { ...WINDOW_OPEN, osascript: `echo "${server.origin}/portal/click-through"` });
  server.state.silentProbesUntil = Infinity;

  const run = await runLauncher(sandbox, server, QUICK_RETRY);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).result, "browser_accept_success");
  assert.equal(server.state.online, true);
  assert.equal(readCalls(sandbox).filter((call) => /^osascript /.test(call)).length, 1);
  assert.match(fs.readFileSync(path.join(sandbox.logs, "public-wifi-handler.log"), "utf8"), /Read the portal address from the sign-in window/);
});

test("launcher leaves an unreadable sign-in window to the owner when it has no helper to press with", async (t) => {
  const sandbox = makeSandbox(t, {
    ...WINDOW_OPEN,
    osascript: `echo "execution error: System Events got an error: osascript is not allowed assistive access. (-25211)" >&2; exit 1`,
  });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.silentProbesUntil = Infinity;

  const first = await runLauncher(sandbox, server, QUICK_RETRY);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(readStatus(sandbox).result, "portal_window_unidentified");
  assert.equal(server.state.online, false);
  const calls = readCalls(sandbox);
  assert.equal(calls.filter((call) => /^osascript /.test(call)).length, 1);
  assert.ok(calls.some((call) => call.includes("Wi-Fi needs a hand") && call.includes("sign-in window")), calls.join("\n"));
  assert.match(fs.readFileSync(path.join(sandbox.logs, "public-wifi-handler.log"), "utf8"), /without Accessibility permission/);

  const second = await runLauncher(sandbox, server, QUICK_RETRY);
  assert.equal(second.code, 0, second.stderr);
  assert.equal(readStatus(sandbox).result, "portal_window_unidentified");
  assert.equal(readCalls(sandbox).filter((call) => call.includes("Wi-Fi needs a hand")).length, 1);
});

function fakeAccessApp(sandbox) {
  const app = path.join(sandbox.dir, "Public WiFi Handler.app");
  const executable = path.join(app, "Contents", "MacOS", "PublicWiFiHandler");
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), { mode: 0o755 });
  return { PUBLIC_WIFI_ACCESS_APP: app };
}

function accessHelperStub(answers) {
  const cases = Object.entries(answers)
    .map(([flag, answer]) => `  *${flag}*) [ -n "$out" ] && echo "${answer}" > "$out" ;;`)
    .join("\n");
  return `out=""; prev=""
for arg in "$@"; do [ "$prev" = "--stdout" ] && out="$arg"; prev="$arg"; done
case "$*" in
${cases}
  *) [ -n "$out" ] && echo unanswered > "$out" ;;
esac
exit 0`;
}

function pgrepOpensAfter(sandbox, failures) {
  const counter = path.join(sandbox.dir, "pgrep-count");
  return `n=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "${counter}"; [ "$n" -gt ${failures} ]`;
}

test("launcher reads the window address through the Public WiFi Handler helper when it is trusted", async (t) => {
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  const sandbox = makeSandbox(t, { ...WINDOW_OPEN, open: accessHelperStub({ "--portal-url": `${server.origin}/portal/click-through` }) });
  server.state.silentProbesUntil = Infinity;

  const run = await runLauncher(sandbox, server, { ...QUICK_RETRY, ...fakeAccessApp(sandbox) });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).result, "browser_accept_success");
  const calls = readCalls(sandbox);
  assert.ok(calls.some((call) => /^open -n -W -g --stdout .* --args --portal-url$/.test(call)), calls.join("\n"));
  assert.ok(!calls.some((call) => /^osascript /.test(call)), calls.join("\n"));
});

test("launcher asks for sign-in window access once when the helper is not trusted", async (t) => {
  const sandbox = makeSandbox(t, { ...WINDOW_OPEN, open: accessHelperStub({ "--portal-url": "not_trusted", "--check-access": "not_trusted" }) });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.silentProbesUntil = Infinity;
  const env = { ...QUICK_RETRY, ...fakeAccessApp(sandbox) };

  const first = await runLauncher(sandbox, server, env);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(readStatus(sandbox).result, "portal_window_needs_accessibility");
  const calls = readCalls(sandbox);
  assert.ok(!calls.some((call) => /^osascript /.test(call)), calls.join("\n"));
  const notice = calls.find((call) => call.includes("Let Public WiFi Handler control Captive Network Assistant"));
  assert.ok(notice, calls.join("\n"));
  assert.match(notice, /-open x-apple\.systempreferences:\S*Privacy_Accessibility/);
  assert.ok(!notice.includes("-sender"), notice);
  assert.match(fs.readFileSync(path.join(sandbox.logs, "public-wifi-handler.click-url"), "utf8"), /Privacy_Accessibility/);

  await runLauncher(sandbox, server, env);
  assert.equal(readCalls(sandbox).filter((call) => call.includes("Let Public WiFi Handler control")).length, 1);
});

test("launcher takes another look when the sign-in window opens after the probes gave up", async (t) => {
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  const sandbox = makeSandbox(t, { open: accessHelperStub({ "--portal-url": `${server.origin}/portal/click-through` }) });
  fs.writeFileSync(path.join(sandbox.bin, "pgrep"), `#!/bin/sh\n${pgrepOpensAfter(sandbox, 4)}\n`, { mode: 0o755 });
  server.state.silentProbesUntil = Infinity;

  const run = await runLauncher(sandbox, server, { ...QUICK_RETRY, ...fakeAccessApp(sandbox) });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).result, "browser_accept_success");
  assert.match(fs.readFileSync(path.join(sandbox.logs, "public-wifi-handler.log"), "utf8"), /Taking another look/);
});

const ROUTER = {
  route: `echo "   gateway: 192.168.150.1"`,
  arp: `echo "? (192.168.150.1) at 5c:92:5e:e3:db:41 on en0 ifscope [ethernet]"`,
};

function ssidLookups(sandbox) {
  return readCalls(sandbox).filter((call) => /--args --ssid$/.test(call)).length;
}

test("launcher reads the network name through the helper once per router", async (t) => {
  const sandbox = makeSandbox(t, { ...ROUTER, open: accessHelperStub({ "--ssid": "ssid=cafe_Free_Wi-Fi" }) });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.online = true;
  const env = fakeAccessApp(sandbox);

  await runLauncher(sandbox, server, env);
  assert.equal(readStatus(sandbox).ssid, "cafe_Free_Wi-Fi");
  await runLauncher(sandbox, server, env);
  assert.equal(readStatus(sandbox).ssid, "cafe_Free_Wi-Fi");
  assert.equal(ssidLookups(sandbox), 1);
  assert.match(fs.readFileSync(path.join(sandbox.logs, "public-wifi-handler.ssid-cache"), "utf8"), /^5c:92:5e:e3:db:41\tcafe_Free_Wi-Fi\t\d+\n$/);

  await runLauncher(sandbox, server, { ...env, PUBLIC_WIFI_SSID_CACHE_SECONDS: "-1" });
  assert.equal(ssidLookups(sandbox), 2);
});

test("launcher remembers an unreadable network name instead of asking every cycle", async (t) => {
  const sandbox = makeSandbox(t, { ...ROUTER, open: accessHelperStub({ "--ssid": "location_denied" }) });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.online = true;
  const env = fakeAccessApp(sandbox);

  await runLauncher(sandbox, server, env);
  await runLauncher(sandbox, server, env);
  assert.equal(readStatus(sandbox).ssid, "unknown");
  assert.equal(ssidLookups(sandbox), 1);
});

test("launcher treats a tuned network name as a target without any IP range", async (t) => {
  const sandbox = makeSandbox(t, { ...ROUTER, open: accessHelperStub({ "--ssid": "ssid=at_STARBUCKS_Wi2" }) });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());

  const run = await runLauncher(sandbox, server, fakeAccessApp(sandbox));
  assert.equal(run.code, 0, run.stderr);
  assert.match(fs.readFileSync(path.join(sandbox.logs, "public-wifi-handler.log"), "utf8"), /target-like Wi2 network/);
});

test("launcher treats a target network as captive when only Apple's page passes", async (t) => {
  const sandbox = makeSandbox(t, { ...ROUTER, open: accessHelperStub({ "--ssid": "ssid=at_STARBUCKS_Wi2" }) });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.online = true;
  server.state.generalProbesDown = true;

  const run = await runLauncher(sandbox, server, fakeAccessApp(sandbox));
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).result, "portal_detected_but_no_window");
});

const WIFI_DEVICE = {
  ...ROUTER,
  networksetup: `[ "$1" = "-listallhardwareports" ] && printf 'Hardware Port: Wi-Fi\\nDevice: en0\\n'; exit 0`,
  ifconfig: `printf '\\tether fa:36:15:ad:c8:77\\n\\tinet 192.168.150.167 netmask 0xffffff00\\n'`,
};

function networksFile(sandbox) {
  return path.join(sandbox.dir, "data", "networks.tsv");
}

function seedNetwork(sandbox, key, template) {
  fs.mkdirSync(path.dirname(networksFile(sandbox)), { recursive: true });
  fs.writeFileSync(networksFile(sandbox), `${key}\t${template}\t1\n`);
}

test("launcher remembers the cleared portal per network name and router, without this visit's address", async (t) => {
  const sandbox = makeSandbox(t, { ...WIFI_DEVICE, open: accessHelperStub({ "--ssid": "ssid=cafe_Free_Wi-Fi" }) });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.redirectQuery = "?mac=fa:36:15:ad:c8:77&ip=192.168.150.167";

  const run = await runLauncher(sandbox, server, fakeAccessApp(sandbox));
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).result, "browser_accept_success");
  const rows = fs.readFileSync(networksFile(sandbox), "utf8").trim().split("\n").map((line) => line.split("\t").slice(0, 2));
  const template = `${server.origin}/portal/click-through?mac=__CLIENT_MAC__&ip=__CLIENT_IP__`;
  assert.deepEqual(rows, [
    ["router:5c:92:5e:e3:db:41", template],
    ["ssid:cafe_Free_Wi-Fi", template],
  ]);
});

test("launcher reuses the remembered portal with this visit's address when probes stay silent", async (t) => {
  const sandbox = makeSandbox(t, { ...WIFI_DEVICE, open: accessHelperStub({ "--ssid": "ssid=cafe_Free_Wi-Fi" }) });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.silentProbesUntil = Infinity;
  seedNetwork(sandbox, "ssid:cafe_Free_Wi-Fi", `${server.origin}/portal/click-through?ip=__CLIENT_IP__`);

  const run = await runLauncher(sandbox, server, { ...QUICK_RETRY, ...fakeAccessApp(sandbox) });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).result, "browser_accept_success");
  assert.match(
    fs.readFileSync(path.join(sandbox.logs, "public-wifi-handler.log"), "utf8"),
    /Using the portal remembered for this network\. .*location=http:\/\/127\.0\.0\.1:\d+\/portal\/click-through\?ip=192\.168\.150\.167/,
  );
});

test("launcher skips a remembered portal that does not answer and carries on as before", async (t) => {
  const sandbox = makeSandbox(t, { ...WIFI_DEVICE, open: accessHelperStub({ "--ssid": "ssid=cafe_Free_Wi-Fi" }) });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.silentProbesUntil = Infinity;
  seedNetwork(sandbox, "router:5c:92:5e:e3:db:41", "http://127.0.0.1:9/portal");

  const run = await runLauncher(sandbox, server, { ...QUICK_RETRY, ...fakeAccessApp(sandbox) });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).result, "no_portal_window");
  const logFile = path.join(sandbox.logs, "public-wifi-handler.log");
  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "";
  assert.doesNotMatch(log, /Using the portal remembered/);
});

test("launcher forgets a remembered portal that answers but no longer clears, without a notice or backoff", async (t) => {
  const sandbox = makeSandbox(t, { ...WIFI_DEVICE, open: accessHelperStub({ "--ssid": "ssid=cafe_Free_Wi-Fi" }) });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.silentProbesUntil = Infinity;
  seedNetwork(sandbox, "router:5c:92:5e:e3:db:41", `${server.origin}/stale-portal`);

  const first = await runLauncher(sandbox, server, { ...QUICK_RETRY, ...fakeAccessApp(sandbox) });
  assert.equal(first.code, 0, first.stderr);
  assert.equal(readStatus(sandbox).result, "no_portal_window");
  assert.ok(!readCalls(sandbox).some((call) => call.includes("Wi-Fi needs a hand")), readCalls(sandbox).join("\n"));
  assert.ok(!fs.existsSync(path.join(sandbox.logs, "public-wifi-handler.generic-backoff")));
  assert.doesNotMatch(fs.readFileSync(networksFile(sandbox), "utf8"), /router:5c:92:5e:e3:db:41/);

  server.state.silentProbesUntil = 0;
  const second = await runLauncher(sandbox, server, { ...QUICK_RETRY, ...fakeAccessApp(sandbox) });
  assert.equal(second.code, 0, second.stderr);
  assert.equal(readStatus(sandbox).result, "browser_accept_success");
});

test("launcher tries the router's remembered portal, then the network name's", async (t) => {
  const sandbox = makeSandbox(t, { ...WIFI_DEVICE, open: accessHelperStub({ "--ssid": "ssid=cafe_Free_Wi-Fi" }) });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.silentProbesUntil = Infinity;
  fs.mkdirSync(path.dirname(networksFile(sandbox)), { recursive: true });
  fs.writeFileSync(
    networksFile(sandbox),
    `router:5c:92:5e:e3:db:41\thttp://127.0.0.1:9/portal\t1\nssid:cafe_Free_Wi-Fi\t${server.origin}/portal/click-through\t1\n`,
  );

  const run = await runLauncher(sandbox, server, { ...QUICK_RETRY, ...fakeAccessApp(sandbox) });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).result, "browser_accept_success");
  assert.match(fs.readFileSync(path.join(sandbox.logs, "public-wifi-handler.log"), "utf8"), /key=ssid:cafe_Free_Wi-Fi/);
});

test("launcher templates only whole query values, not a portal host that contains the client IP", async (t) => {
  const sandbox = makeSandbox(t, {
    ...WIFI_DEVICE,
    ifconfig: `printf '\\tether fa:36:15:ad:c8:77\\n\\tinet 10.1.1.10 netmask 0xffffff00\\n'`,
    open: accessHelperStub({ "--ssid": "ssid=cafe_Free_Wi-Fi" }),
  });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.redirectQuery = "?gw=10.1.1.100&ip=10.1.1.10";

  const run = await runLauncher(sandbox, server, fakeAccessApp(sandbox));
  assert.equal(run.code, 0, run.stderr);
  assert.match(fs.readFileSync(networksFile(sandbox), "utf8"), /\?gw=10\.1\.1\.100&ip=__CLIENT_IP__\t/);
});

test("launcher still reports success when the portal cannot be remembered", async (t) => {
  const sandbox = makeSandbox(t, { ...WIFI_DEVICE, open: accessHelperStub({ "--ssid": "ssid=cafe_Free_Wi-Fi" }) });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  fs.writeFileSync(
    path.join(sandbox.bin, "mktemp"),
    `#!/bin/sh\ncase "$*" in *networks.tsv*) exit 1 ;; esac\nexec /usr/bin/mktemp "$@"\n`,
    { mode: 0o755 },
  );

  const run = await runLauncher(sandbox, server, fakeAccessApp(sandbox));
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).result, "browser_accept_success");
  assert.ok(readCalls(sandbox).some((call) => call.includes("Wi-Fi Connected")), readCalls(sandbox).join("\n"));
  assert.match(fs.readFileSync(path.join(sandbox.logs, "public-wifi-handler.log"), "utf8"), /Could not remember the portal/);
});

function pauseFile(sandbox) {
  return path.join(sandbox.dir, "data", "pause");
}

function lastSuccess(sandbox) {
  const text = fs.readFileSync(path.join(sandbox.logs, "public-wifi-handler.last-success"), "utf8");
  return Object.fromEntries(text.trim().split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
}

function portalAttempts(sandbox) {
  return readCalls(sandbox).filter((call) => /terminal-notifier|osascript/.test(call));
}

test("launcher records the router and the last portal it cleared, for the menu bar", async (t) => {
  const sandbox = makeSandbox(t, { ...WIFI_DEVICE, open: accessHelperStub({ "--ssid": "ssid=cafe_Free_Wi-Fi" }) });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());

  const run = await runLauncher(sandbox, server, fakeAccessApp(sandbox));
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).router, "5c:92:5e:e3:db:41");
  const success = lastSuccess(sandbox);
  assert.equal(success.method, "browser_accept_success");
  assert.equal(success.ssid, "cafe_Free_Wi-Fi");
  assert.equal(success.router, "5c:92:5e:e3:db:41");
  assert.equal(success.host, "127.0.0.1");
  assert.match(success.epoch, /^\d+$/);
});

test("a timed pause skips runs without touching the portal, then lapses on its own", async (t) => {
  const sandbox = makeSandbox(t, { ...WIFI_DEVICE, open: accessHelperStub({ "--ssid": "ssid=cafe_Free_Wi-Fi" }) });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  const env = fakeAccessApp(sandbox);

  const pause = await runLauncher(sandbox, server, env, ["pause", "600"]);
  assert.equal(pause.code, 0, pause.stderr);
  assert.match(pause.stdout, /^paused until=\d+/);
  assert.equal(readStatus(sandbox).result, "paused");

  const paused = await runLauncher(sandbox, server, env);
  assert.equal(paused.code, 0, paused.stderr);
  assert.equal(readStatus(sandbox).result, "paused");
  assert.match(readStatus(sandbox).detail, /^until=\d+$/);
  assert.deepEqual(portalAttempts(sandbox), []);
  assert.equal(server.state.online, false);

  fs.writeFileSync(pauseFile(sandbox), `until=${Math.floor(Date.now() / 1000) - 1}\n`);
  const lapsed = await runLauncher(sandbox, server, env);
  assert.equal(lapsed.code, 0, lapsed.stderr);
  assert.equal(readStatus(sandbox).result, "browser_accept_success");
  assert.equal(fs.existsSync(pauseFile(sandbox)), false);
});

test("a pause until the next network holds on this network and lifts on another", async (t) => {
  const sandbox = makeSandbox(t, { ...WIFI_DEVICE, open: accessHelperStub({ "--ssid": "ssid=cafe_Free_Wi-Fi" }) });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  const env = fakeAccessApp(sandbox);

  const pause = await runLauncher(sandbox, server, env, ["pause", "next-network"]);
  assert.equal(pause.code, 0, pause.stderr);
  assert.equal(fs.readFileSync(pauseFile(sandbox), "utf8"), "network=router:5c:92:5e:e3:db:41\nnetwork=ssid:cafe_Free_Wi-Fi\n");

  await runLauncher(sandbox, server, env);
  assert.equal(readStatus(sandbox).result, "paused");
  assert.equal(readStatus(sandbox).detail, "until_next_network");

  const elsewhere = makeSandbox(t, {
    ...WIFI_DEVICE,
    arp: `echo "? (192.168.150.1) at 00:11:22:33:44:55 on en0 ifscope [ethernet]"`,
    open: accessHelperStub({ "--ssid": "ssid=station_Free" }),
  });
  fs.cpSync(path.join(sandbox.dir, "data"), path.join(elsewhere.dir, "data"), { recursive: true });
  const moved = await runLauncher(elsewhere, server, fakeAccessApp(elsewhere));
  assert.equal(moved.code, 0, moved.stderr);
  assert.equal(readStatus(elsewhere).result, "browser_accept_success");
  assert.equal(fs.existsSync(pauseFile(elsewhere)), false);
});

test("resuming puts back the result from before the pause, so a once-only notice stays sent", async (t) => {
  const sandbox = makeSandbox(t, WIFI_DEVICE);
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  fs.writeFileSync(path.join(sandbox.logs, "public-wifi-handler.status"), "time=x\nssid=unknown\nresult=portal_window_unidentified\n");

  await runLauncher(sandbox, server, {}, ["pause", "600"]);
  await runLauncher(sandbox, server);
  assert.equal(readStatus(sandbox).previous, "portal_window_unidentified");

  const resume = await runLauncher(sandbox, server, {}, ["resume"]);
  assert.equal(resume.code, 0, resume.stderr);
  assert.equal(resume.stdout.trim(), "resumed");
  assert.equal(readStatus(sandbox).result, "portal_window_unidentified");
  assert.equal(readStatus(sandbox).previous, undefined);
  assert.equal(fs.existsSync(pauseFile(sandbox)), false);
});

test("forget-network drops only this network's remembered portal", async (t) => {
  const sandbox = makeSandbox(t, { ...WIFI_DEVICE, open: accessHelperStub({ "--ssid": "ssid=cafe_Free_Wi-Fi" }) });
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  fs.mkdirSync(path.dirname(networksFile(sandbox)), { recursive: true });
  fs.writeFileSync(
    networksFile(sandbox),
    "router:5c:92:5e:e3:db:41\thttp://a/\t1\nssid:cafe_Free_Wi-Fi\thttp://a/\t1\nssid:other\thttp://b/\t1\n",
  );

  const run = await runLauncher(sandbox, server, fakeAccessApp(sandbox), ["forget-network"]);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.stdout.trim(), "forgot router:5c:92:5e:e3:db:41,ssid:cafe_Free_Wi-Fi");
  assert.equal(fs.readFileSync(networksFile(sandbox), "utf8"), "ssid:other\thttp://b/\t1\n");
  assert.deepEqual(fs.readdirSync(path.dirname(networksFile(sandbox))), ["networks.tsv"]);
});

test("launcher refuses an unknown command or a pause it cannot place", async (t) => {
  const sandbox = makeSandbox(t);
  const server = await startPortalServer("click-through");
  t.after(() => server.close());

  const unknown = await runLauncher(sandbox, server, {}, ["sleep"]);
  assert.equal(unknown.code, 64);
  assert.match(unknown.stderr, /usage:/);

  const nowhere = await runLauncher(sandbox, server, {}, ["pause", "next-network"]);
  assert.equal(nowhere.code, 1);
  assert.match(nowhere.stderr, /Cannot tell which network/);
  assert.equal(fs.existsSync(pauseFile(sandbox)), false);
});

function withWindowHelper(sandbox, server, page) {
  const pageFile = path.join(sandbox.dir, "window-page.json");
  fs.writeFileSync(pageFile, JSON.stringify(page));
  const stub = `out=""; prev=""
for arg in "$@"; do [ "$prev" = "--stdout" ] && out="$arg"; prev="$arg"; done
case "$*" in
  *--window-controls*) cat "${pageFile}" > "$out" ;;
  *--press-control*) curl -s -o /dev/null -X POST -d go=1 "${server.origin}/login"; echo pressed > "$out" ;;
  *--portal-url*) echo no_url > "$out" ;;
  *) echo unanswered > "$out" ;;
esac
exit 0`;
  fs.writeFileSync(path.join(sandbox.bin, "open"), `#!/bin/sh\nprintf '%s\\n' "open $*" >> "${sandbox.calls}"\n${stub}\n`, { mode: 0o755 });
  return { ...fakeAccessApp(sandbox), PUBLIC_WIFI_WINDOW_PRESS_SETTLE_SECONDS: "0" };
}

const START_SERVICE_WINDOW = {
  url: "https://www.fgnwifi.jp/",
  bodyText: 'The service will start by clicking the "Start Service" button, and it is also considered that you have agreed to our terms of use.',
  controls: [{ index: 0, role: "AXButton", label: "Start Service", id: "", enabled: true }],
};

test("launcher presses the portal button in the sign-in window when the headless click does not clear it", async (t) => {
  const server = await startPortalServer("still-captive");
  t.after(() => server.close());
  const sandbox = makeSandbox(t, WINDOW_OPEN);

  const run = await runLauncher(sandbox, server, withWindowHelper(sandbox, server, START_SERVICE_WINDOW));
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).result, "window_press_success");
  assert.equal(server.state.online, true);
  assert.match(fs.readFileSync(path.join(sandbox.logs, "public-wifi-handler.last-success"), "utf8"), /method=window_press_success/);
  const calls = readCalls(sandbox);
  assert.ok(calls.some((call) => /--args --press-control 0 Start Service$/.test(call)), calls.join("\n"));
  assert.ok(!calls.some((call) => /^osascript /.test(call)), calls.join("\n"));
});

test("launcher presses in an unreadable sign-in window instead of leaving it to the owner", async (t) => {
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.silentProbesUntil = Infinity;
  const sandbox = makeSandbox(t, WINDOW_OPEN);

  const run = await runLauncher(sandbox, server, { ...QUICK_RETRY, ...withWindowHelper(sandbox, server, START_SERVICE_WINDOW) });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).result, "window_press_success");
  assert.equal(server.state.online, true);
  const connected = readCalls(sandbox).find((call) => call.startsWith("terminal-notifier") && call.includes("Wi-Fi Connected"));
  assert.ok(connected, readCalls(sandbox).join("\n"));
  assert.ok(connected.includes("-sender com."), connected);
  assert.ok(!connected.includes("-open"), connected);
});

test("launcher never presses in a sign-in window that asks for a password", async (t) => {
  const server = await startPortalServer("click-through");
  t.after(() => server.close());
  server.state.silentProbesUntil = Infinity;
  const sandbox = makeSandbox(t, WINDOW_OPEN);
  const page = {
    bodyText: "Sign in to continue",
    controls: [
      { index: 0, role: "AXTextField", label: "", type: "password", placeholder: "Password", enabled: true },
      { index: 1, role: "AXButton", label: "Connect", enabled: true },
    ],
  };

  const run = await runLauncher(sandbox, server, { ...QUICK_RETRY, ...withWindowHelper(sandbox, server, page) });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readStatus(sandbox).result, "portal_window_blocked");
  assert.equal(server.state.online, false);
  const calls = readCalls(sandbox);
  assert.ok(!calls.some((call) => /--press-control/.test(call)), calls.join("\n"));
  assert.ok(calls.some((call) => call.includes("asks for a password")), calls.join("\n"));
});
