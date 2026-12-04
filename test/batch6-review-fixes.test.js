// test/batch6-review-fixes.test.js — 独立复核第 1 轮整改的回归测试
//
// 覆盖：M1（SKILL.md 的 cp 描述）/ M2-M4（gap 文档口径与章节顺序）/
//       M5+M6（包名与 setup 脚本）/ M7-M8（过时段落）/ M9（U+FFFD）/
//       M10（真实用户名）/ offline --pwd / 证据文件自证 / 两个低成本建议。
//
// 口径：文档类改动用**脚本化比对**自证（不靠人眼）——
//       README 命令表 vs lib/commands.js、SKILL.md 的 cp 描述 vs reference/commands.md、
//       gap 文档的章节顺序与计数 vs count-commands.cjs 的现算输出。

"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const REPO = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const pkg = JSON.parse(read("package.json"));

// ── M6：包名 ───────────────────────────────────────────────────────────

test("M6 npm 包名是 quark-netdisk-cli（避免与他人同名的包冲突）", () => {
  assert.strictEqual(pkg.name, "quark-netdisk-cli");
  // bin 名**不变**（用户明确要求）
  assert.ok(Object.keys(pkg.bin).includes("quark"), "bin 名应仍是 quark");
  assert.match(pkg.bin.quark, /quark\.js$/, "bin 指向 quark.js");
  // 仓库名不变
  assert.match(pkg.repository.url, /NkAntony777\/quark-cli/);
});

test("M5/M6 setup 脚本装的是新包名（旧名会装到别人的包，bin 也叫 quark）", () => {
  for (const f of ["skills/quark/scripts/setup.sh", "skills/quark/scripts/setup.ps1"]) {
    const s = read(f);
    assert.ok(
      /npm install -g quark-netdisk-cli/.test(s),
      f + " 应装 quark-netdisk-cli"
    );
    // **不能**再出现 "npm install -g quark-cli"（那是别人的包）
    assert.ok(
      !/npm install -g quark-cli(?![w-])/.test(s),
      f + " 仍在装同名的第三方包 quark-cli"
    );
  }
});

test("M6 npm 包链接与安装指引都指向新包名", () => {
  // skills README 的 npm 链接
  const skillReadme = read("skills/quark/README.md");
  assert.match(skillReadme, /npmjs\.com\/package\/quark-netdisk-cli/);
  assert.ok(!/npmjs\.com\/package\/quark-cli(?!-)/.test(skillReadme));
  // skill 包的 SKILL.md 描述
  assert.match(read("skills/quark/SKILL.md"), /quark-netdisk-cli/);
});

// ── M1：SKILL.md 的 cp 描述 vs reference/commands.md ──────────────────

test("M1 SKILL.md 的 cp 不在「不支持」表里，且与 reference/commands.md 一致", () => {
  const skill = read("skills/quark/SKILL.md");
  const cmds = read("skills/quark/reference/commands.md");

  // SKILL.md 的「明确不支持」表里**不能**有 cp
  const unsupportedStart = skill.indexOf("## 明确不支持的能力");
  assert.ok(unsupportedStart > 0, "SKILL.md 应有「明确不支持」小节");
  const unsupportedBlock = skill.slice(unsupportedStart);
  assert.ok(
    !/\| `quark cp`/.test(unsupportedBlock),
    "SKILL.md 的「不支持」表里不应再有 quark cp"
  );

  // 两处都要写明是「组合实现」
  assert.match(skill, /组合实现的能力/);
  assert.match(skill, /quark cp <src> <dstDir>/);
  assert.match(cmds, /quark cp <src> <dstDir>/);
  // 两处都要说清「经本机磁盘中转」这个关键限制
  assert.match(skill, /中转/);
  assert.match(cmds, /中转/);
});

test("M1 SKILL.md 的 version 与 package.json 一致", () => {
  const skill = read("skills/quark/SKILL.md");
  const m = skill.match(/^version:\s*(\S+)/m);
  assert.ok(m, "SKILL.md 应有 version 字段");
  assert.strictEqual(m[1], pkg.version, "SKILL.md 的 version 应跟 package.json 一致");
});

// ── M2/M3/M4：gap 文档 ────────────────────────────────────────────────

test("M2/M4 gap 文档的计数与 count-commands.cjs 的现算一致", () => {
  const out = execFileSync(process.execPath, [path.join(REPO, "scripts", "count-commands.cjs"), "--json"], {
    encoding: "utf8",
  });
  const r = JSON.parse(out);
  const gap = read("docs/gap-vs-bdp.md");
  assert.ok(
    gap.indexOf("**" + r.aligned + "**") >= 0,
    "gap 文档的「同名对齐」数应等于现算值 " + r.aligned
  );
  assert.ok(gap.indexOf("**" + r.quarkTotal + "**") >= 0, "gap 文档应含总数 " + r.quarkTotal);
  assert.ok(
    gap.indexOf("同名且能力对齐共 " + r.aligned + " 条") >= 0,
    "gap 文档「一、已对齐」小节应写 " + r.aligned + " 条"
  );
});

