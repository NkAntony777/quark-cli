// test/commands-p1.test.js — whoami / config / help 三个 P1 命令
//
// 口径对齐 bdp：
//   whoami → 登录态视图，凭证明文永不出现（***set*** / 未设为空）
//   config → 无子命令；查看 或 --set <key> <value>；凭据类键拒绝 --set
//   help   → 总览 + 单命令详情页；未知命令要回 available[] 列表

"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { startFakeServer, ok } = require("./helpers/fake-server");
const { runCli } = require("./helpers/run-cli");

test("whoami：读账号信息，凭据掩码", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/member") {
      return ok({
        member_type: "SUPER_VIP",
        acc_status: 0,
        use_capacity: 100,
        total_capacity: 1000,
      });
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["whoami", "--json"], {
      QUARK_API_BASE: server.url,
      QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.loggedIn, true);
    assert.strictEqual(j.cookie, "***set***");
    assert.strictEqual(j.account.memberType, "SUPER_VIP");
    assert.strictEqual(j.account.useCapacity, 100);
    assert.strictEqual(j.account.totalCapacity, 1000);
    assert.ok(j.configFile && j.configFile.length > 0);
  } finally {
    await server.close();
  }
});

test("whoami：未登录时 loggedIn=false，不发接口请求", async () => {
  const server = await startFakeServer(() => ({ status: 404, body: { status: 404, code: 404, message: "nope" } }));
  try {
    const r = await runCli(["whoami", "--json"], { QUARK_API_BASE: server.url });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.loggedIn, false);
    assert.strictEqual(j.cookie, "");
    assert.ok(!server.requests.length, "未登录不应发接口请求");
  } finally {
    await server.close();
  }
});

test("config：查看模式输出掩码后的配置，不含 cookie 明文", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-cfg-"));
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({
      activeProfile: "default",
      profiles: { default: { cookie: "SECRETVALUE=1", userAgent: "UA-X" } },
    }),
    "utf8"
  );
  try {
    const r = await runCli(["config", "--json"], { QUARK_CONFIG_DIR: dir });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.cookie, "***set***");
    assert.strictEqual(j.profiles[0].cookie, "***set***");
    assert.strictEqual(j.profiles[0].userAgent, "UA-X");
    assert.ok(!r.stdout.includes("SECRETVALUE"), "输出不得包含 cookie 明文");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("config --set：写可写项并回 previous/scope/file", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-cfg-"));
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({ activeProfile: "default", profiles: { default: { cookie: "SECRETVALUE=1", userAgent: "UA-OLD" } } }),
    "utf8"
  );
  try {
    const r = await runCli(["config", "--set", "userAgent", "UA-NEW", "--json"], { QUARK_CONFIG_DIR: dir });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.updated, "userAgent");
    assert.strictEqual(j.value, "UA-NEW");
    assert.strictEqual(j.previous, "UA-OLD");
    assert.ok(/^profile:/.test(j.scope));
    assert.ok(j.file && j.file.length > 0);
    // 落盘生效，且 cookie 没被破坏
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));
    assert.strictEqual(saved.profiles.default.userAgent, "UA-NEW");
    assert.strictEqual(saved.profiles.default.cookie, "SECRETVALUE=1");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("config --set 凭据类键：拒绝（errno=2），不落盘", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-cfg-"));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ profiles: {} }), "utf8");
  try {
    const r = await runCli(["config", "--set", "cookie", "EVIL=1", "--json"], { QUARK_CONFIG_DIR: dir });
    assert.strictEqual(r.status, 2);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.errno, 2);
    assert.ok(/quark login/.test(j.error));
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));
    assert.ok(!saved.profiles || !saved.profiles.default || !saved.profiles.default.cookie);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("config --set 未知键：拒绝（errno=2）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-cfg-"));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ profiles: {} }), "utf8");
  try {
    const r = await runCli(["config", "--set", "whatever", "x", "--json"], { QUARK_CONFIG_DIR: dir });
    assert.strictEqual(r.status, 2);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.errno, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("config --set 缺值：拒绝（errno=2）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-cfg-"));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ profiles: {} }), "utf8");
  try {
    const r = await runCli(["config", "--set", "userAgent", "--json"], { QUARK_CONFIG_DIR: dir });
    assert.strictEqual(r.status, 2);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.errno, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("help：总览页（tool/version/globalOptions/commands[]）", async () => {
  const r = await runCli(["help", "--json"]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.tool, "quark");
  assert.ok(j.version);
  assert.ok(Array.isArray(j.globalOptions) && j.globalOptions.length > 0);
  assert.ok(Array.isArray(j.commands) && j.commands.length > 0);
  const names = j.commands.map((c) => c.name);
  for (const n of ["transfer", "search", "ls", "get", "doctor", "error", "login", "profile", "verify", "share", "whoami", "config", "help"]) {
    assert.ok(names.includes(n), "总览页应含命令 " + n);
  }
});

test("help <cmd>：单命令详情页（小节与 bdp 同口径）", async () => {
  const r = await runCli(["help", "get", "--json"]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.name, "get");
  assert.ok(j.group);
  assert.ok(j.usage);
  assert.ok(j.desc);
  assert.ok(Array.isArray(j.flags));
  assert.ok(Array.isArray(j.options));
  assert.ok(Array.isArray(j.examples));
});

test("help <未知命令>：errno=2 且回 available[] 列表", async () => {
  const r = await runCli(["help", "nope", "--json"]);
  assert.strictEqual(r.status, 2);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.ok, false);
  assert.strictEqual(j.errno, 2);
  assert.ok(Array.isArray(j.available) && j.available.includes("transfer"));
});

test("quark <cmd> --help：走该命令的详情页（不是总览）", async () => {
  const r = await runCli(["get", "--help", "--json"]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.name, "get");
  assert.ok(j.usage.indexOf("quark get") === 0);
});

test("命令目录是唯一事实来源：--help 总览里的命令集合 == 分发支持的命令集合", async () => {
  const r = await runCli(["help", "--json"]);
  const j = JSON.parse(r.stdout);
  const listed = j.commands.map((c) => c.name).sort();
  // 帮助里列出的命令必须真的能跑通（至少参数校验层面：不会报"未知命令"）
  for (const name of listed) {
    const rr = await runCli([name, "--help", "--json"]);
    assert.strictEqual(rr.status, 0, name + " 应可执行：" + rr.stdout + rr.stderr);
    const jj = JSON.parse(rr.stdout);
    assert.strictEqual(jj.name, name);
  }
});
