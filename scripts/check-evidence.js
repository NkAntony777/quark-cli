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

/**
 * **占位形态**白名单 —— 这些是文档里的「用法示例」，不是真实凭据。
 *
 * 为什么需要（P3h 修复，2026-12-04）：
 *   CLI 形态正则会命中 `--pwd CODE`、`[--pwd CODE]`、`--pwd <4位字母数字>` 这类
 *   **占位**写法 —— 于是「扩到全树扫描」之前，这个检查对**每一份文档都是红的**，
 *   扩面就没法做（假红灯比不扫更糟）。
 *   query 形态因为值字符类排除了 `<`/`[` 天然不吃亏，但 CLI 形态没排除 ⇒ 要显式白名单。
 *
 * 白名单里的形态一律**不算命中**：
 *   - 大写占位词（CODE / PASSCODE / PASSWORD / REDACTED / TOKEN / XXXX / YOUR_…）
 *   - 尖括号包裹（<…>）—— 已是掩码形态
 *   - 中括号包裹（[…]）—— 选项清单里的形态
 *   - 三引号/反引号包裹
 *   - 点号/星号/问号结尾（… / CODE.*）
 *   - 明确的中文说明词（提取码 / 占位 / 码）
 *
 * ⚠️ 白名单只放**明显不是凭据**的形态。宁可漏放一个可疑形态（让人工看一眼），
 *    也不要把真凭据放进白名单。
 */
const PLACEHOLDER_VALUES = new Set([
  "code", "codes", "passcode", "passcodes", "pwd", "password", "passwd",
  "redacted", "token", "xxxx", "xxxxx", "yyyy", "zzzz", "abc", "abcd",
  "placeholder", "example", "sample", "your_code", "your_passcode",
  "your_password", "your_token", "secret", "value", "xxxxxxx",
  "提取码", "占位", "码", "四位", "四位字母数字", "4位字母数字",
]);

/**
 * 判断一个「疑似值」是不是**占位形态**。
 * @param {string} v 捕获到的值
 * @returns {boolean}
 */
