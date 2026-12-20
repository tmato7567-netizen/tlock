// TLock core — shared by Windows (Tauri) / Android & iOS (Capacitor) / PWA.
// Format v1, compatible with the existing single-file encryptor:
//   MAGIC "TLOCK001" + u32be headerLen + JSON header + chunked AES-256-GCM ciphertext
// Key: PBKDF2-HMAC-SHA256, 600000 iterations, 16B random salt.
// Filename/type/size live in encrypted meta. Works in browser, WebView and Node 20+.
"use strict";
const MAGIC = "TLOCK001", CHUNK = 4 * 1024 * 1024, ITER = 600000;
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (buf) => { const b = new Uint8Array(buf); let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return typeof btoa === "function" ? btoa(s) : Buffer.from(b).toString("base64"); };
const unb64 = (s) => typeof atob === "function"
  ? Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
  : new Uint8Array(Buffer.from(s, "base64"));
const u32be = (n) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const readU32 = (b, o) => ((b[o] << 24) | (b[o+1] << 16) | (b[o+2] << 8) | b[o+3]) >>> 0;
function chunkIv(baseIv, counter) { const iv = new Uint8Array(baseIv), c = counter >>> 0;
  iv[8] ^= (c >>> 24) & 255; iv[9] ^= (c >>> 16) & 255; iv[10] ^= (c >>> 8) & 255; iv[11] ^= c & 255; return iv; }
async function deriveKey(password, salt, iter) {
  const km = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: iter, hash: "SHA-256" },
    km, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
// data: Uint8Array; meta: {name,type,size,modified} -> Uint8Array (.tlock bytes)
async function encryptBytes(data, password, meta, onProgress = () => {}) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const baseIv = crypto.getRandomValues(new Uint8Array(12));
  const metaIv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, ITER);
  const metaCt = await crypto.subtle.encrypt({ name: "AES-GCM", iv: metaIv }, key,
    enc.encode(JSON.stringify({ name: meta.name, type: meta.type || "", size: data.length, modified: meta.modified || 0 })));
  const header = enc.encode(JSON.stringify({ v: 1, kdf: "PBKDF2-SHA256", iter: ITER, chunk: CHUNK,
    salt: b64(salt), iv: b64(baseIv), metaIv: b64(metaIv), meta: b64(metaCt) }));
  const parts = [enc.encode(MAGIC), u32be(header.length), header];
  const total = Math.max(1, Math.ceil(data.length / CHUNK));
  for (let i = 0; i < total; i++) {
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: chunkIv(baseIv, i) }, key,
      data.subarray(i * CHUNK, Math.min(data.length, (i + 1) * CHUNK)));
    parts.push(u32be(ct.byteLength), new Uint8Array(ct));
    onProgress((i + 1) / total);
  }
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
// bytes: Uint8Array (.tlock) -> { data: Uint8Array, meta }
async function decryptBytes(bytes, password, onProgress = () => {}) {
  if (bytes.length < 12 || dec.decode(bytes.subarray(0, 8)) !== MAGIC) throw new Error("not-tlock");
  const headerLen = readU32(bytes, 8);
  if (headerLen <= 0 || headerLen > 1024 * 1024) throw new Error("not-tlock");
  let header; try { header = JSON.parse(dec.decode(bytes.subarray(12, 12 + headerLen))); }
  catch { throw new Error("not-tlock"); }
  if (header.v !== 1 || !(header.iter >= 100000 && header.iter <= 5000000) ||
      !(header.chunk >= 65536 && header.chunk <= 67108864)) throw new Error("not-tlock");
  const salt = unb64(header.salt), baseIv = unb64(header.iv);
  if (salt.length !== 16 || baseIv.length !== 12) throw new Error("not-tlock");
  const key = await deriveKey(password, salt, header.iter);
  let meta;
  try { meta = JSON.parse(dec.decode(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(header.metaIv) }, key, unb64(header.meta)))); }
  catch { throw new Error("wrong-password"); }
  const total = Math.max(1, Math.ceil(meta.size / header.chunk));
  const parts = []; let offset = 12 + headerLen;
  for (let i = 0; i < total; i++) {
    if (offset + 4 > bytes.length) throw new Error("truncated");
    const len = readU32(bytes, offset); offset += 4;
    if (len < 16 || len > header.chunk + 16 || offset + len > bytes.length) throw new Error("truncated");
    parts.push(new Uint8Array(await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: chunkIv(baseIv, i) }, key, bytes.subarray(offset, offset + len))));
    offset += len; onProgress((i + 1) / total);
  }
  const data = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0; for (const p of parts) { data.set(p, o); o += p.length; }
  return { data, meta };
}
if (typeof module !== "undefined") module.exports = { encryptBytes, decryptBytes, MAGIC, ITER, CHUNK };
