const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");

const GIT_TIMEOUT_MS = 30000;
const IDENTITY = ["-c", "user.name=public-wifi-handler", "-c", "user.email=public-wifi-handler@localhost", "-c", "commit.gpgsign=false"];

function readSyncOptions(env = process.env) {
  return {
    repo: env.PUBLIC_WIFI_SYNC_REPO || "",
    branch: env.PUBLIC_WIFI_SYNC_BRANCH || "main",
    checkout: env.PUBLIC_WIFI_SYNC_DIR || "",
    recipeDir: env.PUBLIC_WIFI_RECIPE_DIR || "",
    aliasFile: env.PUBLIC_WIFI_ALIAS_FILE || "",
    networksFile: env.PUBLIC_WIFI_NETWORKS_FILE || "",
  };
}

function git(dir, args) {
  return execFileSync("git", [...IDENTITY, ...args], {
    cwd: dir,
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || "ssh -o BatchMode=yes" },
  });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeAtomically(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text, mode ? { mode } : undefined);
  fs.renameSync(temp, file);
}

const asJson = (data) => `${JSON.stringify(data, null, 2)}\n`;

function lastTouched(recipe) {
  return [recipe?.lastSuccessAt, recipe?.lastFailureAt, recipe?.recordedAt]
    .map((stamp) => Date.parse(stamp || "") || 0)
    .reduce((latest, stamp) => Math.max(latest, stamp), 0);
}

function recipeFiles(dir) {
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
}

function mergeRecipes(localDir, remoteDir) {
  let imported = 0;
  for (const name of recipeFiles(remoteDir)) {
    const remote = readJson(path.join(remoteDir, name), null);
    if (!remote?.fingerprint || `${remote.fingerprint}.json` !== name) continue;
    const local = readJson(path.join(localDir, name), null);
    if (local && lastTouched(local) >= lastTouched(remote)) continue;
    writeAtomically(path.join(localDir, name), asJson(remote));
    imported += 1;
  }
  fs.rmSync(remoteDir, { recursive: true, force: true });
  fs.mkdirSync(remoteDir, { recursive: true });
  const names = recipeFiles(localDir);
  for (const name of names) fs.copyFileSync(path.join(localDir, name), path.join(remoteDir, name));
  return { imported, total: names.length };
}

function firstAssigned(a, b) {
  const stamp = (portal) => Date.parse(portal.assignedAt || "") || Number.MAX_SAFE_INTEGER;
  if (stamp(a) !== stamp(b)) return stamp(a) < stamp(b) ? a : b;
  return String(a.alias) <= String(b.alias) ? a : b;
}

function mergeAliases(aliasFile, remoteFile) {
  const local = readJson(aliasFile, {});
  const localPortals = local.portals || {};
  const remotePortals = readJson(remoteFile, {}).portals || {};
  const portals = { ...remotePortals };
  for (const [host, portal] of Object.entries(localPortals)) {
    portals[host] = remotePortals[host] ? firstAssigned(portal, remotePortals[host]) : portal;
  }
  const changedHosts = Object.keys(portals).filter((host) => localPortals[host] !== portals[host]);
  if (changedHosts.length > 0) writeAtomically(aliasFile, asJson({ ...local, portals }), 0o600);
  writeAtomically(remoteFile, asJson({ portals }));
  return { imported: changedHosts.length, total: Object.keys(portals).length };
}

function machineId(checkout) {
  const file = `${checkout}.id`;
  try {
    const id = fs.readFileSync(file, "utf8").trim();
    if (/^[a-f0-9]{16}$/.test(id)) return id;
  } catch {}
  const id = crypto.randomBytes(8).toString("hex");
  writeAtomically(file, `${id}\n`);
  return id;
}

function newestPerKey(texts) {
  const rows = new Map();
  for (const line of texts.join("\n").split("\n")) {
    const [key, template, stamp] = line.split("\t");
    if (!key || !template) continue;
    const previous = rows.get(key);
    if (!previous || Number(stamp) > Number(previous.split("\t")[2])) rows.set(key, line);
  }
  return [...rows.values()].map((line) => `${line}\n`).join("");
}

function mergeNetworks(networksFile, remoteDir, id) {
  fs.mkdirSync(remoteDir, { recursive: true });
  if (fs.existsSync(networksFile)) {
    fs.copyFileSync(networksFile, path.join(remoteDir, `${id}.tsv`));
    return { restored: false };
  }
  const backups = fs.readdirSync(remoteDir).filter((name) => name.endsWith(".tsv"));
  if (backups.length === 0) return { restored: false };
  writeAtomically(networksFile, newestPerKey(backups.map((name) => fs.readFileSync(path.join(remoteDir, name), "utf8"))));
  return { restored: true };
}

function prepareCheckout(options) {
  const { checkout, repo, branch } = options;
  if (!fs.existsSync(path.join(checkout, ".git"))) {
    fs.mkdirSync(checkout, { recursive: true });
    git(checkout, ["init", "-q", "-b", branch]);
    git(checkout, ["remote", "add", "origin", repo]);
  } else {
    git(checkout, ["remote", "set-url", "origin", repo]);
  }
  git(checkout, ["fetch", "-q", "origin"]);
  if (revision(checkout, `origin/${branch}`)) {
    git(checkout, ["checkout", "-q", "-B", branch, `origin/${branch}`]);
    git(checkout, ["reset", "-q", "--hard", `origin/${branch}`]);
  }
  git(checkout, ["clean", "-q", "-fdx"]);
}

function revision(checkout, ref) {
  try {
    return git(checkout, ["rev-parse", "--verify", "-q", ref]).trim();
  } catch {
    return "";
  }
}

function aheadOfRemote(checkout, branch) {
  const head = revision(checkout, "HEAD");
  return Boolean(head) && head !== revision(checkout, `origin/${branch}`);
}

function syncOnce(options) {
  const { checkout, branch } = options;
  prepareCheckout(options);
  const recipes = mergeRecipes(options.recipeDir, path.join(checkout, "recipes"));
  const aliases = mergeAliases(options.aliasFile, path.join(checkout, "aliases.json"));
  const networks = mergeNetworks(options.networksFile, path.join(checkout, "networks"), machineId(checkout));
  git(checkout, ["add", "-A"]);
  if (git(checkout, ["status", "--porcelain"]).trim() !== "") git(checkout, ["commit", "-q", "-m", "Sync portal data"]);
  if (!aheadOfRemote(checkout, branch)) return { state: "unchanged", recipes, aliases, networks };
  git(checkout, ["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
  return { state: "pushed", recipes, aliases, networks };
}

function firstLine(error) {
  return String(error.stderr || error.message || error).trim().split("\n").pop();
}

function syncData(options) {
  if (!options.repo || !options.checkout || !options.recipeDir || !options.aliasFile || !options.networksFile) {
    return { state: "off" };
  }
  try {
    return syncOnce(options);
  } catch (first) {
    try {
      return { ...syncOnce(options), retried: firstLine(first) };
    } catch (error) {
      return { state: "failed", reason: firstLine(error) };
    }
  }
}

module.exports = { readSyncOptions, syncData, lastTouched };
