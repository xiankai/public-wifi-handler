const net = require("node:net");
const { spawn } = require("node:child_process");

class ModelUnavailable extends Error {}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function endpointAnswers(baseUrl, timeoutMs) {
  try {
    const response = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(timeoutMs) });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForEndpoint(baseUrl, child, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return false;
    if (await endpointAnswers(baseUrl, 1000)) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

async function startLocalServer(options) {
  const port = await freePort();
  const child = spawn(
    options.llamaServer,
    ["-m", options.llmModelPath, "--host", "127.0.0.1", "--port", String(port), "--jinja", "--reasoning", "off", "-c", "8192", "--log-disable"],
    { stdio: "ignore" },
  );
  const spawnFailed = new Promise((resolve) => child.once("error", () => resolve(false)));
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  const ready = await Promise.race([waitForEndpoint(baseUrl, child, options.llmStartTimeoutMs), spawnFailed]);
  if (!ready) {
    child.kill();
    throw new ModelUnavailable(`${options.llamaServer} did not start with ${options.llmModelPath}`);
  }
  return { baseUrl, stop: () => child.kill() };
}

function localModel(server, options) {
  return {
    label: "local model",
    stop: server.stop,
    ask: ({ system, user, tools, timeoutMs }) =>
      askForToolCall(server.baseUrl, {
        model: options.llmModel,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        tools,
        timeoutMs,
      }),
  };
}

async function openModel(options) {
  if (options.llmUrl) {
    const baseUrl = options.llmUrl.replace(/\/+$/, "");
    if (!(await endpointAnswers(baseUrl, 2000))) throw new ModelUnavailable(`no model endpoint at ${baseUrl}`);
    return localModel({ baseUrl, stop: () => {} }, options);
  }
  if (options.llmModelPath) return localModel(await startLocalServer(options), options);
  throw new ModelUnavailable("no local model configured");
}

async function askForToolCall(baseUrl, { model, messages, tools, timeoutMs }) {
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages,
      tools,
      tool_choice: "required",
      temperature: 0,
      chat_template_kwargs: { enable_thinking: false },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`model endpoint answered ${response.status}`);
  const message = (await response.json()).choices?.[0]?.message || {};
  const call = message.tool_calls?.[0];
  if (!call) return { name: "", args: {}, text: message.content || "" };
  let args = {};
  try {
    args = typeof call.function.arguments === "string" ? JSON.parse(call.function.arguments || "{}") : call.function.arguments || {};
  } catch {
    args = {};
  }
  return { name: call.function.name, args, text: message.content || "" };
}

module.exports = { openModel, askForToolCall, ModelUnavailable };
