// scripts/check-evidence.js — 证据库自检 + 泄漏扫描
//
// 做四件事：
//   ① 证据完整性：docs/evidence/ 下要有带时间戳的派生记录，且非空；
//   ② **凭据/提取码扫描**：按模式找出"疑似凭据"，含三种形态 ——
//        a. cookie 赋值        __pus=xxxx
//        b. query 形态的码     ?pwd=xxxx / &passcode=xxxx
//        c. **CLI 形态的码**   --pwd xxxx / --pwd=xxxx / --passcode xxxx
//      （c 是曾经的盲区：只看 query 形态会漏掉命令行形态 —— 已补，并配回归测试）
//   ③ 口径分账：**派生记录 N 份**（带时间戳的记录文件，跟踪在 git 里）与
//      **原始抓取 M 份**（raw/ 下的原始 bundle，**不入库**，sha256 记在 fetch_log 里）
//      —— 早期版本把 raw/ 也算进"证据记录数"，口径是错的；
//   ④ 可选：**禁用串扫描**（--forbidden-file）与 **git 全对象扫描**（--scan-git），
//      用于"历史改写后确实查不到某个真实值"这类自证。
//
// 用法：
//   node scripts/check-evidence.js                       # 默认扫 docs/evidence
//   node scripts/check-evidence.js --dir <dir>           # 换目录（回归测试用）
//   node scripts/check-evidence.js --forbidden-file <f>  # 额外禁用串（每行一个）
//   node scripts/check-evidence.js --scan-tree <root>    # 扫工作树里的禁用串
//   node scripts/check-evidence.js --scan-git            # 扫 git 全对象（含历史）
//
// 退出码：0 = 全绿；非 0 = 有问题（条数即问题数）。
//
// 纪律：本脚本**只打印文件路径与计数，绝不打印命中的值**。

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const REPO = path.join(__dirname, "..");
const DEFAULT_EVIDENCE = path.join(REPO, "docs", "evidence");

/**
 * 疑似凭据/提取码的模式。
 *
 * 说明：value 的字符类**故意排除** "<" "[" —— 这样掩码形态
 * （--pwd <REDACTED>、?pwd=<TOKEN>）不会被误判为泄漏。
 */
