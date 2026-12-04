// TEMP SCRIPT (batch4) - **真实账号**验证 P2-1（scoped build 不得刷新全局新鲜度时钟）。
//
// 复现核验方的场景：
//   ① 先全量 build（indexed_at = T0）
//   ② 再 scoped build（只扫一个子目录）
//   ③ 检查 indexed_at 是否被刷新、state 是否还谎称 complete/fresh
//
// 纪律：只读网盘（index build 只列目录）；不打印凭据。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.dirname(new URL(import.meta.url).pathname.replace(/^\//, '')) + '\\..\\..';
const MAIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// ⚠️ **必须在 require 之前**设好环境变量：
//    lib/config.js 在**模块加载时**就把 CONFIG_DIR 定下来（const CONFIG_DIR = paths.configDir()），
//    之后再设 process.env 已经晚了 —— 会读到默认的 C 盘配置目录（那里没有 cookie ⇒ 401）。
process.env.QUARK_CONFIG_DIR = path.join(MAIN, '.secrets');
process.env.QUARK_HOME = path.join(MAIN, '.secrets');

const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const config = require(path.join(MAIN, 'lib', 'config.js'));
const { createClient } = require(path.join(MAIN, 'lib', 'api.js'));
const store = require(path.join(REPO, 'lib', 'index-store.js'));
const builder = require(path.join(REPO, 'lib', 'index-builder.js'));

const cred = config.resolveCredentials('default', process.env);
const client = createClient({ cookie: cred.cookie, userAgent: cred.userAgent, apiBase: cred.apiBase });

// 用**独立的**临时索引库，不碰生产索引
const tmpDir = fs.mkdtempSync(path.join(MAIN, '.tmp', 'b4p21-'));
const db = path.join(tmpDir, 'verify.db');

const lines = [];
lines.push('# P2-1 真实账号验证：scoped build 不得刷新全局新鲜度时钟');
lines.push('# time_utc: ' + new Date().toISOString());
lines.push('# 临时索引库: ' + db + '（不碰生产索引，结束删除）');
lines.push('');

function health() {
  const h = store.openIndex(db);
  try { return store.indexHealth(h); } finally { h.close(); }
}

try {
  lines.push('### ① 全量 build');
  const full = await builder.buildIndex(client, { root: '/', dbPath: db });
  lines.push('  status=' + full.status + ' scoped=' + full.scoped +
    ' scannedFiles=' + full.scannedFiles + ' indexed=' + full.indexed);
  const h1 = health();
  lines.push('  indexed_at = ' + h1.lastIndexedAt);
  lines.push('  state=' + h1.state + ' fresh=' + h1.fresh + ' ageHours=' + h1.ageHours);
  const at0 = h1.lastIndexedAt;

  lines.push('');
  lines.push('### ② scoped build（只扫一个子目录）');
  // 找一个真实存在的子目录（用根目录第一个目录）
  const root = await client.fileSort({ pdirFid: '0', page: 1, size: 20 });
  const sub = (root.list || []).find((e) => e.dir === true || e.dir === 1 || e.dir === '1');
  if (!sub) {
    lines.push('  （根目录没有子目录，跳过 scoped 验证）');
  } else {
    const subPath = '/' + sub.file_name;
    const scoped = await builder.buildIndex(client, { root: subPath, dbPath: db });
    lines.push('  扫的范围: ' + subPath);
    lines.push('  status=' + scoped.status + ' scoped=' + scoped.scoped +
      ' scopedRoot=' + scoped.scopedRoot + ' scanIncomplete=' + scoped.scanIncomplete);
    lines.push('  scannedFiles=' + scoped.scannedFiles + ' indexed=' + scoped.indexed +
      ' skipped=' + scoped.skipped);
    const h2 = health();
    lines.push('  indexed_at = ' + h2.lastIndexedAt + '  (scoped 前是 ' + at0 + ')');
    lines.push('  ⇒ indexed_at ' + (h2.lastIndexedAt === at0 ? '**未被刷新** ✅' : '被刷新 ❌'));
    lines.push('  state=' + h2.state + ' fresh=' + h2.fresh + ' ageHours=' + h2.ageHours +
      ' scoped=' + h2.scoped + ' scopedRoot=' + h2.scopedRoot);
    const note = store.healthNote(h2);
    lines.push('  note: ' + (note || '(无)'));
    lines.push('');
    lines.push('### ③ 结论');
    lines.push('  ' + (h2.lastIndexedAt === at0 && h2.state === 'partial' && h2.fresh === false
      ? '✅ P2-1 已修：scoped build 不再刷新全局时钟，也不再谎称 complete/fresh。'
      : '❌ 仍未修好'));
  }
} catch (e) {
  lines.push('  FAILED: ' + (e && e.message ? e.message : String(e)));
} finally {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows 句柄可能占用 */ }
}
console.log(lines.join('\n'));
