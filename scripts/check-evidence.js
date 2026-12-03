// scripts/check-evidence.js — 证据库自检
//
// 两条硬要求：
//   ① docs/evidence/ 下必须有带时间戳的记录文件（不能是空壳）；
//   ② 证据里**不得出现凭据**（Cookie / 提取码 / token 明文）。
//
// 用法：node scripts/check-evidence.js

"use strict";

const fs = require("node:fs");
const path = require("node:path");

const REPO = path.join(__dirname, "..");
const EVIDENCE = path.join(REPO, "docs", "evidence");
const RAW = path.join(EVIDENCE, "raw");

/** 凭据特征（出现即失败）。 */
const SECRET_PATTERNS = [
  { name: "cookie 赋值", re: /(__pus|__puus|__kp|__kps|__uid|__chkey|__ktd|__pus_t)\s*=\s*[A-Za-z0-9%._-]{8,}/gi },
  { name: "提取码参数", re: /[?&](pwd|passcode)=[A-Za-z0-9]{4}(?![A-Za-z0-9])/gi },
  { name: "Authorization 头", re: /authorization\s*:\s*bearer\s+[A-Za-z0-9._-]{12,}/gi },
];

let failures = 0;

function fail(msg) {
  failures += 1;
  console.error("[FAIL] " + msg);
}

function listFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}

const files = listFiles(EVIDENCE);
if (!files.length) {
  fail("docs/evidence/ 下没有任何文件 —— 证据缺失");
}

// ① 至少要有一份带时间戳的派生记录
const stamped = files.filter((f) => {
  const base = path.basename(f);
  return /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z_/.test(base);
});
if (!stamped.length) {
  fail("docs/evidence/ 下没有带时间戳的记录文件");
}

// ② 派生记录必须非空
for (const f of files) {
  const st = fs.statSync(f);
  if (st.size === 0) fail("空文件: " + path.relative(REPO, f));
}

// ③ 凭据扫描
let scanned = 0;
for (const f of files) {
  if (path.extname(f) !== ".txt" && path.extname(f) !== ".md") continue;
  const content = fs.readFileSync(f, "utf8");
  scanned += 1;
  for (const { name, re } of SECRET_PATTERNS) {
    re.lastIndex = 0;
    const hit = re.exec(content);
    if (hit) {
      fail("疑似凭据（" + name + "）出现在 " + path.relative(REPO, f) + "：" + String(hit[0]).slice(0, 40));
    }
  }
}

// ④ 原始 bundle 的 sha256 记录要在 fetch_log 里
const fetchLogs = files.filter((f) => path.basename(f).endsWith("_fetch_log.txt"));
if (!fetchLogs.length) {
  fail("缺少 fetch_log（抓取日志）");
} else {
  const log = fs.readFileSync(fetchLogs[0], "utf8");
  for (const name of ["share.js", "index.js", "vendor.js"]) {
    if (!log.includes("sha256:")) fail("fetch_log 里没有 sha256 记录");
    if (!log.includes(name)) fail("fetch_log 里没有 " + name + " 的记录");
  }
  if (fs.existsSync(RAW)) {
    const rawFiles = fs.readdirSync(RAW);
    for (const name of ["share.js", "index.js", "vendor.js"]) {
      const hit = rawFiles.find((f) => f.endsWith("_" + name));
      if (!hit) fail("raw/ 下缺少 " + name + " 的原始抓取");
    }
  }
}

console.log(
  failures === 0
    ? "[OK] 证据自检通过：记录 " + stamped.length + " 份带时间戳文件，扫描 " + scanned + " 份文本，未发现凭据。"
    : "[FAIL] 证据自检失败 " + failures + " 项。"
);
process.exitCode = failures === 0 ? 0 : 1;
