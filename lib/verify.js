const http = require("node:http");
const https = require("node:https");
const { requestOptions } = require("./wifi-route");

const SUCCESS_BODY = /<BODY>\s*Success\s*<\/BODY>/i;
const TIMEOUT_MS = 3000;

function captiveCheck(url, route = null) {
  const target = new URL(url);
  const client = target.protocol === "https:" ? https : http;
  return new Promise((resolve) => {
    const request = client.get(
      target,
      { headers: { "Cache-Control": "no-store" }, timeout: TIMEOUT_MS, ...requestOptions(route, target) },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          body += chunk;
        });
        response.on("end", () => {
          if (response.statusCode !== 200) resolve({ ok: false, reason: `HTTP ${response.statusCode}` });
          else if (!SUCCESS_BODY.test(body)) resolve({ ok: false, reason: "portal page instead of Success" });
          else resolve({ ok: true, reason: "" });
        });
        response.on("error", (error) => resolve({ ok: false, reason: error.code || error.message }));
      },
    );
    request.on("timeout", () => request.destroy(Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })));
    request.on("error", (error) => resolve({ ok: false, reason: error.code || error.message }));
  });
}

async function captiveCheckPasses(url, route = null) {
  return (await captiveCheck(url, route)).ok;
}

async function waitForOnline(url, timeoutMs, { route = null, intervalMs = 1000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const check = await captiveCheck(url, route);
    if (check.ok || Date.now() + intervalMs > deadline) return check;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

module.exports = { captiveCheck, captiveCheckPasses, waitForOnline };
