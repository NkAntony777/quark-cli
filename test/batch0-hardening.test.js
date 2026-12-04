// test/batch0-hardening.test.js — 第 0 批：契约硬化与只读能力补齐
//
// 每组用例都对应一项修复，且**修复前是红的**（见提交说明里的"修复前红"实测记录）：
//   A1 --json-file 真写文件（此前 flag 未注册，是死代码）
//   A2 --profile 是全局选项（此前除 login 外全被静默丢弃）
//   A3 未知选项报错（此前被静默 delete）
//   B1 远端可控字段（文件名）去控制字符
//   B2 本地路径脱敏（配置布局类字段）
//   B3 lib/guard.js 护栏：上传/写/删根/正则 ReDoS
//   C  会话类型判定（web 能下载 / app 不能）+ doctor 输出
//   D  error --list / profile use|unset / search --glob --fields / get --dry-run

"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { startFakeServer, ok } = require("./helpers/fake-server");
const { runCli } = require("./helpers/run-cli");

const guard = require("../lib/guard");
const sanitize = require("../lib/sanitize");

// ── A1：--json-file 真写文件 ──────────────────────────────────────────
test("A1 --json-file：真写文件（UTF-8），内容是完整 JSON 信封", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      return ok({ list: [{ fid: "f1", file_name: "a.txt", dir: false, size: 1 }], metadata: { total: 1 } });
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-jsonfile-"));
  const outFile = path.join(dir, "out.json");
  try {
    const r = await runCli(["ls", "/", "--json-file", outFile], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.ok(fs.existsSync(outFile), "--json-file 必须真的写文件");
    const text = fs.readFileSync(outFile, "utf8");
    const j = JSON.parse(text);
    assert.strictEqual(j.ok, true);
    assert.strictEqual(j.count, 1);
    assert.ok(j.meta && j.meta.command === "ls");
    // stdout 只回路径，不回 JSON（与 bdp 同款）
    assert.strictEqual(r.stdout.trim(), outFile);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    await server.close();
  }
});

test("A1 --json-file：失败路径也写文件", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-jsonfile-"));
  const outFile = path.join(dir, "fail.json");
  try {
    const r = await runCli(["get", "/x", "--json-file", outFile], { QUARK_COOKIE: "dummy=1" });
    assert.notStrictEqual(r.status, 0);
    assert.ok(fs.existsSync(outFile), "失败路径也要写文件");
    const j = JSON.parse(fs.readFileSync(outFile, "utf8"));
    assert.strictEqual(j.ok, false);
    assert.ok(j.error);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── A2：--profile 是全局选项 ──────────────────────────────────────────
test("A2 --profile：对任何命令都生效（命令前后皆可）", async () => {
  const r1 = await runCli(["--profile", "alpha", "whoami", "--json"], { QUARK_COOKIE: "dummy=1" });
  assert.strictEqual(r1.status, 0, r1.stdout + r1.stderr);
  const j1 = JSON.parse(r1.stdout);
  assert.strictEqual(j1.profile, "alpha");
  assert.strictEqual(j1.meta.profile, "alpha");

  // 命令之后给也一样
  const r2 = await runCli(["whoami", "--profile", "beta", "--json"], { QUARK_COOKIE: "dummy=1" });
  assert.strictEqual(r2.status, 0, r2.stdout + r2.stderr);
  assert.strictEqual(JSON.parse(r2.stdout).profile, "beta");
});

test("A2 --profile：doctor 也认（此前会被当成未知选项丢掉）", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/config") return ok({});
    if (url.pathname === "/1/clouddrive/member") return ok({ member_type: "VIP" });
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["doctor", "--profile", "gamma", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.profile, "gamma");
    assert.strictEqual(j.meta.profile, "gamma");
  } finally {
    await server.close();
  }
});

// ── A3：未知选项报错 ──────────────────────────────────────────────────
test("A3 未知选项：errno=2 并列出支持的选项（不再静默丢弃）", async () => {
  const r = await runCli(["ls", "/", "--bogus-flag", "xyz", "--json"], { QUARK_COOKIE: "dummy=1" });
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.ok, false);
  assert.strictEqual(j.errno, 2);
  assert.ok(/bogus-flag/.test(j.error), "错误信息要指名道姓：" + j.error);
  assert.ok(/json/.test(j.error), "应列出该命令支持的选项");
  assert.deepStrictEqual(j.unknownOptions, ["bogus-flag"]);
});

