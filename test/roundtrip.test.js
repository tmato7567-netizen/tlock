const assert = require("assert");
const crypto = require("crypto");
const { encryptBytes, decryptBytes } = require("../core/tlock-core.js");
(async () => {
  for (const size of [0, 1, 1024, 5 * 1024 * 1024 + 123]) { // incl. multi-chunk
    const data = new Uint8Array(crypto.randomBytes(size));
    const locked = await encryptBytes(data, "Tomato2026!cat", { name: "测试🎵.mp3", type: "audio/mpeg" });
    assert.strictEqual(Buffer.from(locked.subarray(0, 8)).toString(), "TLOCK001");
    const { data: back, meta } = await decryptBytes(locked, "Tomato2026!cat");
    assert.deepStrictEqual(Buffer.from(back), Buffer.from(data), "roundtrip " + size);
    assert.strictEqual(meta.name, "测试🎵.mp3");
    await assert.rejects(decryptBytes(locked, "wrong-password"), /wrong-password/);
    const tampered = new Uint8Array(locked); tampered[tampered.length - 1] ^= 1;
    await assert.rejects(decryptBytes(tampered, "Tomato2026!cat"));
    console.log("ok size=" + size + " locked=" + locked.length);
  }
  console.log("ALL PASS");
})().catch((e) => { console.error(e); process.exit(1); });
