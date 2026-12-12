const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { syncData, lastTouched } = require("../lib/sync");

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function bareRepo(t) {
  const dir = tempDir(t, "sync-remote-");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", dir]);
  return dir;
}

function mac(t, repo) {
  const dir = tempDir(t, "sync-mac-");
  return {
    repo,
    branch: "main",
    checkout: path.join(dir, "sync"),
    recipeDir: path.join(dir, "recipes"),
    aliasFile: path.join(dir, "aliases.json"),
    networksFile: path.join(dir, "networks.tsv"),
  };
}

const writeJson = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
};
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const recipe = (fingerprint, lastSuccessAt, steps = [{ action: "click", label: "Go" }]) => ({
  version: 1,
  fingerprint,
  host: fingerprint.split("-")[0],
  steps,
  recordedAt: "2026-12-01T00:00:00.000Z",
  lastSuccessAt,
});
const inbox = (alias) => ({ alias, address: `${alias}@mail.example.com`, fingerprints: ["f"], assignedAt: "2026-12-01T00:00:00.000Z" });

test("a second Mac restores recipes, portal aliases and remembered networks from the sync repo", (t) => {
  const repo = bareRepo(t);
  const first = mac(t, repo);
  writeJson(path.join(first.recipeDir, "cafe.example-abc.json"), recipe("cafe.example-abc", "2026-12-02T00:00:00.000Z"));
  writeJson(first.aliasFile, { spare: { alias: "spare1", address: "spare1@mail.example.com" }, portals: { "cafe.example": inbox("p1") }, lastMintAttemptAt: 0 });
  fs.writeFileSync(first.networksFile, "ssid:Cafe\thttp://cafe.example/login\t1765000000\n");

  assert.equal(syncData(first).state, "pushed");
  assert.equal(syncData(first).state, "unchanged");

  const second = mac(t, repo);
  const result = syncData(second);
  assert.equal(result.recipes.imported, 1);
  assert.equal(result.aliases.imported, 1);
  assert.equal(result.networks.restored, true);
  assert.equal(readJson(path.join(second.recipeDir, "cafe.example-abc.json")).lastSuccessAt, "2026-12-02T00:00:00.000Z");
  const aliases = readJson(second.aliasFile);
  assert.equal(aliases.portals["cafe.example"].alias, "p1");
  assert.equal(aliases.spare, undefined);
  assert.match(fs.readFileSync(second.networksFile, "utf8"), /ssid:Cafe/);
  assert.ok(!fs.readFileSync(path.join(second.checkout, "aliases.json"), "utf8").includes("spare1"));
});

test("both Macs' recipes end up on both, and the more recently used copy of one recipe wins", (t) => {
  const repo = bareRepo(t);
  const first = mac(t, repo);
  const second = mac(t, repo);
  writeJson(path.join(first.recipeDir, "a.example-1.json"), recipe("a.example-1", "2026-12-01T00:00:00.000Z"));
  writeJson(path.join(first.recipeDir, "shared.example-1.json"), recipe("shared.example-1", "2026-12-05T00:00:00.000Z", [{ action: "click", label: "New" }]));
  writeJson(path.join(second.recipeDir, "b.example-1.json"), recipe("b.example-1", "2026-12-01T00:00:00.000Z"));
  writeJson(path.join(second.recipeDir, "shared.example-1.json"), recipe("shared.example-1", "2026-12-03T00:00:00.000Z", [{ action: "click", label: "Old" }]));

  syncData(first);
  syncData(second);
  syncData(first);

  for (const side of [first, second]) {
    assert.deepEqual(fs.readdirSync(side.recipeDir).sort(), ["a.example-1.json", "b.example-1.json", "shared.example-1.json"]);
    assert.equal(readJson(path.join(side.recipeDir, "shared.example-1.json")).steps[0].label, "New");
  }
});

