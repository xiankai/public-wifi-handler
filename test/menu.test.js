const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { ROOT } = require("./support/portal-server");

const hasSwift = (() => {
  try {
    execFileSync("swiftc", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

let binary;

test.before(() => {
  if (!hasSwift) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "menu-binary-"));
  binary = path.join(dir, "PublicWiFiHandler");
  execFileSync("swiftc", ["-o", binary, path.join(ROOT, "helper", "PublicWiFiHandler.swift")], { stdio: "ignore" });
});

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "menu-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logs = path.join(dir, "logs");
  const data = path.join(dir, "data");
  fs.mkdirSync(logs);
  fs.mkdirSync(path.join(data, "recipes"), { recursive: true });
  const config = path.join(dir, "config");
  fs.writeFileSync(config, 'PUBLIC_WIFI_INBOX_KEYCHAIN_SERVICE=""\n');
  return {
    logs,
    data,
    config,
    write(name, text) {
      fs.writeFileSync(path.join(logs, name), text);
    },
    menu() {
      return execFileSync(binary, ["--menu-text"], {
        env: { HOME: dir, PUBLIC_WIFI_LOG_DIR: logs, PUBLIC_WIFI_DATA_DIR: data, PUBLIC_WIFI_CONFIG_FILE: config },
        encoding: "utf8",
      }).split("\n");
    },
  };
}

const skip = !hasSwift && "swiftc is not installed";

test("menu shows an online network, the last portal cleared and what is remembered for it", { skip }, (t) => {
  const box = sandbox(t);
  box.write("public-wifi-handler.status", "time=2026-12-07 17:46:07\nssid=cafe_Free\nrouter=5c:92:5e:e3:db:41\nresult=online_no_captive\n");
  box.write(
    "public-wifi-handler.last-success",
    `time=x\nepoch=${Math.floor(Date.now() / 1000) - 7200}\nssid=cafe_Free\nrouter=5c:92:5e:e3:db:41\nmethod=recipe_replay_success\nhost=portal.example\n`,
  );
  fs.writeFileSync(
    path.join(box.data, "networks.tsv"),
    "router:5c:92:5e:e3:db:41\thttp://portal.example/login?mac=__CLIENT_MAC__\t1\nssid:cafe_Free\thttp://portal.example/login\t1\nssid:elsewhere\thttp://other.example/\t1\n",
  );
  fs.writeFileSync(path.join(box.data, "recipes", "portal.example-abc.json"), "{}");
  fs.writeFileSync(path.join(box.data, "recipes", "other.example-def.json"), "{}");

  const menu = box.menu();
  assert.equal(menu[0], "Online · cafe_Free · 17:46");
  assert.equal(menu[1], "Last portal: portal.example — replayed a saved recipe, 2 hours ago");
  assert.ok(menu.includes("This network: portal.example · 1 recipe"), menu.join("\n"));
  assert.ok(!menu.some((line) => line.includes("other.example")), menu.join("\n"));
  assert.ok(menu.includes("[Forget This Network]"), menu.join("\n"));
  assert.ok(menu.includes("Pause ▸"), menu.join("\n"));
  assert.ok(menu.includes("Local model: not set · Inbox: not set"), menu.join("\n"));
});

test("menu says why it needs a hand", { skip }, (t) => {
  const box = sandbox(t);
  box.write("public-wifi-handler.status", "time=2026-12-07 09:05:00\nssid=station\nrouter=unknown\nresult=portal_window_unidentified\n");
  const menu = box.menu();
  assert.equal(menu[0], "Needs a hand · station · 09:05");
  assert.equal(menu[1], "Finish it in Apple's sign-in window");
  assert.ok(menu.includes("This network: nothing remembered"), menu.join("\n"));
  assert.ok(menu.includes("[Forget This Network] (disabled)"), menu.join("\n"));
});

test("menu offers Resume while paused, with the time the pause ends", { skip }, (t) => {
  const box = sandbox(t);
  const until = new Date(2030, 0, 1, 18, 30);
  box.write(
    "public-wifi-handler.status",
    `time=x\nssid=cafe\nrouter=unknown\nresult=paused\ndetail=until=${Math.floor(until.getTime() / 1000)}\nprevious=online_no_captive\n`,
  );
  let menu = box.menu();
  assert.equal(menu[0], "Paused until 18:30");
  assert.ok(menu.includes("[Resume]"), menu.join("\n"));
  assert.ok(!menu.includes("Pause ▸"), menu.join("\n"));

  box.write("public-wifi-handler.status", "time=x\nssid=cafe\nrouter=unknown\nresult=paused\ndetail=until_next_network\n");
  menu = box.menu();
  assert.equal(menu[0], "Paused until you join another network");
});

test("menu reports an agent that has stopped checking, or never has", { skip }, (t) => {
  const box = sandbox(t);
  assert.equal(box.menu()[0], "Waiting for the first check");

  box.write("public-wifi-handler.status", "time=2026-12-07 10:00:00\nssid=cafe\nrouter=unknown\nresult=online_no_captive\n");
  const old = new Date(Date.now() - 10 * 60 * 1000);
  fs.utimesSync(path.join(box.logs, "public-wifi-handler.status"), old, old);
  assert.equal(box.menu()[0], "Agent not running · last check 10:00");
});

test("menu shows the local model and inbox as set from the config file", { skip }, (t) => {
  const box = sandbox(t);
  fs.writeFileSync(
    box.config,
    'export PUBLIC_WIFI_LLM_URL="http://127.0.0.1:8080/v1"\nPUBLIC_WIFI_INBOX_URL=https://inbox.example.com\nPUBLIC_WIFI_INBOX_TOKEN=abc\n',
  );
  assert.ok(box.menu().includes("Local model: set · Inbox: set"));

  fs.writeFileSync(box.config, 'PUBLIC_WIFI_INBOX_URL=https://inbox.example.com\nPUBLIC_WIFI_INBOX_KEYCHAIN_SERVICE=""\n');
  assert.ok(box.menu().includes("Local model: not set · Inbox: not set"));
});
