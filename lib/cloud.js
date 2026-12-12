const os = require("node:os");
const net = require("node:net");
const { execFileSync } = require("node:child_process");
const Anthropic = require("@anthropic-ai/sdk");
const { Agent, fetch: undiciFetch } = require("undici");
const { createLookup } = require("./wifi-route");
const { ModelUnavailable } = require("./llm");

const DEFAULT_KEYCHAIN_SERVICE = "public-wifi-handler-anthropic";
const IPHONE_HOTSPOT = /^172\.20\.10\.(\d+)$/;
const IPHONE_HOTSPOT_DNS = "172.20.10.1";

function keychainKey(service) {
  if (!service) return "";
  try {
    return execFileSync("security", ["find-generic-password", "-s", service, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function readCloudOptions(env = process.env) {
  const model = env.PUBLIC_WIFI_CLOUD_MODEL || "";
  if (!model) return null;
  return {
    model,
    apiKey: env.PUBLIC_WIFI_CLOUD_API_KEY || keychainKey(env.PUBLIC_WIFI_CLOUD_KEYCHAIN_SERVICE ?? DEFAULT_KEYCHAIN_SERVICE),
    baseUrl: env.PUBLIC_WIFI_CLOUD_BASE_URL || "",
    sourceAddress: env.PUBLIC_WIFI_CLOUD_SOURCE_ADDRESS || "",
    dnsServers: (env.PUBLIC_WIFI_CLOUD_DNS_SERVERS || "").split(/[\s,]+/).filter((server) => net.isIP(server)),
    probeTimeoutMs: Number.parseInt(env.PUBLIC_WIFI_CLOUD_PROBE_TIMEOUT_MS || "", 10) || 3000,
  };
}

function hotspotAddress(interfaces, wifiAddress) {
  for (const addresses of Object.values(interfaces)) {
    for (const entry of addresses || []) {
      if (entry.family !== "IPv4" && entry.family !== 4) continue;
      if (entry.address === wifiAddress || entry.address === IPHONE_HOTSPOT_DNS) continue;
      if (IPHONE_HOTSPOT.test(entry.address)) return entry.address;
    }
  }
  return "";
}

function tetherRoute(cloud, wifiAddress, interfaces) {
  if (net.isIPv4(cloud.sourceAddress)) return { name: "tether", localAddress: cloud.sourceAddress, dnsServers: cloud.dnsServers };
  const address = hotspotAddress(interfaces, wifiAddress);
  return address ? { name: "tether", localAddress: address, dnsServers: [IPHONE_HOTSPOT_DNS] } : null;
}

function cloudRoutes(cloud, wifiRoute, interfaces = os.networkInterfaces()) {
  const routes = [tetherRoute(cloud, wifiRoute?.localAddress, interfaces)];
  routes.push(wifiRoute ? { name: "wifi", ...wifiRoute } : { name: "default" });
  return routes.filter(Boolean);
}

function clientOn(cloud, route, timeoutMs) {
  const bound = route.localAddress ? { localAddress: route.localAddress, connect: { lookup: createLookup(route) } } : {};
  const dispatcher = new Agent(bound);
  const client = new Anthropic({
    apiKey: cloud.apiKey || undefined,
    ...(cloud.baseUrl && { baseURL: cloud.baseUrl }),
    fetch: undiciFetch,
    fetchOptions: { dispatcher },
    maxRetries: 0,
    timeout: timeoutMs,
  });
  return { client, close: () => dispatcher.close().catch(() => {}) };
}

async function reachable(cloud, route) {
  const opened = clientOn(cloud, route, cloud.probeTimeoutMs);
  try {
    await opened.client.models.list({ limit: 1 });
    return opened;
  } catch (error) {
    await opened.close();
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      throw new ModelUnavailable(`the cloud model's key was refused (${error.status})`);
    }
    if (error instanceof Anthropic.APIConnectionError) return null;
    if (error instanceof Anthropic.APIError) throw new ModelUnavailable(`the cloud model answered ${error.status}`);
    throw new ModelUnavailable(`the cloud model has no usable key: ${String(error.message).split("\n")[0]}`);
  }
}

function anthropicTools(tools) {
  return tools.map(({ function: fn }) => ({ name: fn.name, description: fn.description, input_schema: fn.parameters }));
}

function firstToolCall(message) {
  const call = message.content.find((block) => block.type === "tool_use");
  const text = message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
  if (message.stop_reason === "refusal" || !call) return { name: "", args: {}, text };
  return { name: call.name, args: call.input && typeof call.input === "object" ? call.input : {}, text };
}

function cloudModel(cloud, route, opened, options) {
  return {
    label: "cloud model",
    route: route.name,
    stop: opened.close,
    async ask({ system, user, tools, timeoutMs }) {
      const message = await opened.client.messages.create(
        {
          model: cloud.model,
          max_tokens: 4096,
          system,
          messages: [{ role: "user", content: user }],
          tools: anthropicTools(tools),
          tool_choice: { type: "auto", disable_parallel_tool_use: true },
          output_config: { effort: "low" },
        },
        { timeout: timeoutMs || options.llmTimeoutMs },
      );
      return firstToolCall(message);
    },
  };
}

async function openCloudModel(options, interfaces) {
  const cloud = options.cloud;
  if (!cloud) throw new ModelUnavailable("no cloud model configured");
  for (const route of cloudRoutes(cloud, options.route, interfaces)) {
    const opened = await reachable(cloud, route);
    if (opened) return cloudModel(cloud, route, opened, options);
  }
  throw new ModelUnavailable("the cloud model is unreachable from this network");
}

module.exports = { readCloudOptions, openCloudModel, cloudRoutes, anthropicTools, firstToolCall };
