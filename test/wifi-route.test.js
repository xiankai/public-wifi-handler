const test = require("node:test");
const assert = require("node:assert/strict");
const dgram = require("node:dgram");
const http = require("node:http");
const net = require("node:net");
const { readRoute, startWifiRelay, connectOptions } = require("../lib/wifi-route");

function startTarget(t) {
  const server = http.createServer((request, response) => response.end(`hello ${request.url}`));
  t.after(() => server.close());
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

async function startRelay(t, route) {
  const relay = await startWifiRelay(route);
  t.after(() => relay.close());
  return new URL(relay.server);
}

function proxiedGet(relay, url) {
  return new Promise((resolve, reject) => {
    http
      .get({ host: relay.hostname, port: relay.port, path: url }, (response) => {
        let body = "";
        response.on("data", (chunk) => (body += chunk));
        response.on("end", () => resolve({ status: response.statusCode, body }));
      })
      .on("error", reject);
  });
}

function tunnelGet(relay, targetPort) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(relay.port, relay.hostname, () => {
      socket.write(`CONNECT 127.0.0.1:${targetPort} HTTP/1.1\r\nHost: 127.0.0.1:${targetPort}\r\n\r\n`);
    });
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk;
      if (data.includes("200 Connection Established\r\n\r\n") && !data.includes("GET-SENT")) {
        data += "GET-SENT";
        socket.write("GET /tunnelled HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
      }
    });
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
  });
}

function startDnsServer(t, answers) {
  const server = dgram.createSocket("udp4");
  t.after(() => server.close());
  server.on("message", (query, client) => {
    let offset = 12;
    const labels = [];
    while (query[offset] !== 0) {
      labels.push(query.subarray(offset + 1, offset + 1 + query[offset]).toString());
      offset += query[offset] + 1;
    }
    const question = query.subarray(12, offset + 5);
    const address = answers[labels.join(".")];
    const header = Buffer.from([query[0], query[1], 0x81, 0x80, 0, 1, 0, address ? 1 : 0, 0, 0, 0, 0]);
    const answer = address
      ? Buffer.concat([Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4]), Buffer.from(address.split(".").map(Number))])
      : Buffer.alloc(0);
    server.send(Buffer.concat([header, question, answer]), client.port, client.address);
  });
  return new Promise((resolve) => server.bind(0, "127.0.0.1", () => resolve(server.address().port)));
}

test("readRoute needs an IPv4 Wi-Fi address and keeps only real DNS servers", () => {
  assert.equal(readRoute({}), null);
  assert.equal(readRoute({ PUBLIC_WIFI_WIFI_ADDRESS: "not-an-ip" }), null);
  assert.deepEqual(readRoute({ PUBLIC_WIFI_WIFI_ADDRESS: "192.168.20.186", PUBLIC_WIFI_DNS_SERVERS: "192.168.20.1 junk 8.8.8.8" }), {
    localAddress: "192.168.20.186",
    dnsServers: ["192.168.20.1", "8.8.8.8"],
  });
});

test("connections to the outside are bound to the Wi-Fi address; loopback is left alone", () => {
  const route = { localAddress: "192.168.20.186", dnsServers: [] };
  const outside = connectOptions(route, "www.fgnwifi.jp", 443);
  assert.equal(outside.localAddress, "192.168.20.186");
  assert.equal(typeof outside.lookup, "function");
  assert.deepEqual(connectOptions(route, "127.0.0.1", 8080), { host: "127.0.0.1", port: 8080 });
  assert.deepEqual(connectOptions(null, "www.fgnwifi.jp", 443), { host: "www.fgnwifi.jp", port: 443 });
});

test("names are resolved through the Wi-Fi network's DNS server from the Wi-Fi address", async (t) => {
  const dnsPort = await startDnsServer(t, { "portal.example.test": "10.20.30.40" });
  const { lookup } = connectOptions({ localAddress: "127.0.0.1", dnsServers: [`127.0.0.1:${dnsPort}`] }, "portal.example.test", 80);
  const address = await new Promise((resolve, reject) =>
    lookup("portal.example.test", {}, (error, value) => (error ? reject(error) : resolve(value))),
  );
  assert.equal(address, "10.20.30.40");
});

test("the relay forwards plain HTTP and tunnels HTTPS-style CONNECT requests", async (t) => {
  const targetPort = await startTarget(t);
  const relay = await startRelay(t, { localAddress: "192.168.20.186", dnsServers: [] });

  const plain = await proxiedGet(relay, `http://127.0.0.1:${targetPort}/hotspot-detect.html`);
  assert.deepEqual(plain, { status: 200, body: "hello /hotspot-detect.html" });

  const tunnelled = await tunnelGet(relay, targetPort);
  assert.match(tunnelled, /hello \/tunnelled/);
});
