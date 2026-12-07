const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const DEFAULT_KEYCHAIN_SERVICES = ["public-wifi-handler-inbox", "annoying-wifi-inbox"];
const MINT_RETRY_MS = 60 * 60 * 1000;
const POLL_MS = 3000;
const SUBMIT_SLACK_MS = 5000;

const CONFIRM_HINT = /confirm|verif|activat|auth|regist|valid|login|connect|access|token|本登録|認証|登録/i;
const NOT_CONFIRM = /unsubscribe|opt-?out|privacy|policy|terms|help|faq|support|contact|facebook|twitter|instagram|youtube|line\.me|apple\.com|google\.|\.(png|jpe?g|gif|svg)(\?|$)/i;

class InboxError extends Error {}

function keychainToken(service) {
  if (!service) return "";
  try {
    return execFileSync("security", ["find-generic-password", "-s", service, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function configuredKeychainToken(env) {
  const configured = env.PUBLIC_WIFI_INBOX_KEYCHAIN_SERVICE;
  if (configured !== undefined) return keychainToken(configured);
  return DEFAULT_KEYCHAIN_SERVICES.map(keychainToken).find(Boolean) || "";
}

function inboxConfigured(options) {
  return Boolean(options?.url && options?.token && options?.aliasFile);
}

function readInboxOptions(env, recipeDir) {
  const token = env.PUBLIC_WIFI_INBOX_TOKEN || configuredKeychainToken(env);
  const aliasFile = env.PUBLIC_WIFI_ALIAS_FILE || (recipeDir ? path.join(path.dirname(recipeDir), "aliases.json") : "");
  return {
    url: (env.PUBLIC_WIFI_INBOX_URL || "").replace(/\/+$/, ""),
    token,
    aliasFile,
    waitMs: Number.parseInt(env.PUBLIC_WIFI_INBOX_WAIT_MS || "", 10) || 120000,
  };
}

function createClient({ url, token }) {
  async function call(method, route) {
    let response;
    try {
      response = await fetch(`${url}${route}`, {
        method,
        redirect: "manual",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(5000),
      });
    } catch (error) {
      throw new InboxError(`inbox unreachable: ${error.cause?.code || error.name}`);
    }
    if (!response.ok) throw new InboxError(`inbox ${method} ${route.split("/")[1]} -> HTTP ${response.status}`);
    return response.json();
  }

  return {
    create: () => call("POST", "/inboxes"),
    list: (alias, sinceMs) => call("GET", `/inboxes/${encodeURIComponent(alias)}/messages?since=${sinceMs}`),
    get: (id) => call("GET", `/messages/${encodeURIComponent(id)}`),
  };
}

function createAliasStore(file) {
  function load() {
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      return { spare: data.spare || null, portals: data.portals || {}, lastMintAttemptAt: data.lastMintAttemptAt || 0 };
    } catch {
      return { spare: null, portals: {}, lastMintAttemptAt: 0 };
    }
  }

  function save(data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temp, file);
    return data;
  }

  return { load, save };
}

function asInbox({ alias, address }) {
  return { alias, address };
}

async function mintSpare(client, store, { force = false } = {}) {
  const data = store.load();
  if (data.spare) return { state: "ready" };
  if (!force && Date.now() - data.lastMintAttemptAt < MINT_RETRY_MS) return { state: "waiting" };
  if (!force) store.save({ ...data, lastMintAttemptAt: Date.now() });
  const created = await client.create();
  store.save({ ...store.load(), spare: { ...asInbox(created), createdAt: new Date().toISOString() }, lastMintAttemptAt: 0 });
  return { state: "minted" };
}

async function aliasForPortal(client, store, { host, fingerprint }) {
  const data = store.load();
  const known = data.portals[host];
  if (known) {
    if (!known.fingerprints.includes(fingerprint)) {
      store.save({ ...data, portals: { ...data.portals, [host]: { ...known, fingerprints: [...known.fingerprints, fingerprint] } } });
    }
    return { ...asInbox(known), host };
  }

  let inbox = data.spare;
  if (!inbox) {
    try {
      await mintSpare(client, store, { force: true });
      inbox = store.load().spare;
    } catch {
      return null;
    }
  }
  const latest = store.load();
  store.save({
    ...latest,
    spare: null,
    portals: { ...latest.portals, [host]: { ...asInbox(inbox), fingerprints: [fingerprint], assignedAt: new Date().toISOString() } },
  });
  return { ...asInbox(inbox), host };
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function confirmationLink(links, portalHost) {
  const candidates = (links || []).filter((link) => /^https?:\/\//i.test(link) && !NOT_CONFIRM.test(link));
  const onPortal = candidates.filter((link) => portalHost && hostOf(link) === portalHost);
  const hinted = candidates.filter((link) => CONFIRM_HINT.test(link));
  for (const group of [onPortal, hinted, candidates]) {
    if (group.length === 1) return { link: group[0] };
    if (group.length > 1) return { ambiguous: true };
  }
  return {};
}

function readMessage(message, portalHost) {
  const { link, ambiguous } = confirmationLink(message.links, portalHost);
  if (link) return { kind: "link", link };
  if (ambiguous) return { kind: "unclear" };
  const codes = message.codes || [];
  if (codes.length === 1) return { kind: "code", code: codes[0] };
  return { kind: "unclear" };
}

async function waitForMail(client, alias, sinceMs, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const listing = await client.list(alias, sinceMs);
    const first = listing.messages?.[0];
    if (first) return client.get(first.id);
    if (Date.now() + POLL_MS > deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

function lastMailAt(store, host) {
  return store.load().portals[host]?.lastMailAt || 0;
}

function rememberMail(store, host, receivedAtMs) {
  const data = store.load();
  const portal = data.portals[host];
  if (portal) store.save({ ...data, portals: { ...data.portals, [host]: { ...portal, lastMailAt: receivedAtMs } } });
}

function createMailbox(options, inbox) {
  const client = createClient(options);
  const store = createAliasStore(options.aliasFile);
  let submittedAt = null;
  let read = false;

  return {
    address: inbox.address,
    noteSubmitted() {
      if (submittedAt === null) submittedAt = Date.now() - SUBMIT_SLACK_MS;
    },
    get pending() {
      return submittedAt !== null && !read;
    },
    async read(portalHost) {
      read = true;
      let message;
      try {
        const since = Math.max(submittedAt ?? Date.now() - SUBMIT_SLACK_MS, lastMailAt(store, inbox.host));
        message = await waitForMail(client, inbox.alias, since, options.waitMs);
      } catch (error) {
        return { kind: "unreachable", detail: error.message };
      }
      if (!message) return { kind: "none" };
      rememberMail(store, inbox.host, message.received_at_ms);
      return readMessage(message, portalHost);
    },
  };
}

async function inboxForPortal(options, identity) {
  if (!inboxConfigured(options)) return null;
  return aliasForPortal(createClient(options), createAliasStore(options.aliasFile), identity);
}

async function topUpSpare(options) {
  if (!inboxConfigured(options)) return { state: "off" };
  return mintSpare(createClient(options), createAliasStore(options.aliasFile));
}

module.exports = { readInboxOptions, inboxConfigured, inboxForPortal, createMailbox, topUpSpare, confirmationLink, readMessage, createAliasStore, aliasForPortal, createClient, InboxError };
