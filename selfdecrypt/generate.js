// TLock self-decrypting file generator.
//
// Turns existing TLOCK001 ciphertext bytes (from core/tlock-core.js
// encryptBytes) into ONE standalone .html file that embeds both the
// ciphertext payload and the decryptor UI/logic (template.html).
// Opening the generated file in a browser shows a password prompt;
// no TLock installation is needed. The generated file also contains
// an "encrypt another file" panel, so it is a built-in
// encryptor + decryptor.
//
// Usage from Node:
//   const { buildSelfDecryptHtml } = require("./generate.js");
//   const html = buildSelfDecryptHtml(tlockBytes); // reads template.html
//
// Usage from a browser/bundled main program (no fs):
//   import template from "./template.html?raw"; // or fetch/embed the string
//   const html = buildFromTemplate(template, tlockBytes);
//
// CLI:
//   node generate.js <input.tlock> <output.tlock.html>
"use strict";

const PAYLOAD_CHUNK_BYTES = 49152; // multiple of 3 -> each base64 line decodes independently
const PLACEHOLDER = "__TLOCK_PAYLOAD__";

function toUint8Array(bytes) {
  if (bytes instanceof Uint8Array) return bytes;
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  throw new TypeError("tlockBytes must be a Uint8Array / ArrayBuffer");
}

function base64Encode(bytes) {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

// Payload format embedded in <script type="text/plain" id="tlock-payload">:
//   line 1: "TLOCK-SELF1 <byteLength>"
//   rest:   base64 lines, PAYLOAD_CHUNK_BYTES of ciphertext per line
//           (65536 chars/line), so the runtime can decode chunk by chunk
//           into a preallocated buffer instead of one giant atob() call.
function bytesToPayload(bytes) {
  const b = toUint8Array(bytes);
  const lines = ["TLOCK-SELF1 " + b.length];
  for (let i = 0; i < b.length; i += PAYLOAD_CHUNK_BYTES) {
    lines.push(base64Encode(b.subarray(i, Math.min(b.length, i + PAYLOAD_CHUNK_BYTES))));
  }
  return lines.join("\n");
}

function payloadToBytes(text) {
  const lines = String(text).split("\n").map((s) => s.trim()).filter((s) => s.length > 0);
  if (!lines.length) throw new Error("bad-payload");
  const m = /^TLOCK-SELF1 (\d+)$/.exec(lines[0]);
  if (!m) throw new Error("bad-payload");
  const total = parseInt(m[1], 10);
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 1; i < lines.length; i++) {
    if (!/^[A-Za-z0-9+/=]+$/.test(lines[i])) throw new Error("bad-payload");
    let chunk;
    if (typeof Buffer !== "undefined") chunk = new Uint8Array(Buffer.from(lines[i], "base64"));
    else {
      const bin = atob(lines[i]);
      chunk = new Uint8Array(bin.length);
      for (let j = 0; j < bin.length; j++) chunk[j] = bin.charCodeAt(j);
    }
    if (offset + chunk.length > total) throw new Error("bad-payload");
    out.set(chunk, offset);
    offset += chunk.length;
  }
  if (offset !== total) throw new Error("bad-payload");
  return out;
}

// Pure function: template string + ciphertext bytes -> standalone html string.
function buildFromTemplate(template, tlockBytes) {
  if (typeof template !== "string" || template.split(PLACEHOLDER).length !== 2) {
    throw new Error("template must contain exactly one " + PLACEHOLDER + " placeholder");
  }
  // Payload is base64 + header line only, so it can never contain
  // "</script>" or other markup; a plain replace is safe here.
  const payload = bytesToPayload(tlockBytes);
  return template.replace(PLACEHOLDER, () => payload);
}

// Node convenience: load template.html next to this file.
function buildSelfDecryptHtml(tlockBytes, templatePath) {
  const fs = require("fs");
  const path = require("path");
  const tplPath = templatePath || path.join(__dirname, "template.html");
  return buildFromTemplate(fs.readFileSync(tplPath, "utf8"), tlockBytes);
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    PAYLOAD_CHUNK_BYTES,
    PLACEHOLDER,
    bytesToPayload,
    payloadToBytes,
    buildFromTemplate,
    buildSelfDecryptHtml,
  };
}

if (typeof require !== "undefined" && typeof module !== "undefined" && require.main === module) {
  const fs = require("fs");
  const [input, output] = process.argv.slice(2);
  if (!input || !output) {
    console.error("usage: node generate.js <input.tlock> <output.tlock.html>");
    process.exit(2);
  }
  const bytes = new Uint8Array(fs.readFileSync(input));
  fs.writeFileSync(output, buildSelfDecryptHtml(bytes), "utf8");
  console.log("wrote " + output + " (" + fs.statSync(output).size + " bytes)");
}