// ── B1：远端可控字段去控制字符 ────────────────────────────────────────
test("B1 文件名里的控制字符被清掉（防终端注入）", () => {
  const evil = "invoice\u001b[2J\u202Egnp.exe";
  const cleaned = sanitize.sanitizeControl(evil);
  assert.ok(!cleaned.includes("\u001b"), "ESC 必须被删");
  assert.ok(!cleaned.includes("\u202E"), "方向控制符必须被删（扩展名伪装）");
  assert.ok(cleaned.includes("invoice"));
});

test("B1 sanitizeRemoteFields：深度清洗结构里的所有字符串", () => {
  const out = sanitize.sanitizeRemoteFields({
    name: "a\u0000b",
    entries: [{ name: "c\u001bd" }],
  });
  assert.strictEqual(out.name, "ab");
  assert.strictEqual(out.entries[0].name, "cd");
});

test("B1 合法排版字符不被误删（功能性数据不丢）", () => {
  // U+200B ZWSP / U+200D ZWJ / U+00AD 软连字符：波斯语、emoji 组合序列常见
  const keep = "a\u200Bb\u200Dc\u00Ad";
  assert.strictEqual(sanitize.sanitizeControl(keep), keep);
});

// ── B2：本地路径脱敏 ──────────────────────────────────────────────────
test("B2 配置布局类字段被脱敏（用户名不泄漏）", () => {
  const out = sanitize.redactEnvelopePaths({
    configFile: "C:\\Users\\alice\\.quark-cli\\config.json",
    profile: "default",
  });
  assert.ok(!out.configFile.includes("alice"), "用户名必须被遮住：" + out.configFile);
  assert.ok(out.configFile.includes("<local-path>"));
  assert.strictEqual(out.profile, "default");
});

test("B2 localPath 保留原值（Agent 要用的产物路径，脱敏了就不可用）", () => {
  const out = sanitize.redactEnvelopePaths({
    localPath: "C:\\Users\\alice\\out\\movie.bin",
  });
  assert.strictEqual(out.localPath, "C:\\Users\\alice\\out\\movie.bin");
});

test("B2 网盘路径不受影响（脱敏它等于毁数据）", () => {
  const out = sanitize.redactEnvelopePaths({ path: "/来自：分享/报告.pdf" });
  assert.strictEqual(out.path, "/来自：分享/报告.pdf");
});

// ── B3：lib/guard.js 护栏 ─────────────────────────────────────────────
test("B3 拒绝上传凭证类本地文件", () => {
  assert.throws(() => guard.assertSafeLocalUpload("C:\\x\\config.json"), /拒绝上传敏感本地文件/);
  assert.throws(() => guard.assertSafeLocalUpload("C:\\x\\.env"), /拒绝上传敏感本地文件/);
  assert.throws(() => guard.assertSafeLocalUpload("C:\\x\\id_rsa"), /拒绝上传敏感本地文件/);
});

test("B3 拒绝写入凭证类本地路径", () => {
  assert.throws(() => guard.assertSafeLocalWrite("C:\\x\\.npmrc"), /拒绝写入敏感本地路径/);
});

test("B3 允许普通文件", () => {
  assert.strictEqual(guard.assertSafeLocalUpload("C:\\x\\movie.bin"), true);
  assert.strictEqual(guard.assertSafeLocalWrite("C:\\x\\out\\movie.bin"), true);
});

test("B3 拒绝删除网盘根目录", () => {
  assert.throws(() => guard.assertNotRootRemotePath("/"), /拒绝删除网盘根目录/);
  assert.throws(() => guard.assertNotRootRemotePath(""), /拒绝删除网盘根目录/);
  assert.strictEqual(guard.assertNotRootRemotePath("/a/b"), true);
});

test("B3 正则护栏：拦下嵌套量词与重叠交替（ReDoS）", () => {
  assert.throws(() => guard.safeUserRegExp("(.+)+"), /灾难性回溯/);
  assert.throws(() => guard.safeUserRegExp("(a*)*"), /灾难性回溯/);
  // B 类：同层重叠交替 + 外层量词（旧实现只看嵌套量词，会漏掉这一类）
  assert.throws(() => guard.safeUserRegExp("(a|a)*b"), /灾难性回溯/);
  assert.throws(() => guard.safeUserRegExp("(a|ab)*b"), /灾难性回溯/);
  // 超长
  assert.throws(() => guard.safeUserRegExp("a".repeat(2000)), /正则过长/);
  // 正常正则放行
  assert.ok(guard.safeUserRegExp("^abc.*\\.pdf$") instanceof RegExp);
});

