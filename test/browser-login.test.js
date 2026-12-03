// test/browser-login.test.js — 扫码登录的纯逻辑（离线可跑的部分）
"use strict";

const test = require("node:test");
const assert = require("node:assert");

const bl = require("../lib/browser-login");

test("只保留浏览器真会发给 drive-pc 的 cookie（域 cookie 保留、主机专属 cookie 丢弃）", () => {
  const header = bl.buildCookieHeader([
    { name: "__pus", value: "sess", domain: ".quark.cn" },
    { name: "__puus", value: "u", domain: ".quark.cn" },
    { name: "hostOnlyPan", value: "x", domain: "pan.quark.cn" },
    { name: "hostOnlyApi", value: "z", domain: "drive-pc.quark.cn" },
    { name: "other", value: "y", domain: ".example.com" },
  ]);
  assert.strictEqual(header, "__pus=sess; __puus=u; hostOnlyApi=z");
  assert.ok(!header.includes("hostOnlyPan"));
  assert.ok(!header.includes("other"));
});

test("登录判定：会话 cookie + 登录标志都要在", () => {
  assert.strictEqual(bl.looksLoggedIn([{ name: "__pus", value: "s", domain: ".quark.cn" }, { name: "__kp", value: "1", domain: ".quark.cn" }]), true);
  assert.strictEqual(bl.looksLoggedIn([{ name: "__puus", value: "s", domain: ".quark.cn" }, { name: "__uid", value: "1", domain: ".quark.cn" }]), true);
  assert.strictEqual(bl.looksLoggedIn([{ name: "__kp", value: "1", domain: ".quark.cn" }]), false);
  assert.strictEqual(bl.looksLoggedIn([{ name: "__pus", value: "s", domain: ".quark.cn" }]), false);
  assert.strictEqual(bl.looksLoggedIn([]), false);
});

test("域名判断：域 cookie 命中 API 主机，主机专属 cookie 只在同主机时命中", () => {
  assert.strictEqual(bl.isQuarkCookieDomain(".quark.cn"), true);
  assert.strictEqual(bl.isQuarkCookieDomain("drive-pc.quark.cn"), true);
  assert.strictEqual(bl.isQuarkCookieDomain("pan.quark.cn"), false, "主机专属 cookie 不该发给 drive-pc");
  assert.strictEqual(bl.isQuarkCookieDomain(".quark.com"), false);
  assert.strictEqual(bl.isQuarkCookieDomain(".example.com"), false);
});