test("two Macs settle on the alias each portal host was given first", (t) => {
  const repo = bareRepo(t);
  const first = mac(t, repo);
  const second = mac(t, repo);
  writeJson(first.aliasFile, { spare: { alias: "s1" }, portals: { "city.example": { ...inbox("later"), assignedAt: "2026-12-05T00:00:00.000Z" } } });
  writeJson(second.aliasFile, { portals: { "city.example": { ...inbox("earlier"), assignedAt: "2026-12-02T00:00:00.000Z" }, "other.example": inbox("o1") } });

  syncData(first);
  syncData(second);
  syncData(first);
  assert.equal(syncData(second).state, "unchanged");
  assert.equal(syncData(first).state, "unchanged");

  for (const side of [first, second]) {
    assert.equal(readJson(side.aliasFile).portals["city.example"].alias, "earlier");
    assert.equal(readJson(side.aliasFile).portals["other.example"].alias, "o1");
  }
  assert.equal(readJson(first.aliasFile).spare.alias, "s1");
});

test("a network forgotten on this Mac stays forgotten after a sync", (t) => {
  const repo = bareRepo(t);
  const first = mac(t, repo);
  fs.mkdirSync(path.dirname(first.networksFile), { recursive: true });
  fs.writeFileSync(first.networksFile, "ssid:Cafe\thttp://cafe.example/login\t1765000000\nssid:Hotel\thttp://hotel.example/\t1765000000\n");
  syncData(first);

  fs.writeFileSync(first.networksFile, "ssid:Hotel\thttp://hotel.example/\t1765000000\n");
  syncData(first);
  assert.doesNotMatch(fs.readFileSync(first.networksFile, "utf8"), /Cafe/);
  const backup = execFileSync("git", ["-C", repo, "ls-tree", "--name-only", "main", "networks/"], { encoding: "utf8" }).trim();
  assert.doesNotMatch(execFileSync("git", ["-C", repo, "show", `main:${backup}`], { encoding: "utf8" }), /Cafe/);
});

test("two Macs each keep their own portal memory backup, and a fresh Mac gets the newest entry per network", (t) => {
  const repo = bareRepo(t);
  const first = mac(t, repo);
  const second = mac(t, repo);
  fs.mkdirSync(path.dirname(first.networksFile), { recursive: true });
  fs.mkdirSync(path.dirname(second.networksFile), { recursive: true });
  fs.writeFileSync(first.networksFile, "ssid:Cafe\thttp://old.example/\t100\n");
  fs.writeFileSync(second.networksFile, "ssid:Cafe\thttp://new.example/\t200\nssid:Hotel\thttp://hotel.example/\t150\n");
  syncData(first);
  syncData(second);
  assert.equal(syncData(first).state, "unchanged");
  assert.equal(syncData(second).state, "unchanged");

  const fresh = mac(t, repo);
  assert.equal(syncData(fresh).networks.restored, true);
  assert.equal(fs.readFileSync(fresh.networksFile, "utf8"), "ssid:Cafe\thttp://new.example/\t200\nssid:Hotel\thttp://hotel.example/\t150\n");
});

test("a push the remote refused is pushed on the next sync", (t) => {
  const repo = bareRepo(t);
  const hook = path.join(repo, "hooks", "pre-receive");
  fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const first = mac(t, repo);
  writeJson(path.join(first.recipeDir, "a.example-1.json"), recipe("a.example-1", "2026-12-01T00:00:00.000Z"));
  assert.equal(syncData(first).state, "failed");

  fs.rmSync(hook);
  assert.equal(syncData(first).state, "pushed");
  assert.match(execFileSync("git", ["-C", repo, "ls-tree", "-r", "--name-only", "main"], { encoding: "utf8" }), /recipes\/a\.example-1\.json/);
});

test("an unreachable repo reports a failure and leaves the local data alone", (t) => {
  const first = mac(t, path.join(os.tmpdir(), "no-such-sync-repo.git"));
  writeJson(path.join(first.recipeDir, "a.example-1.json"), recipe("a.example-1", "2026-12-01T00:00:00.000Z"));
  const result = syncData(first);
  assert.equal(result.state, "failed");
  assert.ok(fs.existsSync(path.join(first.recipeDir, "a.example-1.json")));
  assert.equal(syncData({ ...first, repo: "" }).state, "off");
});

test("a recipe's last use is its latest success, failure or recording", () => {
  assert.equal(lastTouched({ recordedAt: "2026-12-01T00:00:00Z", lastFailureAt: "2026-12-04T00:00:00Z", lastSuccessAt: "2026-12-02T00:00:00Z" }), Date.parse("2026-12-04T00:00:00Z"));
  assert.equal(lastTouched(null), 0);
});