test("B3 正则护栏：语法错误继续以 SyntaxError 抛出", () => {
  assert.throws(() => guard.safeUserRegExp("["), (e) => e instanceof SyntaxError);
});

test("B3 正则执行超时兜底：危险正则被 worker 超时中止（不卡死进程）", async () => {
  const t0 = Date.now();
  await assert.rejects(
    () => guard.testUserRegExpSync("(a+)+$", "a".repeat(40) + "b", { timeoutMs: 800 }),
    /正则匹配超时/
  );
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 10000, "应被超时中止，实际耗时 " + elapsed + " ms");
});

// ── C：会话类型判定 ──────────────────────────────────────────────────
test("C 会话判定：网页版会话（__pus + __puus）可下载", () => {
  const { classifySession } = require("../lib/browser-login");
  const c = classifySession([
    { name: "__pus", value: "x", domain: ".quark.cn" },
    { name: "__puus", value: "y", domain: ".quark.cn" },
    { name: "__kp", value: "z", domain: ".quark.cn" },
  ]);
  assert.strictEqual(c.sessionType, "web");
  assert.strictEqual(c.canDownload, true);
});

test("C 会话判定：APP 扫码会话（只有 __pus）不能下载", () => {
  const { classifySession } = require("../lib/browser-login");
  const c = classifySession([
    { name: "__pus", value: "x", domain: ".quark.cn" },
    { name: "__kp", value: "z", domain: ".quark.cn" },
  ]);
  assert.strictEqual(c.sessionType, "app");
  assert.strictEqual(c.canDownload, false);
});

test("C 会话判定：没有会话标记时是 unknown（不猜）", () => {
  const { classifySession } = require("../lib/browser-login");
  const c = classifySession([]);
  assert.strictEqual(c.sessionType, "unknown");
  assert.strictEqual(c.canDownload, null);
});

test("C doctor：输出会话类型与下载能力", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/config") return ok({});
    if (url.pathname === "/1/clouddrive/member") return ok({ member_type: "VIP" });
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    // 网页版会话 cookie（含 __puus）
    const webCookie = "__pus=1; __puus=1; __kp=1; __uid=1";
    const r = await runCli(["doctor", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: webCookie,
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.login.sessionType, "web");
    assert.strictEqual(j.login.canDownload, true);

    // APP 扫码会话 cookie（只有 __pus）
    const appCookie = "__pus=1; __kp=1; __uid=1";
    const r2 = await runCli(["doctor", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: appCookie,
    });
    const j2 = JSON.parse(r2.stdout);
    assert.strictEqual(j2.login.sessionType, "app");
    assert.strictEqual(j2.login.canDownload, false);
    assert.ok(/不能下载/.test(j2.login.downloadHint), "要明确说不能下载：" + j2.login.downloadHint);
  } finally {
    await server.close();
  }
});

