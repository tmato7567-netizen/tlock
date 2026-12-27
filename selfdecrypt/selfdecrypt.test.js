// Node test: core encrypt -> generate self-decrypting html -> extract
// payload from html -> decrypt roundtrip; wrong password must fail.
// Run: node selfdecrypt/selfdecrypt.test.js   (from tlock-app/)
"use strict";
const assert = require("assert");
const crypto = require("crypto");
const { encryptBytes, decryptBytes } = require("../core/tlock-core.js");
const {
  buildSelfDecryptHtml,
  buildFromTemplate,
  bytesToPayload,
  payloadToBytes,
  PLACEHOLDER,
} = require("./generate.js");

function extractPayload(html) {
  const m = /<script type="text\/plain" id="tlock-payload">([\s\S]*?)<\/script>/.exec(html);
  assert(m, "payload script block present");
  return m[1];
}

(async () => {
  const password = "correct horse 电池 staple";
  // >2 payload chunks (49152 B each) of binary data, plus a marker that
  // must not leak into the generated html in plaintext.
  const marker = "PLAINTEXT-MARKER-秘密内容-12345";
  const body = crypto.randomBytes(150000);
  const sample = new Uint8Array(Buffer.concat([Buffer.from(marker, "utf8"), body]));
  const evilName = '"><script>alert(1)</' + "script> 照片.png";

  const tlockBytes = await encryptBytes(sample, password, {
    name: evilName, type: "image/png", size: sample.length, modified: 123,
  });
  const html = buildSelfDecryptHtml(tlockBytes);

  // Structure / safety checks on the generated file.
  assert(!html.includes(PLACEHOLDER), "placeholder replaced");
  assert(!html.includes(marker), "plaintext not present in html");
  assert(!html.includes(evilName), "original filename not present in html (encrypted meta)");
  assert(!/https?:\/\//.test(html), "no external resources / network references");
  assert(html.includes('id="btn-unlock"'), "password unlock UI embedded");
  assert(html.includes('id="btn-encrypt"'), "built-in encryptor panel embedded");
  assert(html.includes('id="btn-lock"'), "lock (restore encrypted state) embedded");
  // Single first-screen interface: everything in place, no navigation.
  assert(html.includes('id="main-card"') && html.includes('id="status-bar"') &&
    html.includes('id="unlocked-panel"') && html.includes('id="preview"'),
    "single-screen layout: status bar + in-place unlocked panel + preview area");
  assert(!html.includes("window.open") && !/location\s*[.=]/.test(html) &&
    !html.includes('target="_blank"'), "no new window / page navigation anywhere");

  // Embedded runtime must at least parse as valid JS.
  const runtime = /<script id="tlock-runtime">([\s\S]*?)<\/script>/.exec(html);
  assert(runtime, "runtime script present");
  new Function(runtime[1]); // syntax check only, not executed

  // Extract payload exactly like the runtime does and roundtrip.
  const extracted = payloadToBytes(extractPayload(html));
  assert.deepStrictEqual(Buffer.from(extracted), Buffer.from(tlockBytes),
    "payload extracted from html is byte-identical to the .tlock ciphertext");

  const { data, meta } = await decryptBytes(extracted, password);
  assert.deepStrictEqual(Buffer.from(data), Buffer.from(sample), "decrypted data roundtrip");
  assert.strictEqual(meta.name, evilName, "meta filename roundtrip");
  assert.strictEqual(meta.type, "image/png");

  // Wrong password must be rejected.
  await assert.rejects(() => decryptBytes(extracted, "wrong-password"),
    /wrong-password/, "wrong password rejected");

  // Empty file edge case.
  const emptyTlock = await encryptBytes(new Uint8Array(0), password,
    { name: "empty.txt", type: "text/plain", size: 0, modified: 0 });
  const emptyHtml = buildSelfDecryptHtml(emptyTlock);
  const emptyBack = await decryptBytes(payloadToBytes(extractPayload(emptyHtml)), password);
  assert.strictEqual(emptyBack.data.length, 0, "empty file roundtrip");
  assert.strictEqual(emptyBack.meta.name, "empty.txt");

  // Simulate the built-in encryptor path: the runtime takes a pristine
  // copy of its own document and swaps in a freshly encrypted payload
  // with the same regex used in template.html.
  const second = new TextEncoder().encode("第二个文件 second file");
  const secondTlock = await encryptBytes(second, "second-pw-123",
    { name: "second.txt", type: "text/plain", size: second.length, modified: 0 });
  const regenerated = html.replace(
    /(<script[^>]*id="tlock-payload"[^>]*>)[\s\S]*?(<\/script>)/,
    (m, open, close) => open + "\n" + bytesToPayload(secondTlock) + "\n" + close);
  assert(regenerated !== html, "payload swap changed the document");
  const secondBack = await decryptBytes(payloadToBytes(extractPayload(regenerated)), "second-pw-123");
  assert.deepStrictEqual(Buffer.from(secondBack.data), Buffer.from(second),
    "regenerated self-decrypting file roundtrip");
  await assert.rejects(
    () => decryptBytes(payloadToBytes(extractPayload(regenerated)), password),
    /wrong-password/, "old password does not open regenerated file");

  // Template validation.
  assert.throws(() => buildFromTemplate("<html>no placeholder</html>", tlockBytes),
    /exactly one/, "template without placeholder rejected");
  assert.throws(() => payloadToBytes("garbage"), /bad-payload/, "garbage payload rejected");


  // ---- Browse parsers (zip list/extract, docx/xlsx/pptx/csv) ----
  const fs = require("fs");
  const path = require("path");
  const vm = require("vm");
  const zlib = require("zlib");
  const template = fs.readFileSync(path.join(__dirname, "template.html"), "utf8");
  const pure = /\/\*__PURE_START__\*\/([\s\S]*?)\/\*__PURE_END__\*\//.exec(template);
  assert(pure, "pure browse parser section present");
  const ctx = { TextDecoder, DecompressionStream, Blob, console };
  vm.createContext(ctx);
  vm.runInContext(pure[1] +
    "\nthis.__api = {parseZipEntries, extractZipEntry, parseDocx, parseXlsx," +
    " parsePptx, parseCsv, decodeTextBytes, stripBidi};", ctx);
  const api = ctx.__api;

  // Minimal zip builder (stored + deflate) for fixtures.
  const CRC_TABLE = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c;
    }
    return t;
  })();
  function crc32(buf) {
    let c = -1;
    for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  }
  function buildZip(entries) {
    const locals = [], centrals = [];
    let offset = 0;
    for (const e of entries) {
      const nameBytes = Buffer.from(e.name, "utf8");
      const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
      const method = e.method != null ? e.method : 8;
      const comp = method === 8 ? zlib.deflateRawSync(data) : data;
      const crc = crc32(data);
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4);
      lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(method, 8);
      lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18);
      lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameBytes.length, 26);
      locals.push(lh, nameBytes, comp);
      const ch = Buffer.alloc(46);
      ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
      ch.writeUInt16LE(0x800, 8); ch.writeUInt16LE(method, 10);
      ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20);
      ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nameBytes.length, 28);
      ch.writeUInt32LE(offset, 42);
      centrals.push(ch, nameBytes);
      offset += 30 + nameBytes.length + comp.length;
    }
    const cd = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
    return new Uint8Array(Buffer.concat([...locals, cd, eocd]));
  }
  const pngBytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from("PNG-MARKER")]);
  const docxBytes = buildZip([
    { name: "word/document.xml", data:
      '<?xml version="1.0"?><w:document xmlns:w="urn:x" xmlns:a="urn:y" xmlns:r="urn:z"><w:body>' +
      "<w:p><w:r><w:t>标题 DOCX-MARKER</w:t></w:r></w:p>" +
      "<w:p><w:r><w:t>正文第二段</w:t></w:r></w:p>" +
      "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>DOCX-TABLE-MARKER</w:t></w:r></w:p></w:tc>" +
      "<w:tc><w:p><w:r><w:t>42</w:t></w:r></w:p></w:tc></w:tr></w:tbl>" +
      '<w:p><w:r><a:blip r:embed="rId1"/></w:r></w:p>' +
      "</w:body></w:document>" },
    { name: "word/_rels/document.xml.rels", data:
      '<?xml version="1.0"?><Relationships xmlns="urn:r">' +
      '<Relationship Id="rId1" Type="image" Target="media/image1.png"/></Relationships>' },
    { name: "word/media/image1.png", data: pngBytes, method: 0 },
  ]);
  const xlsxBytes = buildZip([
    { name: "xl/workbook.xml", data:
      '<?xml version="1.0"?><workbook xmlns="urn:x" xmlns:r="urn:z"><sheets>' +
      '<sheet name="库存" sheetId="1" r:id="rId1"/>' +
      '<sheet name="第二表" sheetId="2" r:id="rId2"/></sheets></workbook>' },
    { name: "xl/_rels/workbook.xml.rels", data:
      '<?xml version="1.0"?><Relationships xmlns="urn:r">' +
      '<Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="worksheet" Target="worksheets/sheet2.xml"/></Relationships>' },
    { name: "xl/sharedStrings.xml", data:
      '<?xml version="1.0"?><sst xmlns="urn:x"><si><t>苹果</t></si><si><t>XLSX-MARKER</t></si></sst>' },
    { name: "xl/worksheets/sheet1.xml", data:
      '<?xml version="1.0"?><worksheet xmlns="urn:x"><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
      '<row r="2"><c r="A2"><v>12</v></c><c r="B2"><f>A2*2</f><v>24</v></c>' +
      '<c r="C2"><f>SUM(A2:B2)</f></c></row>' +
      "</sheetData></worksheet>" },
    { name: "xl/worksheets/sheet2.xml", data:
      '<?xml version="1.0"?><worksheet xmlns="urn:x"><sheetData>' +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>XLSX-SHEET2-MARKER</t></is></c></row>' +
      "</sheetData></worksheet>" },
  ]);
  const pptxBytes = buildZip([
    { name: "ppt/slides/slide1.xml", data:
      '<?xml version="1.0"?><p:sld xmlns:p="urn:x" xmlns:a="urn:y">' +
      "<a:p><a:r><a:t>PPTX-MARKER 第一页</a:t></a:r></a:p></p:sld>" },
    { name: "ppt/slides/slide2.xml", data:
      '<?xml version="1.0"?><p:sld xmlns:p="urn:x" xmlns:a="urn:y">' +
      "<a:p><a:r><a:t>PPTX-PAGE2-MARKER</a:t></a:r></a:p></p:sld>" },
  ]);
  const innerZip = buildZip([
    { name: "内层/深处.txt", data: "INNER-MARKER 深处文本" },
    { name: "内层图.png", data: pngBytes, method: 0 },
  ]);
  const outerZip = buildZip([
    { name: "说明.txt", data: "TXT-MARKER 说明" },
    { name: "照片/橙猫.png", data: pngBytes, method: 0 },
    { name: "文档/报告.docx", data: docxBytes },
    { name: "文档/表格.xlsx", data: xlsxBytes },
    { name: "文档/演示.pptx", data: pptxBytes },
    { name: "数据.csv", data: '名称,数量,备注\n苹果,12,CSV-MARKER\n橙子,30,"带,逗号"\n' },
    { name: "内层包.zip", data: innerZip },
    { name: "空文件夹/", data: "", method: 0 },
  ]);

  const budget = { remaining: 512 * 1024 * 1024 };
  const parsedOuter = api.parseZipEntries(outerZip);
  assert.strictEqual(parsedOuter.fileCount, 7, "outer zip file count");
  assert(parsedOuter.entries.some((e) => e.isDir && e.name === "空文件夹/"),
    "empty folder listed");
  const byName = Object.fromEntries(parsedOuter.entries.map((e) => [e.name, e]));
  const txtBack = await api.extractZipEntry(outerZip, byName["说明.txt"],
    { maxBytes: 1024 * 1024, budget });
  assert(api.decodeTextBytes(txtBack).includes("TXT-MARKER"), "deflate entry extract");
  const pngBack = await api.extractZipEntry(outerZip, byName["照片/橙猫.png"],
    { maxBytes: 1024 * 1024, budget });
  assert(Buffer.from(pngBack).equals(pngBytes), "stored entry extract");

  // Nested zip: extract inner, list it, extract its file.
  const innerBack = await api.extractZipEntry(outerZip, byName["内层包.zip"],
    { maxBytes: 64 * 1024 * 1024, budget });
  const parsedInner = api.parseZipEntries(innerBack);
  assert.strictEqual(parsedInner.fileCount, 2, "nested zip file count");
  const deep = parsedInner.entries.find((e) => e.name === "内层/深处.txt");
  const deepBack = await api.extractZipEntry(innerBack, deep,
    { maxBytes: 1024 * 1024, budget });
  assert(api.decodeTextBytes(deepBack).includes("INNER-MARKER"), "nested entry extract");

  // Document parsers.
  const docx = await api.parseDocx(docxBytes, budget);
  const docxText = JSON.stringify(docx.blocks);
  assert(docxText.includes("DOCX-MARKER") && docxText.includes("DOCX-TABLE-MARKER"),
    "docx paragraphs + table extracted");
  assert.strictEqual(docx.images.length, 1, "docx embedded image via rels");
  assert(Buffer.from(docx.images[0].data).equals(pngBytes), "docx image bytes");

  const xlsx = await api.parseXlsx(xlsxBytes, budget);
  assert.strictEqual(xlsx.sheets.length, 2, "xlsx two sheets");
  assert.strictEqual(xlsx.sheets[0].name, "库存");
  assert.deepStrictEqual([...xlsx.sheets[0].rows[0]], ["苹果", "XLSX-MARKER"],
    "xlsx shared strings");
  assert.strictEqual(xlsx.sheets[0].rows[1][1], "24", "xlsx formula cached value");
  assert.strictEqual(xlsx.sheets[0].rows[1][2], "=SUM(A2:B2)",
    "xlsx formula without cache shows formula text");
  assert(JSON.stringify(xlsx.sheets[1].rows).includes("XLSX-SHEET2-MARKER"),
    "xlsx second sheet inlineStr");

  const pptx = await api.parsePptx(pptxBytes, budget);
  assert.strictEqual(pptx.slides.length, 2, "pptx two slides");
  assert(pptx.slides[0].paras.join("").includes("PPTX-MARKER"), "pptx slide1 text");
  assert(pptx.slides[1].paras.join("").includes("PPTX-PAGE2-MARKER"), "pptx slide2 text");

  const csv = api.parseCsv(new TextEncoder().encode(
    '名称,数量,备注\n苹果,12,CSV-MARKER\n橙子,30,"带,逗号"\n'));
  assert.strictEqual(csv.rows[1][2], "CSV-MARKER", "csv cell");
  assert.strictEqual(csv.rows[2][2], "带,逗号", "csv quoted comma");

  // XML with DOCTYPE/ENTITY must be rejected (XXE guard).
  const evilDocx = buildZip([{ name: "word/document.xml", data:
    '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>' +
    "<w:document xmlns:w=\"urn:x\"><w:body><w:p><w:r><w:t>&e;</w:t></w:r></w:p></w:body></w:document>" }]);
  await assert.rejects(() => api.parseDocx(evilDocx, { remaining: 1e9 }),
    /xml-doctype/, "docx DOCTYPE rejected");

  // Bidi controls stripped from names/text.
  assert.strictEqual(api.stripBidi("a‮b⁦c​d"), "abcd", "bidi strip");

  // Whole outer zip through the real encrypt -> html -> decrypt chain.
  const zipTlock = await encryptBytes(outerZip, password,
    { name: "压缩包.zip", type: "application/zip", size: outerZip.length, modified: 0 });
  const zipHtml = buildSelfDecryptHtml(zipTlock);
  assert(zipHtml.includes("parseZipEntries") && zipHtml.includes("renderZipList"),
    "zip browse runtime embedded");
  const zipBack = await decryptBytes(payloadToBytes(extractPayload(zipHtml)), password);
  assert.strictEqual(api.parseZipEntries(zipBack.data).fileCount, 7,
    "encrypted zip roundtrip list");
  await assert.rejects(
    () => decryptBytes(payloadToBytes(extractPayload(zipHtml)), "wrong"),
    /wrong-password/, "zip wrong password rejected");

  // 3号 acceptance samples, when present in the repo.
  const samplesDir = path.join(__dirname, "..", "selfdecrypt-acceptance", "samples");
  if (fs.existsSync(samplesDir)) {
    const sampleZip = new Uint8Array(fs.readFileSync(path.join(samplesDir, "压缩包.zip")));
    const sp = api.parseZipEntries(sampleZip);
    const names = sp.entries.map((e) => e.name);
    for (const want of ["说明.txt", "照片/橙猫.png", "文档/报告.docx",
        "文档/表格.xlsx", "内层包.zip", "空文件夹/"])
      assert(names.includes(want), "sample zip lists " + want);
    const sDocx = await api.parseDocx(
      new Uint8Array(fs.readFileSync(path.join(samplesDir, "文档-带图.docx"))),
      { remaining: 512 * 1024 * 1024 });
    assert(JSON.stringify(sDocx.blocks).includes("DOCX-MARKER"), "sample docx marker");
    assert(sDocx.images.length >= 1, "sample docx image");
    const sXlsx = await api.parseXlsx(
      new Uint8Array(fs.readFileSync(path.join(samplesDir, "表格.xlsx"))),
      { remaining: 512 * 1024 * 1024 });
    assert(sXlsx.sheets.length >= 2, "sample xlsx sheets");
    assert(JSON.stringify(sXlsx.sheets).includes("XLSX-SHEET2-MARKER"),
      "sample xlsx sheet2 marker");
    const sPptx = await api.parsePptx(
      new Uint8Array(fs.readFileSync(path.join(samplesDir, "演示.pptx"))),
      { remaining: 512 * 1024 * 1024 });
    assert(JSON.stringify(sPptx.slides).includes("PPTX-MARKER"), "sample pptx marker");
    const sCsv = api.parseCsv(
      new Uint8Array(fs.readFileSync(path.join(samplesDir, "数据.csv"))));
    assert(JSON.stringify(sCsv.rows).includes("CSV-MARKER"), "sample csv marker");
    const sGbk = api.parseCsv(
      new Uint8Array(fs.readFileSync(path.join(samplesDir, "数据-GBK.csv"))));
    assert(JSON.stringify(sGbk.rows).includes("CSV-GBK-MARKER") &&
      JSON.stringify(sGbk.rows).includes("苹果"), "sample GBK csv not mojibake");
    console.log("acceptance samples: parsed ok");
  }

  console.log("selfdecrypt.test.js: all tests passed");
  console.log("sample " + sample.length + " B -> tlock " + tlockBytes.length +
    " B -> self-decrypting html " + Buffer.byteLength(html, "utf8") + " B");
})().catch((err) => { console.error(err); process.exit(1); });
