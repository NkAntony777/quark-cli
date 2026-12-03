// test/browser-download.test.js — 浏览器辅助下载的纯逻辑（离线可跑）
"use strict";

const test = require("node:test");
const assert = require("node:assert");

const bd = require("../lib/browser-download");

test("只允许夸克 CDN 的 https 直链", () => {
  const u = bd.assertTrustedUrl("https://dl-pc-sz.drive.quark.cn/x/y?auth_key=1");
  assert.strictEqual(u.hostname, "dl-pc-sz.drive.quark.cn");
  assert.throws(() => bd.assertTrustedUrl("http://dl-pc-sz.drive.quark.cn/x"), (e) => e.errno === 16);
  assert.throws(() => bd.assertTrustedUrl("https://evil.example.com/x"), (e) => e.errno === 16);
  assert.throws(() => bd.assertTrustedUrl("not-a-url"), (e) => e.errno === 14);
});