test("M3 gap 文档章节顺序为一~六，且没有重复的「## 六」", () => {
  const gap = read("docs/gap-vs-bdp.md");
  const heads = gap.split(/\r?\n/).filter((l) => /^## /.test(l));
  const six = heads.filter((l) => l.startsWith("## 六"));
  assert.strictEqual(six.length, 1, "「## 六」应只出现一次，实际 " + six.length);
  const idx = (needle) => {
    const i = gap.indexOf(needle);
    assert.ok(i > 0, "应能找到章节: " + needle);
    return i;
  };
  const i4 = idx("## 四、");
  const i5 = idx("## 五、");
  const i6 = idx("## 六、");
  assert.ok(i4 < i5 && i5 < i6, "章节顺序应为 四 → 五 → 六");
});

test("M4 gap 文档的抽取口径是 lib/commands.js（34 条），不是 bin/quark.js 的 9 条", () => {
  const gap = read("docs/gap-vs-bdp.md");
  assert.ok(
    !gap.includes("从本仓 `bin/quark.js` 的命令分发抽取（9 条）"),
    "gap 文档仍写着旧的抽取口径（bin/quark.js / 9 条）"
  );
  assert.ok(
    gap.includes("从本仓 `lib/commands.js` 的**命令目录**抽取（**34 条**）"),
    "gap 文档应写明抽取口径是 lib/commands.js 的命令目录（34 条）"
  );
});

// ── M7/M8：过时段落 ───────────────────────────────────────────────────

test("M7 lib/upload.js 不再说「不支持目录递归上传」", () => {
  const s = read("lib/upload.js");
  assert.ok(
    !/不支持目录递归上传/.test(s),
    "upload.js 仍写着「不支持目录递归上传」"
  );
  assert.ok(!/只支持\*\*单个文件\*\*（不支持目录递归上传）/.test(s));
});

test("M8 MCP 与命令目录的措辞与现状一致（cp 已实现，只有 offline 是 errno=16）", () => {
  const mcp = read("lib/mcp.js");
  assert.ok(
    !/两者在 CLI 侧都是 errno=16/.test(mcp),
    "mcp.js 仍写着「两者在 CLI 侧都是 errno=16」"
  );
  assert.match(mcp, /offline/);
  assert.match(mcp, /组合实现/);

  const cmds = read("lib/commands.js");
  assert.ok(
    !cmds.includes("不含** offline / cp（夸克侧没有"),
    "commands.js 的 MCP 说明仍是旧理由"
  );
});

// ── M9：乱码 ──────────────────────────────────────────────────────────

test("M9 跟踪文件里没有 U+FFFD 替换字符", () => {
  const { execFileSync: ex } = require("node:child_process");
  const files = ex("git", ["-C", REPO, "ls-files"], { encoding: "utf8" })
    .split(/\r?\n/)
    .filter(Boolean)
    .filter((f) => !/\.(zip|png|jpg|gif|ico|woff2?|ttf|db|sqlite|pdf|mp4|mp3|exe)$/i.test(f));
  // ⚠️ 二进制文件必须跳过：把 .zip 之类按 utf8 解码会**凭空造出** U+FFFD
  // （压缩字节里的非法序列）⇒ 那不是"文件里有乱码"，是扫描方法错了。
  const bad = [];
  for (const f of files) {
    const abs = path.join(REPO, f);
    let st;
    try { st = fs.statSync(abs); } catch { continue; }
    if (!st.isFile() || st.size > 8 * 1024 * 1024) continue;
    let content;
    try { content = fs.readFileSync(abs, "utf8"); } catch { continue; }
    if (content.indexOf("\uFFFD") >= 0) bad.push(f);
  }
  assert.deepStrictEqual(bad, [], "这些文件含 U+FFFD 替换字符: " + bad.join(", "));
});

// ── M10：真实用户名 ───────────────────────────────────────────────────

test("M10 跟踪文件里没有真实 Windows 用户名", () => {
  const { execFileSync: ex } = require("node:child_process");
  const files = ex("git", ["-C", REPO, "ls-files"], { encoding: "utf8" })
    .split(/\r?\n/)
    .filter(Boolean);
  const bad = [];
  // ⚠️ 用**拼接字面量**：否则本测试文件自己就含那个串 ⇒ 自检会命中自己。
  const NEEDLE = ["164", "39"].join("");
  for (const f of files) {
    const abs = path.join(REPO, f);
    if (!fs.existsSync(abs)) continue;
    // 二进制跳过（同 M9：把 .zip 之类按 utf8 解码会**造出假命中**）
    if (/\.(zip|png|jpg|gif|ico|woff2?|ttf|db|sqlite|pdf|mp4|mp3|exe)$/i.test(f)) continue;
    let content;
    try { content = fs.readFileSync(abs, "utf8"); } catch { continue; }
    if (content.indexOf(NEEDLE) >= 0) bad.push(f);
  }
  assert.deepStrictEqual(bad, [], "这些文件仍含真实用户名: " + bad.join(", "));
});

// ── offline：--pwd 不撞「未知选项」 ───────────────────────────────────

test("offline 认下 --pwd，并仍然按 errno=16 报不支持", async () => {
  const { runCli } = require("./helpers/run-cli");
  const r = await runCli(["offline", "add", "https://example.com/a.zip", "--pwd", "abcd", "--json"]);
  const env = JSON.parse(r.stdout);
  assert.strictEqual(env.errno, 16, "应按 errno=16 报不支持，实际 " + env.errno);
  assert.strictEqual(env.errorCode.name, "UNSUPPORTED");
  // 不能是「未知选项」
  assert.ok(!/未知选项/.test(env.error), "不该报未知选项: " + env.error);
  // 提取码**绝不能**出现在输出里
  assert.ok(r.stdout.indexOf("abcd") < 0, "提取码不得回显");
  assert.ok(r.stderr.indexOf("abcd") < 0, "提取码不得进 stderr");
  // 但要如实说明「给了提取码」
  assert.strictEqual(env.pwdProvided, true);
});

test("offline 的证据指针指向的文件自带服务端原始响应（自证）", () => {
  const { execFileSync: ex } = require("node:child_process");
  // 从 bin/quark.js 里取出 evidence 指针
  const src = read("bin/quark.js");
  const m = src.match(/evidence:\s*"(docs\/evidence\/[^"]+)"/);
  assert.ok(m, "bin/quark.js 应有 evidence 指针");
  const rel = m[1].replace(/\\/g, "/");
  // 指针指向的文件必须**存在**
  assert.ok(fs.existsSync(path.join(REPO, rel)), "证据文件不存在: " + rel);
  // 且**自己**就含服务端原始响应（401 / 31007 / decrypt_fail）
  const content = read(rel);
  assert.ok(/decrypt_fail/.test(content), "证据文件应含 decrypt_fail");
  assert.ok(/31007/.test(content), "证据文件应含业务码 31007");
  assert.ok(/401/.test(content), "证据文件应含 HTTP 401");
});

