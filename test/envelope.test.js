// test/envelope.test.js — 信封、meta、退出码与结构化错误码
"use strict";

const test = require("node:test");
const assert = require("node:assert");

const { withMeta, buildMeta } = require("../lib/console");
const errorCodes = require("../lib/error-codes");
const { runCli } = require("./helpers/run-cli");

test("meta 信封：command / version / profile / elapsedMs 齐全", () => {
  const meta = buildMeta({ command: "ls", profile: "default", startedAt: Date.now() - 5 });
  assert.strictEqual(meta.command, "ls");
  assert.strictEqual(meta.version, require("../package.json").version);
  assert.strictEqual(meta.profile, "default");
  assert.ok(typeof meta.elapsedMs === "number" && meta.elapsedMs >= 0);
});

test("withMeta 不覆盖已有 meta，且数组原样返回", () => {
  const withMetaAlready = withMeta({ meta: { command: "x" } }, { command: "y" });
  assert.strictEqual(withMetaAlready.meta.command, "x");
  const arr = withMeta([1, 2], { command: "y" });
  assert.ok(Array.isArray(arr));
});

test("错误码表：每条都有 name/description/severity/retryable/action", () => {
  for (const key of Object.keys(errorCodes.ERRORS)) {
    const d = errorCodes.describeError(key);
    assert.ok(d.name, key + " 缺 name");
    assert.ok(d.description, key + " 缺 description");
    assert.ok(["retryable", "fatal", "user-error", "unknown"].includes(d.severity), key + " severity 非法");
    assert.strictEqual(typeof d.retryable, "boolean");
    assert.ok(d.action, key + " 缺 action");
  }
});

test("退出码语义可判定：未登录=3、提取码=7、用法=2、未登记=1", () => {
  assert.strictEqual(errorCodes.exitCodeFor(3), 3);
  assert.strictEqual(errorCodes.exitCodeFor(7), 7);
  assert.strictEqual(errorCodes.exitCodeFor(2), 2);
  assert.strictEqual(errorCodes.exitCodeFor(999), 1);
});

test("未登记的错误码不会崩，给出 UNREGISTERED_ERROR", () => {
  const d = errorCodes.describeError("no-such-code");
  assert.strictEqual(d.name, "UNREGISTERED_ERROR");
  assert.strictEqual(d.severity, "unknown");
});

test("CLI error <code> --json 走离线查表，退出码 0", async () => {
  const r = await runCli(["error", "3", "--json"]);
  assert.strictEqual(r.status, 0);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.ok, true);
  assert.strictEqual(j.name, "NOT_LOGGED_IN");
  assert.strictEqual(j.retryable, false);
  assert.ok(j.meta && j.meta.command === "error");
});

test("CLI doctor 未登录时 ok=false 且退出码非 0", async () => {
  const r = await runCli(["doctor", "--json"]);
  assert.notStrictEqual(r.status, 0);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.ok, false);
  assert.strictEqual(j.login.ok, false);
  assert.ok(Array.isArray(j.warnings));
});

test("CLI get 未登录时输出带 error/errno/errorCode，退出码 3", async () => {
  const r = await runCli(["get", "/some/file", "--json"]);
  assert.strictEqual(r.status, 3);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.ok, false);
  assert.ok(j.error);
  assert.strictEqual(j.errno, 3);
  assert.strictEqual(j.errorCode.name, "NOT_LOGGED_IN");
  assert.ok(j.meta && j.meta.command === "get");
});

test("CLI 未知命令退出码 2", async () => {
  const r = await runCli(["nosuchcmd", "--json"]);
  assert.strictEqual(r.status, 2);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.errno, 2);
});

test("CLI --help 退出码 0 并打印用法", async () => {
  const r = await runCli(["--help"]);
  assert.strictEqual(r.status, 0);
  assert.ok(/quark transfer/.test(r.stdout));
  assert.ok(/退出码/.test(r.stdout));
});
