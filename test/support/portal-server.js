const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { execFile } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const PORTALS = path.join(ROOT, "test", "fixtures", "portals");
const HELPER = path.join(ROOT, "annoying-wifi-browser-accept.js");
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

async function startPortalServer(scenario) {
  const state = { scenario, online: false, submissions: [], requests: [], llm: null, llmPrompts: [] };

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    state.requests.push(`${request.method} ${url.pathname}`);

    if (url.pathname === "/hotspot-detect.html" || url.pathname === "/generate_204" || url.pathname === "/example") {
      if (state.online) {
        if (url.pathname === "/generate_204") return response.writeHead(204).end();
        const body = url.pathname === "/example" ? "<h1>Example Domain</h1>" : SUCCESS_PAGE;
        return response.writeHead(200, { "Content-Type": "text/html" }).end(body);
      }
      return response.writeHead(302, { Location: `${state.origin}/portal/${state.scenario}` }).end();
    }

    if (url.pathname === "/v1/models") {
      return response.writeHead(200, { "Content-Type": "application/json" }).end('{"data":[{"id":"stub"}]}');
    }

    if (url.pathname === "/v1/chat/completions" && request.method === "POST") {
      const body = JSON.parse(await readBody(request));
      const prompt = body.messages.at(-1).content;
      state.llmPrompts.push(prompt);
      const [name, args] = state.llm(prompt, state.llmPrompts.length);
      const message = { role: "assistant", content: "", tool_calls: [{ id: "call", type: "function", function: { name, arguments: JSON.stringify(args) } }] };
      return response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ choices: [{ message }] }));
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
      [HELPER, url],
      {
        env: {
          ...process.env,
          ANNOYING_WIFI_SETTLE_MS: "200",
          ANNOYING_WIFI_VERIFY_TIMEOUT_MS: "2000",
          ANNOYING_WIFI_FIRST_ACTION_TIMEOUT_MS: "3000",
          ANNOYING_WIFI_HANDOFF_HEADLESS: "1",
          ANNOYING_WIFI_NOTIFY_COMMAND: "",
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
