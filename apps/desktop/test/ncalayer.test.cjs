"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  { EventEmitter } = require("node:events"),
  { createHash } = require("node:crypto");
const { makeProbe, reader, ENDPOINT } = require("../src/ncalayer-probe.cjs");
function serverFrame(text, first = 0x81) {
  const bytes = Buffer.from(text),
    header = Buffer.alloc(bytes.length < 126 ? 2 : 4);
  header[0] = first;
  header[1] = bytes.length < 126 ? bytes.length : 126;
  if (bytes.length >= 126) header.writeUInt16BE(bytes.length, 2);
  return Buffer.concat([header, bytes]);
}
function transport(mode) {
  let options,
    calls = 0,
    sent;
  const request = (opts) => {
    options = opts;
    calls++;
    const req = new EventEmitter(),
      socket = new EventEmitter();
    socket.destroy = () => {};
    socket.write = (bytes) => {
      sent = bytes;
    };
    req.destroy = () => {};
    req.end = () =>
      setImmediate(() => {
        if (mode === "tls") {
          req.emit("error", { code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
          return;
        }
        const accept = createHash("sha1")
          .update(
            opts.headers["Sec-WebSocket-Key"] +
              "258EAFA5-E914-47DA-95CA-C5AB0DC85B11",
          )
          .digest("base64");
        req.emit(
          "upgrade",
          {
            statusCode: 101,
            headers: {
              upgrade: "websocket",
              connection: "Upgrade",
              "sec-websocket-accept":
                mode === "bad_handshake" ? "wrong" : accept,
            },
          },
          socket,
          Buffer.alloc(0),
        );
        if (mode === "bad_handshake") return;
        socket.emit(
          "data",
          serverFrame(JSON.stringify({ result: { version: "1.3.0" } })),
        );
        const reply = serverFrame(
          JSON.stringify(
            mode === "bad_reply"
              ? { code: "200", responseObject: ["<script>"] }
              : { code: "200", responseObject: ["PKCS12"] },
          ),
        );
        for (let i = 0; i < reply.length; i += 3)
          socket.emit("data", reply.subarray(i, i + 3));
      });
    return req;
  };
  return { request, info: () => ({ options, calls, sent }) };
}
test("NCALayer probe uses fixed TLS loopback and the official read-only method; deduplicates pending calls", async () => {
  const mock = transport("ok"),
    probe = makeProbe(mock.request),
    first = probe();
  assert.equal(probe(), first);
  const result = await first,
    { options, calls, sent } = mock.info();
  assert.equal(calls, 1);
  assert.equal(result.connected, true);
  assert.equal(result.signing_available, false);
  assert.equal(result.endpoint, ENDPOINT);
  assert.deepEqual(result.storages, ["PKCS12"]);
  assert.equal(options.hostname, "127.0.0.1");
  assert.equal(options.port, 13579);
  assert.equal(options.rejectUnauthorized, true);
  assert.equal(options.minVersion, "TLSv1.2");
  const size = sent[1] & 127,
    mask = sent.subarray(2, 6),
    body = sent.subarray(6, 6 + size);
  assert.ok(sent[1] & 128);
  const request = JSON.parse(
    Buffer.from(body.map((v, i) => v ^ mask[i % 4])).toString(),
  );
  assert.deepEqual(request, {
    module: "kz.gov.pki.knca.commonUtils",
    method: "getActiveTokens",
    args: [],
  });
});
for (const [mode, status] of [
  ["tls", "tls_untrusted"],
  ["bad_handshake", "protocol_error"],
  ["bad_reply", "protocol_error"],
])
  test(`NCALayer ${mode} fails closed without enabling signing`, async () => {
    const result = await makeProbe(transport(mode).request)();
    assert.equal(result.connected, false);
    assert.equal(result.status, status);
    assert.equal(result.signing_available, false);
  });
test("bounded WebSocket decoder supports fragmented UTF-8 and ping, rejects oversized/binary/masked/invalid frames", () => {
  const messages = [],
    pings = [],
    read = reader(
      (t) => messages.push(t),
      (b) => pings.push(b.toString()),
    );
  read(serverFrame("Проверка", 1));
  read(serverFrame("p", 0x89));
  read(serverFrame(" связи", 0x80));
  assert.deepEqual(messages, ["Проверка связи"]);
  assert.deepEqual(pings, ["p"]);
  for (const bytes of [
    Buffer.from([0x82, 0]),
    Buffer.from([0x81, 0x80]),
    Buffer.from([0xc1, 0]),
    Buffer.from([0x81, 127]),
    Buffer.from([0x80, 0]),
    Buffer.from([0x81, 1, 0xff]),
    Buffer.alloc(70000),
  ])
    assert.throws(() =>
      reader(
        () => {},
        () => {},
      )(bytes),
    );
});