// ── D：只读能力补齐 ──────────────────────────────────────────────────
test("D error --list：离线列出全部错误码", async () => {
  const r = await runCli(["error", "--list", "--json"]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.ok(j.count > 0);
  assert.strictEqual(j.errors.length, j.count);
  for (const e of j.errors) {
    assert.ok(e.code && e.name && e.severity && typeof e.retryable === "boolean");
    assert.ok(e.description && e.action);
  }
});

test("D error --list：--verbose 才给 internalDetail", async () => {
  const r1 = await runCli(["error", "--list", "--json"]);
  const j1 = JSON.parse(r1.stdout);
  assert.strictEqual(j1.errors[0].internalDetail, undefined);
  const r2 = await runCli(["error", "--list", "--verbose", "--json"]);
  const j2 = JSON.parse(r2.stdout);
  assert.ok(j2.errors.some((e) => typeof e.internalDetail === "string" && e.internalDetail.length > 0));
});

test("D profile use：切到已存在的 profile；不存在的报错（不静默新建）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-prof-"));
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({ profiles: { work: { cookie: "x=1" }, home: { cookie: "y=1" } } }),
    "utf8"
  );
  try {
    const r1 = await runCli(["profile", "use", "work", "--json"], { QUARK_CONFIG_DIR: dir });
    assert.strictEqual(r1.status, 0, r1.stdout + r1.stderr);
    assert.strictEqual(JSON.parse(r1.stdout).profile, "work");
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));
    assert.strictEqual(saved.activeProfile, "work");

    // 不存在 → 报错，不静默新建空 profile
    const r2 = await runCli(["profile", "use", "nope", "--json"], { QUARK_CONFIG_DIR: dir });
    assert.strictEqual(r2.status, 2);
    const j2 = JSON.parse(r2.stdout);
    assert.ok(/不存在/.test(j2.error));
    const saved2 = JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));
    assert.strictEqual(saved2.activeProfile, "work", "失败的 use 不得改变当前 profile");
    assert.ok(!saved2.profiles.nope, "失败的 use 不得新建 profile");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("D profile unset：切回默认", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-prof-"));
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({ activeProfile: "work", profiles: { work: { cookie: "x=1" } } }),
    "utf8"
  );
  try {
    const r = await runCli(["profile", "unset", "--json"], { QUARK_CONFIG_DIR: dir });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.strictEqual(JSON.parse(r.stdout).profile, null);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));
    assert.strictEqual(saved.activeProfile, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("D search --glob：按 glob 模式匹配（*.csv 只出 csv）", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/search") {
      return ok({
        list: [
          { fid: "f1", file_name: "a.csv", dir: false, size: 10 },
          { fid: "f2", file_name: "b.pdf", dir: false, size: 20 },
          { fid: "f3", file_name: "c.csv", dir: false, size: 30 },
        ],
        metadata: { total: 3 },
      });
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["search", "*.csv", "--glob", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.mode, "glob");
    assert.strictEqual(j.count, 2);
    assert.deepStrictEqual(j.entries.map((e) => e.name).sort(), ["a.csv", "c.csv"]);
  } finally {
    await server.close();
  }
});

test("D search --fields：只输出指定字段", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/search") {
      return ok({ list: [{ fid: "f1", file_name: "a.csv", dir: false, size: 10 }], metadata: { total: 1 } });
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["search", "a", "--fields", "name,size", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.deepStrictEqual(Object.keys(j.entries[0]).sort(), ["name", "size"]);
    assert.deepStrictEqual(j.fields, ["name", "size"]);
  } finally {
    await server.close();
  }
});

test("D search --fields：未知字段报用法错误", async () => {
  const r = await runCli(["search", "a", "--fields", "nope", "--json"], { QUARK_COOKIE: "dummy=1" });
  assert.strictEqual(r.status, 2);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.errno, 2);
});

test("D get --dry-run：只报将要下什么与落哪，不下载", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      return ok({ list: [{ fid: "f1", file_name: "movie.bin", dir: false, size: 42 }], metadata: { total: 1 } });
    }
    if (url.pathname === "/1/clouddrive/file/download") {
      return ok([{ fid: "f1", file_name: "movie.bin", size: 42, download_url: "http://127.0.0.1:1/x" }]);
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-dry-"));
  try {
    const r = await runCli(["get", "/movie.bin", "-o", outDir, "--dry-run", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.dryRun, true);
    assert.strictEqual(j.size, 42);
    assert.ok(j.localPath.endsWith("movie.bin"));
    assert.ok(!fs.existsSync(path.join(outDir, "movie.bin")), "dry-run 不得真的落盘");
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
    await server.close();
  }
});

test("D get：输出里带明确的落盘目录", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      return ok({ list: [{ fid: "f1", file_name: "movie.bin", dir: false, size: 1 }], metadata: { total: 1 } });
    }
    if (url.pathname === "/1/clouddrive/file/download") {
      return ok([{ fid: "f1", file_name: "movie.bin", size: 1, download_url: "http://127.0.0.1:1/x" }]);
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["get", "/movie.bin", "--dry-run", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    const j = JSON.parse(r.stdout);
    assert.ok(j.destDir, "输出里要给出落盘目录");
    assert.strictEqual(path.resolve(j.destDir), path.resolve(process.cwd()));
  } finally {
    await server.close();
  }
});
