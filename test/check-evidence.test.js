// test/check-evidence.test.js — 证据自检的回归测试
//
// 关键一条：**CLI 空格形态**的提取码（--pwd XXXX）必须被自检判红 ——
// 这是曾经的盲区（只匹配 ?pwd=XXXX 这种 query 形态）。
// 夹具一律用**合成码** Zq7x，绝不用真实提取码。

"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const checker = require("../scripts/check-evidence");

function tmpDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-ev-"));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content, "utf8");
  }
  return dir;
}

test("CLI 空格形态 --pwd XXXX 会被判红（回归：曾经的盲区）", () => {
  const dir = tmpDir({
    "2026-12-04T00-00-00Z_demo.txt": "$ quark transfer https://pan.quark.cn/s/<TOKEN> --pwd Zq7x --yes\n",
  });
  try {
    const hits = checker.matchPatterns(
      fs.readFileSync(path.join(dir, "2026-12-04T00-00-00Z_demo.txt"), "utf8"),
      checker.SECRET_PATTERNS
    );
    const names = hits.map((h) => h.name);
    assert.ok(names.includes("CLI 形态的提取码"), "应命中 CLI 形态；实际命中: " + JSON.stringify(names));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI 等号形态 --pwd=XXXX 也会被判红", () => {
  const hits = checker.matchPatterns("--pwd=Zq7x\n", checker.SECRET_PATTERNS);
  assert.ok(hits.map((h) => h.name).includes("CLI 形态的提取码"));
});

test("--passcode 形态也会被判红", () => {
  const hits = checker.matchPatterns("--passcode Zq7x\n", checker.SECRET_PATTERNS);
  assert.ok(hits.map((h) => h.name).includes("CLI 形态的提取码"));
});

test("query 形态 ?pwd=XXXX 仍然被判红（没被改坏）", () => {
  const hits = checker.matchPatterns("https://pan.quark.cn/s/abc?pwd=Zq7x\n", checker.SECRET_PATTERNS);
  assert.ok(hits.map((h) => h.name).includes("query 形态的提取码"));
});

test("cookie 赋值形态会被判红", () => {
  const hits = checker.matchPatterns("__pus=abcdefgh12345678\n", checker.SECRET_PATTERNS);
  assert.ok(hits.map((h) => h.name).includes("cookie 赋值"));
});

test("掩码形态不会误判（--pwd <REDACTED> / ?pwd=<TOKEN>）", () => {
  const hits = checker.matchPatterns(
    "$ quark transfer https://pan.quark.cn/s/<TOKEN> --pwd <REDACTED> --yes\nhttps://x/s/a?pwd=<TOKEN>\n",
    checker.SECRET_PATTERNS
  );
  assert.deepStrictEqual(hits, [], "掩码形态不该被判红；实际: " + JSON.stringify(hits));
});

test("证据说明/README 不会被误判", () => {
  const hits = checker.matchPatterns(
    "提取码写法：--pwd <4位字母数字>；无码分享报错 errno=7。\n",
    checker.SECRET_PATTERNS
  );
  assert.deepStrictEqual(hits, []);
});

test("脚本级：main() 对含 --pwd 的目录返回非 0", () => {
  const dir = tmpDir({
    "2026-12-04T00-00-00Z_demo.txt": "$ quark transfer https://pan.quark.cn/s/<TOKEN> --pwd Zq7x --yes\n",
  });
  const old = process.exitCode;
  try {
    const n = checker.main(["--dir", dir]);
    assert.ok(n > 0, "main() 应报告问题数 > 0，实际 " + n);
  } finally {
    process.exitCode = old;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
