const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { ROOT } = require("./support/portal-server");

const macOnly = { skip: process.platform !== "darwin" && "install.sh runs on macOS only" };
const INSTALL_INPUTS = ["install.sh", "public-wifi-handler", "public-wifi-handler-browser-accept.js", "package.json", "lib", "helper"];
const SYSTEM_COMMANDS = ["launchctl", "tccutil", "open", "pkill", "security", "codesign", "npm", "npx"];

function writeStub(bin, name, body) {
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

function linkSystemToolsExceptSwiftc(dir) {
  fs.mkdirSync(dir);
  for (const source of ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]) {
    for (const name of fs.readdirSync(source)) {
      const link = path.join(dir, name);
      if (name !== "swiftc" && !fs.existsSync(link)) fs.symlinkSync(path.join(source, name), link);
    }
  }
}

function makeSandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "install-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sandbox = { root: path.join(dir, "root"), home: path.join(dir, "home"), bin: path.join(dir, "bin"), temp: path.join(dir, "temp"), tools: path.join(dir, "tools") };
  for (const name of ["root", "home", "bin", "temp"]) fs.mkdirSync(sandbox[name]);
  for (const input of INSTALL_INPUTS) fs.cpSync(path.join(ROOT, input), path.join(sandbox.root, input), { recursive: true });
  const installer = path.join(sandbox.root, "install.sh");
  const source = fs.readFileSync(installer, "utf8");
  const withoutLaunchServices = source.replace(/^LSREGISTER=.*$/m, 'LSREGISTER="/usr/bin/true"');
  assert.notEqual(withoutLaunchServices, source);
  fs.writeFileSync(installer, withoutLaunchServices);
  for (const name of SYSTEM_COMMANDS) writeStub(sandbox.bin, name, "exit 0");
  writeStub(sandbox.bin, "mktemp", `[ "$1" = "-d" ] && exec /usr/bin/mktemp -d "${sandbox.temp}/build.XXXXXX"\nexec /usr/bin/mktemp "$@"`);
  linkSystemToolsExceptSwiftc(sandbox.tools);
  sandbox.app = path.join(sandbox.home, ".local/share/public-wifi-handler/Public WiFi Handler.app");
  sandbox.executable = path.join(sandbox.app, "Contents/MacOS/PublicWiFiHandler");
  return sandbox;
}

function installWorkingApp(sandbox) {
  fs.mkdirSync(path.dirname(sandbox.executable), { recursive: true });
  fs.writeFileSync(sandbox.executable, "#!/bin/sh\necho working app\n", { mode: 0o755 });
}

function runInstaller(sandbox) {
  return spawnSync("/bin/zsh", ["-f", path.join(sandbox.root, "install.sh")], {
    encoding: "utf8",
    timeout: 60000,
    env: { HOME: sandbox.home, USER: "install-test", PATH: `${sandbox.bin}:${sandbox.tools}`, TMPDIR: sandbox.temp },
  });
}

const FAILURES = {
  "the helper fails to compile": { prepare: (sandbox) => writeStub(sandbox.bin, "swiftc", '[ "$1" = "--version" ] && exit 0\nexit 1'), message: /Compiling the Accessibility helper failed/ },
  "swiftc is missing": { prepare: () => {}, message: /swiftc is missing/ },
};

for (const [failure, { prepare, message }] of Object.entries(FAILURES)) {
  test(`installer keeps the installed app when ${failure}`, macOnly, (t) => {
    const sandbox = makeSandbox(t);
    prepare(sandbox);
    installWorkingApp(sandbox);

    const run = runInstaller(sandbox);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stderr, message);
    assert.match(run.stderr, /left as it was/);
    assert.equal(fs.readFileSync(sandbox.executable, "utf8"), "#!/bin/sh\necho working app\n");
    assert.deepEqual(fs.readdirSync(sandbox.temp), []);
  });

  test(`installer falls back to the click handler when ${failure} and no app was installed`, macOnly, (t) => {
    const sandbox = makeSandbox(t);
    prepare(sandbox);

    const run = runInstaller(sandbox);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stderr, message);
    assert.match(fs.readFileSync(sandbox.executable, "utf8"), /public-wifi-handler\.click-url/);
    assert.deepEqual(fs.readdirSync(sandbox.temp), []);
  });
}

test("installer puts the app back when signing fails", macOnly, (t) => {
  const sandbox = makeSandbox(t);
  writeStub(sandbox.bin, "swiftc", '[ "$1" = "--version" ] && exit 0\nprintf "#!/bin/sh\\n" > "$3"\nchmod +x "$3"');
  writeStub(sandbox.bin, "codesign", "exit 1");
  installWorkingApp(sandbox);

  const run = runInstaller(sandbox);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /Signing Public WiFi Handler\.app failed/);
  assert.equal(fs.readFileSync(sandbox.executable, "utf8"), "#!/bin/sh\necho working app\n");
  assert.deepEqual(fs.readdirSync(sandbox.temp), []);
});
