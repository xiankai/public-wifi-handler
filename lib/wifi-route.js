const dns = require("node:dns");
const http = require("node:http");
const net = require("node:net");

function readRoute(env = process.env) {
  const localAddress = env.PUBLIC_WIFI_WIFI_ADDRESS || "";
  if (!net.isIPv4(localAddress)) return null;
  const dnsServers = (env.PUBLIC_WIFI_DNS_SERVERS || "").split(/[\s,]+/).filter((server) => net.isIP(server));
  return { localAddress, dnsServers };
}

function isLoopback(host) {
  return host === "localhost" || host.startsWith("127.") || host === "::1" || host === "[::1]";
}

function createLookup(route) {
  const resolver = new dns.promises.Resolver({ timeout: 3000, tries: 2 });
  resolver.setLocalAddress(route.localAddress);
  if (route.dnsServers.length > 0) resolver.setServers(route.dnsServers);

  return function lookup(hostname, options, callback) {
    const done = typeof options === "function" ? options : callback;
    const wantsAll = typeof options === "object" && options?.all;
    const answer = (address) => (wantsAll ? done(null, [{ address, family: 4 }]) : done(null, address, 4));
    if (net.isIPv4(hostname)) return answer(hostname);
    resolver
      .resolve4(hostname)
      .then((addresses) => answer(addresses[0]))
      .catch(() => dns.lookup(hostname, { family: 4 }, (error, address) => (error ? done(error) : answer(address))));
  };
}

function connectOptions(route, host, port) {
  if (!route || isLoopback(host)) return { host, port };
  return { host, port, localAddress: route.localAddress, lookup: createLookup(route) };
}

function requestOptions(route, url) {
  if (!route || isLoopback(url.hostname)) return {};
  return { localAddress: route.localAddress, lookup: createLookup(route) };
}

function splitHostPort(authority, defaultPort) {
  const parsed = new URL(`http://${authority}`);
  return { host: parsed.hostname.replace(/^\[|\]$/g, ""), port: Number(parsed.port || defaultPort) };
}

function tunnel(route, request, clientSocket, head) {
  const { host, port } = splitHostPort(request.url, 443);
  const upstream = net.connect(connectOptions(route, host, port), () => {
    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  const fail = () => {
    clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    upstream.destroy();
  };
  upstream.on("error", fail);
  clientSocket.on("error", () => upstream.destroy());
}

function forward(route, request, response) {
  let target;
  try {
    target = new URL(request.url);
  } catch {
    response.writeHead(400).end();
    return;
  }
  const upstream = http.request(
    target,
    { method: request.method, headers: request.headers, ...requestOptions(route, target) },
    (reply) => {
      response.writeHead(reply.statusCode, reply.headers);
      reply.pipe(response);
    },
  );
  upstream.on("error", () => {
    if (!response.headersSent) response.writeHead(502);
    response.end();
  });
  request.pipe(upstream);
}

async function startWifiRelay(route) {
  const tunnels = new Set();
  const server = http.createServer((request, response) => forward(route, request, response));
  server.on("connect", (request, socket, head) => {
    tunnels.add(socket);
    socket.on("close", () => tunnels.delete(socket));
    tunnel(route, request, socket, head);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    server: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((resolve) => {
        for (const socket of tunnels) socket.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

module.exports = { readRoute, startWifiRelay, requestOptions, connectOptions, createLookup };
