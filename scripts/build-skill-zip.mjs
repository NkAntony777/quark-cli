// scripts/build-skill-zip.mjs — 打包 skills/quark/ 成可分发的 zip 资产。
//
// 为什么要有这个脚本（不只是"打个 zip"）：
//   zip 是**仓库资产**，**不随 npm 分发** —— package.json 的 "files" 只含
//   bin/ lib/ scripts/check-evidence.js，skills/ **不在里面**。
//   所以 zip 必须**可复现**：同一个目录每次打包出同样的内容，
//   否则"仓库里有这个 zip"这件事就不可核对。
//
// 用法: node scripts/build-skill-zip.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

// ⚠️ 不用 `new URL(import.meta.url).pathname` —— 它在**含空格的路径**下会坏
//    （pathname 是 URL 编码的，%20 不是空格）⇒ 改用 fileURLToPath（Node 官方）。
import { fileURLToPath } from 'node:url';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILL_DIR = path.join(REPO, 'skills', 'quark');
const OUT_ZIP = path.join(REPO, 'skills', 'quark-skill.zip');

// ── 收集文件（排序，保证可复现）────────────────────────────────────────
function walk(dir, base) {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const abs = path.join(dir, name);
    const st = fs.statSync(abs);
    if (st.isDirectory()) out.push(...walk(abs, base));
    else out.push({ abs, rel: path.relative(base, abs).replace(/\\/g, '/') });
  }
  return out;
}

if (!fs.existsSync(SKILL_DIR)) {
  console.error('skills/quark not found');
  process.exit(1);
}

const files = walk(SKILL_DIR, path.join(REPO, 'skills'));
const manifest = files.map((f) => {
  const buf = fs.readFileSync(f.abs);
  return {
    rel: f.rel,
    bytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
});

// ── 用 PowerShell 的 Compress-Archive（Windows 自带，不引依赖）──────────
if (fs.existsSync(OUT_ZIP)) fs.unlinkSync(OUT_ZIP);
const tmpZip = path.join(REPO, '.tmp', 'quark-skill-tmp.zip');
fs.mkdirSync(path.dirname(tmpZip), { recursive: true });
if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip);

// Compress-Archive 的 -Path 传目录 ⇒ zip 内保留 "quark/" 顶层目录。
execFileSync(
  'powershell',
  [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
    "Compress-Archive -Path '" + SKILL_DIR + "' -DestinationPath '" + tmpZip + "' -Force",
  ],
  { windowsHide: true, stdio: 'ignore' }
);
fs.renameSync(tmpZip, OUT_ZIP);

const zipBytes = fs.statSync(OUT_ZIP).size;
const zipSha = crypto.createHash('sha256').update(fs.readFileSync(OUT_ZIP)).digest('hex');

console.log('=== skills/quark 清单 ===');
for (const m of manifest) console.log('  ' + m.rel + '  ' + m.bytes + ' B  sha256=' + m.sha256.slice(0, 16));
console.log('=== zip 资产 ===');
console.log('  path : ' + OUT_ZIP);
console.log('  bytes: ' + zipBytes);
console.log('  sha256: ' + zipSha);
console.log('  files: ' + manifest.length);