function isPlaceholderValue(v) {
  const raw = String(v == null ? "" : v).trim();
  if (!raw) return true;
  // 已被尖括号 / 中括号 / 引号包裹 ⇒ 掩码或清单形态
  if (/^[<\[\x60'\x22]/.test(raw) && /[>\]\x60'\x22]$/.test(raw)) return true;
  // 去掉常见包裹符号后再判
  const inner = raw.replace(/^[<\[\x60'\x22]+/, "").replace(/[>\]\x60'\x22]+$/, "").trim();
  if (!inner) return true;
  if (PLACEHOLDER_VALUES.has(inner)) return true;
  if (PLACEHOLDER_VALUES.has(inner.toLowerCase())) return true;
  // 全大写词（CODE / PASSCODE / REDACTED …）—— 真实提取码是混合大小写/数字
  if (/^[A-Z][A-Z_]{2,}$/.test(inner)) return true;
  // 以 … / * 结尾（省略写法）
  if (/[\u2026*]$/.test(inner)) return true;
  // 纯尖括号内容（<4位字母数字> 这类）
  if (/^<.+>$/.test(raw)) return true;
  // 明确包含「占位/示例/此处」等说明词
  if (/(占位|示例|你的|此处|请填)/.test(inner)) return true;
  return false;
}

/**
 * 判断一个「疑似值」**不可能是真实凭据**（而不只是"看起来像占位"）。
 *
 * 为什么需要这一层（P3h 修复，2026-12-04）：
 *   扩到全树扫描后，命中里混着两类**根本不是凭据**的东西：
 *   (a) **中文散文** —— 例如注释里写「提取码纪律：--pwd 的值在…」，
 *       正则把「的值在**解析参数的那一刻**就登记进脱敏闸（lib/sanitize.js），」
 *       整段中文当成了"码"。
 *   (b) **源码转义残留** —— 例如 JS 源码里的 "--pwd=" 加一个 4 位合成码、
 *       后面跟反斜杠转义序列时，反斜杠被当成值的一部分。
 *
 *   判定依据（来自本项目自己的口径）：
 *   真实提取码 = **4 位 ASCII 字母数字**（lib/share.js 的校验规则：A-Za-z0-9 四位）；
 *   真实 cookie 值 = ASCII 字母数字/下划线/点/短横。
 *   => 含**非 ASCII 字符**或**反斜杠**的"值"，一定不是真实凭据。
 *
 * @param {string} v 捕获到的值
 * @returns {boolean}
 */
function isNonSecretShape(v) {
  const raw = String(v == null ? "" : v);
  if (!raw) return true;
  // 非 ASCII（中文/全角/emoji）=> 不可能是码或 cookie 值
  if (/[^\x20-\x7e]/.test(raw)) return true;
  // 反斜杠 => 源码里的转义序列残留
  if (raw.indexOf("\\") >= 0) return true;
  return false;
}

/**
 * 一个「疑似值」要不要**放过**（不算命中）。
 * @param {string} v
 * @returns {boolean} true = 放过
 */
function isBenignSecretCandidate(v) {
  return isPlaceholderValue(v) || isNonSecretShape(v);
}

/**
 * 给 SECRET_PATTERNS 套上占位白名单。
 *
 * 做法：把「值」那一段（捕获组 2）单独拿出来判；是占位就整条丢弃。
 * @param {string} content
 * @param {Array} patterns
 * @returns {Array<{name: string, count: number}>}
 */
function matchPatternsSkippingPlaceholders(content, patterns) {
  const found = [];
  for (const p of patterns) {
    p.re.lastIndex = 0;
    let n = 0;
    let m;
    while ((m = p.re.exec(content)) !== null) {
      if (m[0].length === 0) p.re.lastIndex += 1;
      // 捕获组 2 = 疑似值；它不存在时退回整条匹配
      const suspect = m.length > 2 && m[2] !== undefined ? m[2] : m[0];
      if (isBenignSecretCandidate(suspect)) continue;
      n += 1;
    }
    if (n) found.push({ name: p.name, count: n });
  }
  return found;
}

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
    for (const hit of matchPatternsSkippingPlaceholders(content, SECRET_PATTERNS)) {
      failures.push("疑似凭据（" + hit.name + " ×" + hit.count + "）出现在 " + path.relative(REPO, f));
    }
    if (forbidden.length && matchForbidden(content, forbidden) > 0) {
      failures.push("命中禁用串于 " + path.relative(REPO, f));
    }
  }

  // **合成夹具**豁免：项目纪律明写「测试夹具只用合成码」。
  // 这些码是**故意**写在测试里的（用来验证扫描器本身能判红），不是泄漏。
  // 豁免按**文件**而不是按值 —— 豁免整个测试目录会把测试里真粘上的凭据也放过，
  // 那等于在"最可能粘错的地方"开了天窗。
  // ⇒ 口径：只豁免**已登记的合成夹具文件**（下面这个集合），其余测试文件照扫。
  const SYNTHETIC_FIXTURE_FILES = new Set([
    "test/check-evidence.test.js",       // 扫描器自己的回归用例（内含故意的合成码）
    "test/extraction-code.test.js",      // 提取码脱敏用例（合成码）
    "test/share-manage.test.js",         // 分享提取码用例（合成码）
    "test/batch3-cli.test.js",           // 第 3 批回归用例（内含**故意**的真形态样例，验证扫描器仍判红）
  ]);

  // ── ④b **git 跟踪文件的形态扫描**（P3h 修复，2026-12-04）─────────────
  //
  // 此前形态扫描**只覆盖 docs/evidence/** —— 而凭据最可能落的地方是
  // README.md / CHANGELOG.md / lib/*.js / test/*.js 这些**会被提交**的文件。
  // 只扫证据目录 = "查了 A 目录就说仓库干净" ⇒ 典型的假绿灯。
  //
  // 现在扫**全部 git 跟踪的文本文件**。用 `git ls-files` 取清单：
  //   - 只扫**会被提交**的文件（未跟踪的本地临时文件不属于仓库产物）；
  //   - 自动跳过二进制（大文件、.db、zip 等）。
  // 占位形态（--pwd CODE / <REDACTED>）按上面的白名单放过 ——
  // 否则每份文档都会假红，扩面就无从谈起。
  let trackedScanned = 0;
  let trackedSkippedBinary = 0;
  {
    let names = [];
    try {
      names = execFileSync("git", ["-C", REPO, "ls-files"], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 })
        .split(/\r?\n/)
        .filter(Boolean);
    } catch {
      names = [];
    }
    for (const rel of names) {
      // 合成夹具文件豁免（见上面的口径说明）
      if (SYNTHETIC_FIXTURE_FILES.has(rel.replace(/\\/g, "/"))) {
        trackedSkippedBinary += 1;
        continue;
      }
      const abs = path.join(REPO, rel);
      // 二进制/大文件跳过：读成 utf8 会出现替换字符，读了也没意义
      const ext = path.extname(abs).toLowerCase();
      if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".zip", ".gz", ".db",
        ".sqlite", ".woff", ".woff2", ".ttf", ".mp4", ".mp3", ".pdf", ".exe"].indexOf(ext) >= 0) {
        trackedSkippedBinary += 1;
        continue;
      }
      let st;
      try { st = fs.statSync(abs); } catch { continue; }
      if (!st.isFile() || st.size > 8 * 1024 * 1024) {
        trackedSkippedBinary += 1;
        continue;
      }
      let content;
      try {
        content = fs.readFileSync(abs, "utf8");
      } catch {
        continue;
      }
      // 二进制内容特征：NUL 字节多 ⇒ 不是文本，跳过
      if (content.indexOf("\u0000") >= 0) {
        trackedSkippedBinary += 1;
        continue;
      }
      trackedScanned += 1;
      for (const hit of matchPatternsSkippingPlaceholders(content, SECRET_PATTERNS)) {
        failures.push("疑似凭据（" + hit.name + " ×" + hit.count + "）出现在跟踪文件 " + rel);
      }
      if (forbidden.length && matchForbidden(content, forbidden) > 0) {
        failures.push("命中禁用串于跟踪文件 " + rel);
      }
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
  notes.push("git 跟踪文件形态扫描 " + trackedScanned + " 个（跳过二进制/大文件 " + trackedSkippedBinary + " 个）");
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

module.exports = {
  main, parseArgs, matchPatterns, matchPatternsSkippingPlaceholders,
  isPlaceholderValue, isNonSecretShape, isBenignSecretCandidate,
  matchForbidden, readForbidden, scanGitObjects,
  SECRET_PATTERNS, PLACEHOLDER_VALUES,
};
