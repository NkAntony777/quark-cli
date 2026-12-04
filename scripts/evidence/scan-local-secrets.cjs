// scripts/evidence/scan-local-secrets.cjs — 扫目录里的**内嵌凭据**（只看计数，绝不打印值）。
//
// 为什么要有这个脚本（2026-12-04 第 3 批核验 P3g / P3-3）：
//   批 3 的 P3g 发现 `.tmp\b12-forbidden.txt` 与 `.tmp\b12-dlhost.js` **内嵌真实凭据**
//   （整条 cookie 与逐个原子值）。当时写的一次性脚本（_batch3_relocate_forbidden.ps1 /
//   _batch3_scan_leftover_secrets.cjs）**从未入库** ⇒ 证据文档引用了不可复现的脚本。
//   ⇒ 改成这个**通用、可入库、可复现**的扫描器：任何目录都能扫，规则写在代码里。
//
// 用法：
//   node scripts/evidence/scan-local-secrets.cjs <目录> [<目录> ...]
//   node scripts/evidence/scan-local-secrets.cjs .tmp .secrets
//
// 纪律：
//   · **只打印文件名与命中计数**，一个凭据值都不打印；
//   · 默认跳过 .git / node_modules；
//   · 命中不等于泄漏（例如测试夹具里的合成码），但**必须人工过一遍**。
const fs = require('node:fs');
const path = require('node:path');

const SKIP_DIRS = new Set(['.git', 'node_modules', '.worktrees']);

// 凭据形态（与 scripts/check-evidence.js 的 SECRET_PATTERNS 同口径）。
// 这里用**只读形态**匹配，不带具体值 —— 因为本脚本的用途就是"找出哪些文件含凭据形态"。
const PATTERNS = [
  { name: 'cookie 赋值', re: /(__pus_t|__pus|__puus|__kp|__kps|__uid|__ktd|__chkey|__tfstk__|tfstk|b-user-id|ctoken|isg)\s*=\s*([A-Za-z0-9%._-]{8,})/gi },
  { name: 'query 形态的提取码', re: /[?&](pwd|passcode|passwd|password)=([^&#\s"'`<\[\]]{2,})/gi },
  { name: 'CLI 形态的提取码', re: /--(pwd|passcode|passwd|password)\s*[=\s]\s*([^\s"'`,;<\[\]]{2,})/gi },
  { name: 'Authorization 头', re: /authorization\s*:\s*bearer\s+[A-Za-z0-9._-]{12,}/gi },
];

function walk(dir, out) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(abs, out);
    } else if (e.isFile()) {
      out.push(abs);
    }
  }
  return out;
}

function countHits(content) {
  const hits = {};
  for (const p of PATTERNS) {
    p.re.lastIndex = 0;
    let n = 0;
    let m;
    while ((m = p.re.exec(content)) !== null) {
      if (m[0].length === 0) p.re.lastIndex += 1;
      n += 1;
    }
    if (n) hits[p.name] = n;
  }
  return hits;
}

const dirs = process.argv.slice(2);
if (!dirs.length) {
  console.error('用法: node scripts/evidence/scan-local-secrets.cjs <目录> [<目录> ...]');
  process.exit(2);
}

const lines = [];
lines.push('# 本地凭据形态扫描（只计数，不打印值）');
lines.push('# time_utc: ' + new Date().toISOString());
lines.push('# 规则: ' + PATTERNS.map((p) => p.name).join(' / '));
lines.push('');

let dirty = 0;
let scanned = 0;
for (const dir of dirs) {
  const abs = path.resolve(dir);
  lines.push('## ' + abs);
  const files = walk(abs, []);
  let dirDirty = 0;
  for (const f of files) {
    let st;
    try { st = fs.statSync(f); } catch { continue; }
    if (!st.isFile() || st.size > 8 * 1024 * 1024) continue;
    let content;
    try { content = fs.readFileSync(f, 'utf8'); } catch { continue; }
    if (content.indexOf('\u0000') >= 0) continue;   // 二进制
    scanned += 1;
    const hits = countHits(content);
    if (Object.keys(hits).length) {
      dirDirty += 1;
      dirty += 1;
      lines.push('  [命中] ' + path.relative(abs, f) + '  ' + JSON.stringify(hits));
    }
  }
  lines.push('  扫描 ' + files.length + ' 个文件，命中 ' + dirDirty + ' 个');
  lines.push('');
}

lines.push('=== 结论 ===');
lines.push('  扫描文件 ' + scanned + ' 个，含凭据形态的文件 ' + dirty + ' 个');
lines.push(dirty
  ? '  ⚠️ 命中**不等于泄漏**（测试夹具里的合成码会命中）—— 但每个都要人工确认；'
  + '真凭据请移到配置目录并收紧 ACL。'
  : '  ✅ 未发现凭据形态。');
console.log(lines.join('\n'));
process.exitCode = dirty > 0 ? 1 : 0;
