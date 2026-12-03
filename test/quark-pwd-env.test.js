// test/quark-pwd-env.test.js — 提取码可从环境变量 QUARK_PWD 传入（不进 argv）
//
// 为什么需要：命令行参数会进**进程列表与 shell 历史**，提取码是分享访问凭证。
// 环境变量只在当次进程内存里，用完即弃。

"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");

const REPO = path.join(__dirname, "..");
const BIN = path.join(REPO, "bin", "quark.js");

test("QUARK_PWD 能把提取码送进 transfer（无需 --pwd）", () => {
  // 用一个**必然失败**的分享，断言错误里体现的是"提取码已送达"而不是"缺提取码"
  const r = spawnSync(process.execPath, [BIN, "transfer", "https://pan.quark.cn/s/AbCdEf12", "--yes", "--json"], {
    encoding: "utf-8",
    env: Object.assign({}, process.env, {
      QUARK_PWD: "Zq7x",
      QUARK_COOKIE: "dummy=1",
      QUARK_CONFIG_DIR: path.join(REPO, ".tmp", "test-cfg"),
    }),
  });
  const j = JSON.parse(r.stdout);
  assert.notStrictEqual(j.errno, 7, "有 QUARK_PWD 时不应报「缺提取码」；实际: " + JSON.stringify(j).slice(0, 200));
  assert.ok(j.error);
  // 提取码本身不得出现在输出里
  assert.ok(r.stdout.indexOf("Zq7x") < 0, "输出不得回显提取码");
  assert.ok(r.stderr.indexOf("Zq7x") < 0, "stderr 不得回显提取码");
});

test("没有 QUARK_PWD 时报「缺提取码」errno=7", () => {
  const env = Object.assign({}, process.env, {
    QUARK_COOKIE: "dummy=1",
    QUARK_CONFIG_DIR: path.join(REPO, ".tmp", "test-cfg"),
  });
  delete env.QUARK_PWD;
  const r = spawnSync(process.execPath, [BIN, "transfer", "https://pan.quark.cn/s/AbCdEf12", "--yes", "--json"], {
    encoding: "utf-8",
    env,
  });
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.errno, 7);
  assert.ok(/提取码/.test(j.error));
});