// ── 低成本建议 ────────────────────────────────────────────────────────

test("count-commands 在 bdp 源码缺失时以非 0 退出（降级态不报「口径自洽」）", () => {
  const { spawnSync } = require("node:child_process");
  // 指向一个不存在的 bdp 路径 ⇒ 降级态
  const r = spawnSync(process.execPath, [path.join(REPO, "scripts", "count-commands.cjs")], {
    encoding: "utf8",
    env: Object.assign({}, process.env, { QUARK_BDP_BIN: path.join(REPO, ".tmp", "no-such-bdp.js") }),
  });
  assert.notStrictEqual(r.status, 0, "bdp 源码缺失时应以非 0 退出（不能是假绿灯）");
  assert.ok(/未校验/.test(r.stdout + r.stderr), "降级态应打印「未校验」");
});

test("build-skill-zip 用 fileURLToPath（含空格的路径不会坏）", () => {
  const s = read("scripts/build-skill-zip.mjs");
  // 查**代码**：REPO 的推导必须用 fileURLToPath
  assert.ok(
    s.includes("path.dirname(fileURLToPath(import.meta.url))"),
    "REPO 应用 fileURLToPath 推导（pathname 在含空格路径下会坏）"
  );
  // 代码里不得再出现旧的 pathname 推导（注释里提及不算）
  const code = s
    .split(/\r?\n/)
    .filter((l) => !/^\s*\/\//.test(l) && !/^\s*\*/.test(l))
    .join("\n");
  assert.ok(
    !code.includes("new URL(import.meta.url).pathname"),
    "不应再用 new URL(...).pathname（路径含空格时会坏）"
  );
});

// ── 本机绝对路径仍然清零 ──────────────────────────────────────────────

test("跟踪文件里没有本机绝对路径（每批改动后重扫）", () => {
  const { execFileSync: ex } = require("node:child_process");
  const files = ex("git", ["-C", REPO, "ls-files"], { encoding: "utf8" })
    .split(/\r?\n/)
    .filter(Boolean);
  const bad = [];
  for (const f of files) {
    const abs = path.join(REPO, f);
    let content;
    try { content = fs.readFileSync(abs, "utf8"); } catch { continue; }
    if (/D:[\\/]{1,2}coding/.test(content)) bad.push(f);
  }
  assert.deepStrictEqual(bad, [], "这些文件含本机绝对路径: " + bad.join(", "));
});
