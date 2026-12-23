const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { execFile } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const PORTALS = path.join(ROOT, "test", "fixtures", "portals");
const HELPER = path.join(ROOT, "public-wifi-handler-browser-accept.js");
const SUCCESS_PAGE = "<HTML><HEAD><TITLE>Success</TITLE></HEAD><BODY>Success</BODY></HTML>";

function readBody(request) {
  return new Promise((resolve) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => resolve(body));
  });
}

function cloudKeyOf(request) {
  return request.headers["x-api-key"] || (request.headers.authorization || "").replace(/^Bearer /, "");
}

async function startPortalServer(scenario) {
  const state = {
    scenario,
    online: false,
    submissions: [],
    requests: [],
    llm: null,
    llmPrompts: [],
    cloud: null,
    cloudPrompts: [],
    cloudKey: "test-key",
    inbox: { creates: 0, aliases: [], messages: [] },
    mailLinks: (origin) => [`${origin}/confirm/tok1`, `${origin}/privacy`, "https://facebook.com/cityfree"],
    mailCodes: [],
    confirmed: 0,
    deliverMail: true,
    silentProbesUntil: 0,
    redirectQuery: "",
    wi2Landing: "wi2-landing-static.html",
    wi2Consent: "served",
  };

  function deliverMail(address) {
    const alias = address.split("@")[0];
    if (!state.deliverMail || !state.inbox.aliases.includes(alias)) return;
    state.inbox.messages.push({
      id: `m${state.inbox.messages.length + 1}`,
      alias,
      received_at_ms: Date.now(),
      from: "noreply@portal.test",
      subject: "Confirm your Wi-Fi registration",
      text: "Open the link to finish.",
      links: state.mailLinks(state.origin),
      codes: state.mailCodes,
    });
  }

  function serveInbox(request, url, response) {
    if (!state.online) return response.writeHead(302, { Location: `${state.origin}/portal/${state.scenario}` }).end();
    const json = (status, body) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    const route = url.pathname.replace(/^\/inbox/, "");
    if (route === "/inboxes" && request.method === "POST") {
      state.inbox.creates += 1;
      const alias = `a${state.inbox.creates}`;
      state.inbox.aliases.push(alias);
      return json(201, { alias, address: `${alias}@email.test` });
    }
    const listing = route.match(/^\/inboxes\/([^/]+)\/messages$/);
    if (listing) {
      const since = Number(url.searchParams.get("since") || -1);
      const messages = state.inbox.messages.filter((message) => message.alias === listing[1] && message.received_at_ms > since);
      return json(200, { alias: listing[1], messages: messages.map(({ id, received_at_ms, from, subject }) => ({ id, received_at_ms, from, subject })) });
    }
    const single = route.match(/^\/messages\/([^/]+)$/);
    const message = single && state.inbox.messages.find((candidate) => candidate.id === single[1]);
    return message ? json(200, message) : json(404, { error: "Unknown message" });
  }

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    state.requests.push(`${request.method} ${url.pathname}`);

    if (url.pathname === "/hotspot-detect.html" || url.pathname === "/generate_204" || url.pathname === "/example") {
      if (!state.online && Date.now() < state.silentProbesUntil) return request.socket.destroy();
      if (state.online) {
        if (url.pathname === "/generate_204") return response.writeHead(204).end();
        const body = url.pathname === "/example" ? "<h1>Example Domain</h1>" : SUCCESS_PAGE;
        return response.writeHead(200, { "Content-Type": "text/html" }).end(body);
      }
      return response.writeHead(302, { Location: `${state.origin}/portal/${state.scenario}${state.redirectQuery}` }).end();
    }

    if (url.pathname.startsWith("/inbox/")) return serveInbox(request, url, response);

    if (url.pathname === "/signup" && request.method === "POST") {
      const fields = Object.fromEntries(new URLSearchParams(await readBody(request)));
      state.submissions.push(fields);
      if (!fields.mail || !fields.agree) return response.writeHead(200, { "Content-Type": "text/html" }).end("<p>Please complete the form.</p>");
      state.online = true;
      deliverMail(fields.mail);
      return response.writeHead(200, { "Content-Type": "text/html" }).end("<p>Check your mail within 15 minutes to keep using Wi-Fi.</p>");
    }

    if (url.pathname.startsWith("/confirm/")) {
      state.confirmed += 1;
      return response.writeHead(200, { "Content-Type": "text/html" }).end("<p>Registration complete.</p>");
    }

    if (url.pathname === "/v1/models") {
      if (cloudKeyOf(request) && cloudKeyOf(request) !== state.cloudKey) {
        return response.writeHead(401, { "Content-Type": "application/json" }).end('{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}');
      }
      return response.writeHead(200, { "Content-Type": "application/json" }).end('{"data":[{"id":"stub"}]}');
    }

    if (url.pathname === "/v1/messages" && request.method === "POST") {
      if (cloudKeyOf(request) !== state.cloudKey) {
        return response.writeHead(401, { "Content-Type": "application/json" }).end('{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}');
      }
      const body = JSON.parse(await readBody(request));
      const prompt = body.messages.at(-1).content;
      state.cloudPrompts.push({ prompt, system: body.system, tools: body.tools, model: body.model });
      const [name, args] = state.cloud(prompt, state.cloudPrompts.length);
      const message = {
        id: "msg_stub",
        type: "message",
        role: "assistant",
        model: body.model,
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id: "toolu_stub", name, input: args }],
        usage: { input_tokens: 1, output_tokens: 1 },
      };
      return response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(message));
    }

    if (url.pathname === "/v1/chat/completions" && request.method === "POST") {
      const body = JSON.parse(await readBody(request));
      const prompt = body.messages.at(-1).content;
      state.llmPrompts.push(prompt);
      const [name, args] = state.llm(prompt, state.llmPrompts.length);
      const message = { role: "assistant", content: "", tool_calls: [{ id: "call", type: "function", function: { name, arguments: JSON.stringify(args) } }] };
      return response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ choices: [{ message }] }));
    }

    if (/^\/freewifi\/[^/]+\/(?:landing(?:-static)?\.html|index\.html)$/.test(url.pathname)) {
      const isConsentPage = url.pathname.endsWith("/index.html");
      if (isConsentPage && state.wi2Consent === "missing") return response.writeHead(404).end("not found");
      if (isConsentPage && state.wi2Consent === "dropped") return request.socket.destroy();
      const name = isConsentPage ? "wi2-index.html" : state.wi2Landing;
      const file = path.join(PORTALS, name);
      return response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(fs.readFileSync(file));
    }

    if (url.pathname === "/wi2auth/xhr/login" && request.method === "POST") {
      state.online = true;
      return response.writeHead(200, { "Content-Type": "application/json" }).end("{}");
    }

    if (url.pathname.startsWith("/portal/")) {
      const file = path.join(PORTALS, `${path.basename(url.pathname)}.html`);
      if (!fs.existsSync(file)) return response.writeHead(404).end("missing fixture");
      return response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(fs.readFileSync(file));
    }

    if (url.pathname === "/login" && request.method === "POST") {
      const fields = new URLSearchParams(await readBody(request));
      state.submissions.push(Object.fromEntries(fields));
      const required = (url.searchParams.get("require") || "").split(",").filter(Boolean);
      const forbidden = (url.searchParams.get("forbid") || "").split(",").filter(Boolean);
      const accepted =
        required.every((name) => fields.get(name)) && forbidden.every((name) => !fields.has(name)) && !url.searchParams.has("stay");
      if (accepted) state.online = true;
      const message = accepted ? "You are connected." : "Please complete the form.";
      return response.writeHead(200, { "Content-Type": "text/html" }).end(`<html><body><p>${message}</p></body></html>`);
    }

    return response.writeHead(404).end("not found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  state.origin = `http://127.0.0.1:${server.address().port}`;

  return {
    state,
    origin: state.origin,
    captiveUrl: `${state.origin}/hotspot-detect.html`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function runHelper(url, env = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [HELPER, ...[url].flat()],
      {
        env: {
          ...process.env,
          PUBLIC_WIFI_SETTLE_MS: "200",
          PUBLIC_WIFI_VERIFY_TIMEOUT_MS: "2000",
          PUBLIC_WIFI_FIRST_ACTION_TIMEOUT_MS: "3000",
          PUBLIC_WIFI_HANDOFF_HEADLESS: "1",
          PUBLIC_WIFI_NOTIFY_COMMAND: "",
          PUBLIC_WIFI_INBOX_KEYCHAIN_SERVICE: "",
          PUBLIC_WIFI_INBOX_TOKEN: "",
          ...env,
        },
        timeout: 60000,
      },
      (error, stdout, stderr) => {
        const lastLine = stdout.trim().split("\n").pop() || "";
        let result = null;
        try {
          result = JSON.parse(lastLine);
        } catch {
          result = null;
        }
        resolve({ code: error ? error.code : 0, result, stdout, stderr });
      },
    );
  });
}

module.exports = { ROOT, startPortalServer, runHelper };
