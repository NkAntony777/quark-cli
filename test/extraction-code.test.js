// test/extraction-code.test.js — 提取码纪律（硬要求）
//
// 五条断言：
//   ① 无码分享**明确报错**（errno=7），不静默走错路径；
//   ② 码的字符集/长度限制写进错误信息；
//   ③ 成功与失败的输出里**都不出现**码；
//   ④ 码**不落盘**（配置目录、缓存目录、产物文件里都没有）；
//   ⑤ 脱敏闸对"登记过的码"和"形如 pwd= 的参数"都生效。

"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const share = require("../lib/share");
const sanitize = require("../lib/sanitize");
const { startFakeServer } = require("./helpers/fake-server");
const { runCli } = require("./helpers/run-cli");

const SECRET = "Zq7x"; // 合成的测试码（合成夹具，不是真实提取码）

test("无码分享：明确报错，errno=7，消息里说明要 --pwd", () => {
  assert.throws(
    () => share.planTransfer("https://pan.quark.cn/s/AbCdEf12"),
    (e) => {
      assert.strictEqual(e.errno, 7);
      assert.ok(/提取码/.test(e.message));
      assert.ok(/--pwd/.test(e.message));
      return true;
    }
  );
});

test("提取码字符集与长度限制写进错误信息", () => {
  assert.throws(
    () => share.planTransfer("https://pan.quark.cn/s/AbCdEf12", "ab cd"),
    (e) => {
      assert.strictEqual(e.errno, 7);
      assert.ok(/4 位字母或数字/.test(e.message), "错误信息应写明字符集与长度限制");
      return true;
    }
  );
  assert.throws(
    () => share.planTransfer("https://pan.quark.cn/s/AbCdEf12", "ABCDE"),
    (e) => e.errno === 7
  );
});

test("归一化后的分享链接不带码", () => {
  const plan = share.planTransfer("https://pan.quark.cn/s/AbCdEf12?pwd=" + SECRET, undefined);
  assert.strictEqual(plan.url, "https://pan.quark.cn/s/AbCdEf12");
  assert.ok(!plan.url.includes(SECRET));
});

test("命令行给的码优先于链接里的码", () => {
  const plan = share.planTransfer("https://pan.quark.cn/s/AbCdEf12?pwd=AAAA", "BBBB");
  assert.strictEqual(plan.password, "BBBB");
});

test("脱敏闸：登记过的码在文本里被打码", () => {
  sanitize.clearSecrets();
  sanitize.registerSecret(SECRET);
  const text = "code is " + SECRET + " here";
  const out = sanitize.scrubText(text);
  assert.ok(!out.includes(SECRET), "登记过的码必须被打码");
  assert.ok(out.includes("***"));
  sanitize.clearSecrets();
});

test("脱敏闸：形如 pwd=xxx 的参数默认就打码", () => {
  const out = sanitize.scrubText("https://pan.quark.cn/s/abc?pwd=9876&x=1");
  assert.ok(!out.includes("9876"), "query 里的 pwd 参数必须被打码");
});

test("transfer 失败时输出里不出现提取码", async () => {
  const server = await startFakeServer(() => ({ status: 500, body: { status: 500, code: 50001, message: "boom " + SECRET } }));
  try {
    const r = await runCli(
      ["transfer", "https://pan.quark.cn/s/AbCdEf12", "--pwd", SECRET, "--yes", "--json"],
      { QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1" }
    );
    assert.notStrictEqual(r.status, 0);
    assert.ok(!r.stdout.includes(SECRET), "stdout 不得出现提取码");
    assert.ok(!r.stderr.includes(SECRET), "stderr 不得出现提取码");
  } finally {
    await server.close();
  }
});

test("transfer --dry-run 的输出里不出现提取码", async () => {
  const r = await runCli(
    ["transfer", "https://pan.quark.cn/s/AbCdEf12", "--pwd", SECRET, "--dry-run", "--json"]
  );
  assert.strictEqual(r.status, 0);
  assert.ok(!r.stdout.includes(SECRET), "dry-run 输出不得出现提取码");
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.dryRun, true);
  assert.ok(!JSON.stringify(j).includes(SECRET));
});

test("提取码不落盘：配置目录 / 缓存目录 / 当前目录里都找不到它", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "quark-pwd-"));
  const cfgDir = path.join(tmp, "cfg");
  const work = path.join(tmp, "work");
  fs.mkdirSync(work, { recursive: true });
  const server = await startFakeServer(() => ({ status: 500, body: { status: 500, code: 50001, message: "boom" } }));
  try {
    const r = await runCli(
      ["transfer", "https://pan.quark.cn/s/AbCdEf12", "--pwd", SECRET, "--yes", "--json"],
      {
        QUARK_API_BASE: server.url,
        QUARK_COOKIE: "dummy=1",
        QUARK_CONFIG_DIR: cfgDir,
        QUARK_HOME: cfgDir,
        QUARK_CACHE_DIR: path.join(cfgDir, "cache"),
      }
    );
    assert.notStrictEqual(r.status, 0);
    for (const root of [cfgDir, work]) {
      if (!fs.existsSync(root)) continue;
      for (const file of fs.readdirSync(root, { recursive: true })) {
        const p = path.join(root, String(file));
        if (!fs.statSync(p).isFile()) continue;
        const content = fs.readFileSync(p);
        assert.ok(!content.includes(SECRET), "文件里不得出现提取码: " + p);
      }
    }
  } finally {
    await server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
