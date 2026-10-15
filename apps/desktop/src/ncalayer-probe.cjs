"use strict";
// Read-only CommonUtils probe. No key selection, signing, URL input or TLS bypass.
const https = require("node:https"),
  tls = require("node:tls");
const { randomBytes, createHash } = require("node:crypto");
const { TextDecoder } = require("node:util");
const ENDPOINT = "wss://127.0.0.1:13579/",
  LIMIT = 65536;
const REQUEST = Object.freeze({
  module: "kz.gov.pki.knca.commonUtils",
  method: "getActiveTokens",
  args: [],
});
function frame(bytes, opcode = 1) {
  const mask = randomBytes(4),
    n = bytes.length,
    header = Buffer.alloc(n < 126 ? 2 : 4);
  header[0] = 0x80 | opcode;
  if (n < 126) header[1] = 0x80 | n;
  else {
    header[1] = 0xfe;
    header.writeUInt16BE(n, 2);
  }
  return Buffer.concat([
    header,
    mask,
    Buffer.from(bytes.map((v, i) => v ^ mask[i % 4])),
  ]);
}
function reader(onText, onPing) {
  let buffer = Buffer.alloc(0),
    pieces = [],
    size = 0,
    fragmented = false,
    frames = 0,
    total = 0;
  return (chunk) => {
    total += chunk.length;
    if (total > LIMIT + 1024) throw Error("protocol");
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const first = buffer[0],
        second = buffer[1],
        opcode = first & 15,
        fin = !!(first & 128);
      if (first & 112 || second & 128) throw Error("protocol");
      let n = second & 127,
        offset = 2;
      if (n === 127) throw Error("protocol");
      if (n === 126) {
        if (buffer.length < 4) return;
        n = buffer.readUInt16BE(2);
        offset = 4;
        if (n < 126) throw Error("protocol");
      }
      if (n + size > LIMIT || (opcode >= 8 && (!fin || n > 125)))
        throw Error("protocol");
      if (buffer.length < offset + n) return;
      if (++frames > 128) throw Error("protocol");
      const data = buffer.subarray(offset, offset + n);
      buffer = buffer.subarray(offset + n);
      if (opcode === 9) {
        onPing(data);
        continue;
      }
      if (opcode === 10) continue;
      if (
        (opcode !== 0 && opcode !== 1) ||
        (opcode === 0 && !fragmented) ||
        (opcode === 1 && fragmented)
      )
        throw Error("protocol");
      pieces.push(data);
      size += n;
      fragmented = !fin;
      if (fin) {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(
          Buffer.concat(pieces, size),
        );
        pieces = [];
        size = 0;
        onText(text);
      }
    }
  };
}
function makeProbe(request = https.request) {
  let pending = null;
  return function probe() {
    if (pending) return pending;
    const operation = new Promise((resolve) => {
      let socket,
        req,
        settled = false,
        greeting = false;
      const finish = (connected, status, storages = []) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket?.destroy();
        req?.destroy();
        resolve({
          provider: "NCALayer",
          endpoint: ENDPOINT,
          connected,
          status,
          storages,
          checked_at: new Date().toISOString(),
          signing_available: false,
          reason: "test_identity_and_signature_validation_required",
        });
      };
      const timer = setTimeout(() => finish(false, "timeout"), 5000);
      const key = randomBytes(16).toString("base64"),
        accept = createHash("sha1")
          .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
          .digest("base64");
      try {
        const ca =
          typeof tls.getCACertificates === "function"
            ? [
                ...new Set([
                  ...tls.getCACertificates("bundled"),
                  ...tls.getCACertificates("system"),
                ]),
              ]
            : tls.rootCertificates;
        req = request({
          protocol: "https:",
          hostname: "127.0.0.1",
          port: 13579,
          path: "/",
          method: "GET",
          rejectUnauthorized: true,
          minVersion: "TLSv1.2",
          ca,
          headers: {
            Host: "127.0.0.1:13579",
            Origin: "null",
            Connection: "Upgrade",
            Upgrade: "websocket",
            "Sec-WebSocket-Version": "13",
            "Sec-WebSocket-Key": key,
          },
        });
        req.on("upgrade", (response, stream, head) => {
          socket = stream;
          socket.on("error", () => finish(false, "connection_failed"));
          socket.on("close", () => finish(false, "connection_closed"));
          if (
            settled ||
            response.statusCode !== 101 ||
            response.headers.upgrade?.toLowerCase() !== "websocket" ||
            !response.headers.connection
              ?.toLowerCase()
              .split(/\s*,\s*/)
              .includes("upgrade") ||
            response.headers["sec-websocket-accept"] !== accept ||
            response.headers["sec-websocket-extensions"] ||
            response.headers["sec-websocket-protocol"]
          ) {
            finish(false, "protocol_error");
            socket.destroy();
            return;
          }
          const consume = reader(
            (text) => {
              const value = JSON.parse(text);
              if (
                !greeting &&
                value?.result &&
                typeof value.result.version === "string" &&
                value.code === undefined
              ) {
                greeting = true;
                return;
              }
              if (
                value?.code !== "200" ||
                !Array.isArray(value.responseObject) ||
                value.responseObject.length > 32 ||
                value.responseObject.some(
                  (v) =>
                    typeof v !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(v),
                )
              ) {
                finish(false, "protocol_error");
                return;
              }
              finish(true, "connected", [...new Set(value.responseObject)]);
            },
            (data) => socket.write(frame(data, 10)),
          );
          const read = (data) => {
            try {
              consume(data);
            } catch {
              finish(false, "protocol_error");
            }
          };
          socket.on("data", read);
          socket.write(frame(Buffer.from(JSON.stringify(REQUEST))));
          if (head.length) read(head);
        });
        req.on("response", (response) => {
          response.destroy();
          finish(false, "protocol_error");
        });
        req.on("error", (error) =>
          finish(
            false,
            /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY/.test(error.code || "")
              ? "tls_untrusted"
              : "connection_failed",
          ),
        );
        req.end();
      } catch {
        finish(false, "connection_failed");
      }
    });
    pending = operation.finally(() => {
      pending = null;
    });
    return pending;
  };
}
module.exports = { probeNCALayer: makeProbe(), makeProbe, reader, ENDPOINT };