const SECRET_PATTERNS = [
  {
    name: "cookie 赋值",
    re: /(__pus_t|__pus|__puus|__kp|__kps|__uid|__ktd|__chkey|__tfstk__|tfstk|b-user-id|ctoken|isg)\s*=\s*([A-Za-z0-9%._-]{8,})/gi,
  },
  {
    name: "query 形态的提取码",
    re: /[?&](pwd|passcode|passwd|password)=([^&#\s"'\x60<\[\]]{2,})/gi,
  },
  {
    name: "CLI 形态的提取码",
    re: /--(pwd|passcode|passwd|password)\s*[=\s]\s*([^\s"'`,;<\[\]]{2,})/gi,
  },
  {
    name: "Authorization 头",
    re: /authorization\s*:\s*bearer\s+[A-Za-z0-9._-]{12,}/gi,
  },
];

/** 解析命令行参数。 */
function parseArgs(argv) {
  const out = { dir: DEFAULT_EVIDENCE, forbiddenFile: null, scanTree: null, scanGit: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = String(argv[i]);
    if (a === "--dir" && argv[i + 1]) { out.dir = path.resolve(String(argv[++i])); continue; }
    if (a === "--forbidden-file" && argv[i + 1]) { out.forbiddenFile = path.resolve(String(argv[++i])); continue; }
    if (a === "--scan-tree" && argv[i + 1]) { out.scanTree = path.resolve(String(argv[++i])); continue; }
    if (a === "--scan-git") { out.scanGit = true; continue; }
  }
  return out;
}

/** 列出目录下的所有文件（递归）。 */
function listFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    let st;
    try { st = fs.statSync(p); } catch { continue; }
    if (st.isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}

/** 读禁用串（一行一个）。 */
function readForbidden(file) {
  if (!file) return [];
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 3);
}

/**
 * 在一段文本里找模式命中（只回显模式名与计数，不回显命中值）。
 * @param {string} content
 * @param {Array} patterns
 * @returns {Array<{name: string, count: number}>}
 */
function matchPatterns(content, patterns) {
  const found = [];
  for (const p of patterns) {
    p.re.lastIndex = 0;
    let n = 0;
    let m;
    while ((m = p.re.exec(content)) !== null) {
      n += 1;
      if (m[0].length === 0) p.re.lastIndex += 1;
    }
    if (n) found.push({ name: p.name, count: n });
  }
  return found;
}

/** 禁用串命中（只回显计数）。 */
function matchForbidden(content, forbidden) {
  let n = 0;
  for (const f of forbidden) if (content.includes(f)) n += 1;
  return n;
}

/** 扫 git 全对象（含不可达对象），返回命中数。 */
function scanGitObjects(repo, forbidden) {
  // 先用 --batch-check 列出**全部**对象（含不可达对象），再逐个取 blob。
  //
  // 为什么不用 `cat-file --batch-all-objects --batch` 一次流式读：
  // 它的输出是「字节长度」，而以 utf8 读进来后是「字符数」——
  // 二进制 blob 一多，按字节数定位就会错位（实测只解析出 3 个对象就断了）。
  let list = "";
  try {
    list = execFileSync("git", ["-C", repo, "cat-file", "--batch-all-objects", "--batch-check"], {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch {
    return { scanned: 0, hits: 0 };
  }
  let scanned = 0;
  let hits = 0;
  for (const line of list.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    const sha = parts[0];
    const type = parts[1];
    if (type !== "blob") continue;
    let body = "";
    try {
      body = execFileSync("git", ["-C", repo, "cat-file", "blob", sha], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch {
      continue;
    }
    scanned += 1;
    if (forbidden.length && matchForbidden(body, forbidden) > 0) hits += 1;
  }
  return { scanned, hits };
}

function main(argv) {
  const args = parseArgs(argv);
  const failures = [];
  const notes = [];

  const files = listFiles(args.dir);
  const isDerived = (f) => {
    const base = path.basename(f);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z_/.test(base)) return false;
    return path.dirname(f) === args.dir;
  };
  const derived = files.filter(isDerived);
  const rawFiles = files.filter((f) => path.dirname(f) === path.join(args.dir, "raw"));
  const readme = files.filter((f) => path.basename(f) === "README.md");

  if (!derived.length) failures.push(args.dir + " 下没有带时间戳的派生记录");
  for (const f of files) {
    try {
      if (fs.statSync(f).size === 0) failures.push("空文件: " + path.relative(REPO, f));
    } catch { /* 忽略 */ }
  }

  let scanned = 0;
  const forbidden = readForbidden(args.forbiddenFile);
  for (const f of files) {
    const ext = path.extname(f);
    if (ext !== ".txt" && ext !== ".md" && ext !== ".json") continue;
    const content = fs.readFileSync(f, "utf8");
    scanned += 1;
    for (const hit of matchPatterns(content, SECRET_PATTERNS)) {
      failures.push("疑似凭据（" + hit.name + " ×" + hit.count + "）出现在 " + path.relative(REPO, f));
    }
    if (forbidden.length && matchForbidden(content, forbidden) > 0) {
      failures.push("命中禁用串于 " + path.relative(REPO, f));
    }
  }

  let treeScanned = 0;
  let treeSkipped = 0;
  let treeSkippedLocal = 0;
  if (args.scanTree && forbidden.length) {
    for (const f of listFiles(args.scanTree)) {
      if (f.includes(path.sep + ".git" + path.sep)) continue;
      // 禁用串的"来源文件"本身当然含这些串 —— 跳过它，否则扫描自己会命中
      if (args.forbiddenFile && path.resolve(f) === path.resolve(args.forbiddenFile)) continue;
      // 本地凭据目录与临时目录（gitignore 内）本来就装着这些值 ——
      // 它们是**本地状态**，不是仓库产物；报告为"跳过"而不是失败。
      const rel = path.relative(args.scanTree, f).replace(/\\/g, "/");
      if (rel.startsWith(".secrets/") || rel.startsWith(".tmp/") || rel.startsWith(".quark-cli/")) {
        treeSkippedLocal += 1;
        continue;
      }
      let st;
      try { st = fs.statSync(f); } catch { continue; }
      if (!st.isFile() || st.size > 64 * 1024 * 1024) continue;
      treeScanned += 1;
      // 被占用的文件（运行中 Chrome 的 Cookies 库就是 EBUSY）读不到就跳过 ——
      // 不能让扫描器自己崩掉（崩了等于没扫）。
      let content;
      try {
        content = fs.readFileSync(f, "utf8");
      } catch {
        treeSkipped += 1;
        continue;
      }
      if (matchForbidden(content, forbidden) > 0) {
        failures.push("工作树命中禁用串: " + path.relative(REPO, f));
      }
    }
  }

  let gitScanned = 0;
  if (args.scanGit && forbidden.length) {
    const r = scanGitObjects(REPO, forbidden);
    gitScanned = r.scanned;
    if (r.hits > 0) failures.push("git 全对象里命中禁用串的对象数: " + r.hits);
  }

  let tracked = null;
  try {
    const out = execFileSync("git", ["-C", REPO, "ls-files", "docs/evidence"], { encoding: "utf8" });
    tracked = out.split(/\r?\n/).filter(Boolean).length;
  } catch { /* 不在 git 仓里就跳过 */ }

  notes.push("派生记录 " + derived.length + " 份（带时间戳，跟踪在 git 里）");
  notes.push("原始抓取 " + rawFiles.length + " 份（raw/ 下，不入库；sha256 记在 fetch_log.txt 里）");
  notes.push("证据说明 " + readme.length + " 份（README.md）");
  if (tracked !== null) notes.push("docs/evidence 跟踪文件合计 " + tracked + " 个");
  notes.push(
    "文本扫描 " + scanned + " 份" +
    (args.scanTree && forbidden.length
      ? "；工作树禁用串扫描 " + treeScanned + " 个文件" + (treeSkipped ? "（" + treeSkipped + " 个被占用跳过）" : "") + (treeSkippedLocal ? "（" + treeSkippedLocal + " 个本地凭据/临时目录跳过）" : "")
      : args.scanTree ? "；工作树禁用串扫描（未提供 --forbidden-file，跳过）" : "") +
    (args.scanGit && forbidden.length
      ? "；git 全对象禁用串扫描 " + gitScanned + " 个 blob"
      : args.scanGit ? "；git 全对象禁用串扫描（未提供 --forbidden-file，跳过）" : "")
  );

  console.log("— 证据口径 —");
  for (const n of notes) console.log("  " + n);

  if (failures.length) {
    console.log("— 发现问题 —");
    for (const f of failures) console.log("  [FAIL] " + f);
    console.log("[FAIL] 证据自检失败 " + failures.length + " 项。");
    process.exitCode = failures.length;
    return failures.length;
  }
  console.log("[OK] 证据自检通过：未发现凭据/提取码形态命中。");
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2));
}

module.exports = { main, parseArgs, matchPatterns, matchForbidden, readForbidden, scanGitObjects, SECRET_PATTERNS };
