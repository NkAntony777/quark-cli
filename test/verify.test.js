// test/verify.test.js — 落盘校验（离线可跑）
//
// md5 口径提醒：夸克接口返回的 md5 是**混淆值**（实测见 lib/api.js REMOTE_MD5_OBFUSCATED），
// 所以 md5Match 恒为 null（未知），verified 以 **size** 为准 —— 与 bdp 的百度口径同款。

"use strict";

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { verifyLocalFile, describeHead } = require("../lib/verify");

function tmpFile(bytes, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-verify-"));
  const p = path.join(dir, name);
  fs.writeFileSync(p, bytes);
  return { dir, p };
}

test("大小一致：verified=true（size 闸）", async () => {
  const bytes = crypto.randomBytes(4096);
  const { dir, p } = tmpFile(bytes, "a.bin");
  try {
    const r = await verifyLocalFile({
      localPath: p,
      expected: { size: bytes.length, md5: crypto.createHash("md5").update(bytes).digest("hex") },
    });
    assert.strictEqual(r.verified, true);
    assert.strictEqual(r.sizeMatch, true);
    assert.strictEqual(r.size, bytes.length);
    // md5 口径（2026-12-04 P2 修复 · 全仓统一）：
    //   md5 = 网盘声明的混淆值；localMd5 = 本地文件的明文 MD5
    assert.strictEqual(r.md5, crypto.createHash("md5").update(bytes).digest("hex"), "md5 应是网盘声明值");
    assert.ok(/^[0-9a-f]{32}$/.test(r.localMd5), "localMd5 应是本地明文 MD5");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("有网盘 md5 时按混淆值口径：md5Match=null、md5Obfuscated=true（不误报失败）", async () => {
  const bytes = crypto.randomBytes(100);
  const { dir, p } = tmpFile(bytes, "b.bin");
  try {
    const r = await verifyLocalFile({
      localPath: p,
      expected: { size: bytes.length, md5: "0".repeat(32) },
    });
    assert.strictEqual(r.md5Obfuscated, true);
    assert.strictEqual(r.md5Match, null, "混淆值不可比对 → 未知(null)，不是 false");
    assert.strictEqual(r.sizeMatch, true);
    assert.strictEqual(r.verified, true);
    assert.strictEqual(r.md5, "0".repeat(32), "md5 应是网盘声明值");
    assert.strictEqual(r.expectedMd5, "0".repeat(32), "两个 md5 都要如实给出");
    assert.ok(/^[0-9a-f]{32}$/.test(r.localMd5), "localMd5 应是本地明文 MD5");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("大小对不上：sizeMatch=false、verified=false", async () => {
  const { dir, p } = tmpFile(crypto.randomBytes(100), "c.bin");
  try {
    const r = await verifyLocalFile({ localPath: p, expected: { size: 999, md5: "" } });
    assert.strictEqual(r.sizeMatch, false);
    assert.strictEqual(r.md5Match, null);
    assert.strictEqual(r.verified, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("没有预期值时只报事实（verified=null）", async () => {
  const { dir, p } = tmpFile(crypto.randomBytes(50), "d.bin");
  try {
    const r = await verifyLocalFile({ localPath: p });
    assert.strictEqual(r.verified, null);
    assert.strictEqual(r.verifiedBy, "none");
    // 没有远程参照 ⇒ md5 无从谈起（null），本地明文在 localMd5
    assert.strictEqual(r.md5, null, "没有网盘参照时 md5 应为 null");
    assert.ok(/^[0-9a-f]{32}$/.test(r.localMd5), "localMd5 应是本地明文 MD5");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("本地文件不存在：errno=6", async () => {
  await assert.rejects(
    () => verifyLocalFile({ localPath: path.join(os.tmpdir(), "definitely-missing-xyz") }),
    (e) => e.errno === 6
  );
});

test("文件头识别：PDF / PNG / ZIP / CSV(UTF-8 BOM)", () => {
  assert.strictEqual(describeHead(Buffer.from("%PDF-1.7\n...", "latin1")), "PDF");
  assert.strictEqual(describeHead(Buffer.from("89504e470d0a1a0a0000", "hex")), "PNG");
  assert.strictEqual(describeHead(Buffer.from("504b0304", "hex")), "ZIP");
  assert.strictEqual(describeHead(Buffer.from("efbbbf22e58e9fe", "hex")), "CSV/TSV (UTF-8 BOM)");
  assert.strictEqual(describeHead(Buffer.from("efbbbf68690a", "hex")), "TEXT (UTF-8 BOM)");
});
