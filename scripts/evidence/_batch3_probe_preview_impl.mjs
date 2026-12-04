// TEMP SCRIPT (batch3) - 用**实现出来的** preview 命令做真实账号验证。
//
// 验证：preview 的类型分流与实测端点一致（PDF / 压缩包 / 文本 / Office 不支持）。
// 纪律：只读；不回显签名 URL（实现里已只报数量）。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ⚠️ REPO 指向**工作树**（实现在这里），但**凭据**仍在主仓的 .secrets。
const REPO = path.dirname(new URL(import.meta.url).pathname.replace(/^\//, '')) + '\\..\\..';
const MAIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
process.env.QUARK_CONFIG_DIR = path.join(MAIN, '.secrets');
process.env.QUARK_HOME = path.join(MAIN, '.secrets');

const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const config = require(path.join(REPO, 'lib', 'config.js'));
const { createClient } = require(path.join(REPO, 'lib', 'api.js'));
const content = require(path.join(REPO, 'lib', 'content.js'));

const cred = config.resolveCredentials('default', process.env);
const client = createClient({ cookie: cred.cookie, userAgent: cred.userAgent, apiBase: cred.apiBase });

const lines = [];
lines.push('# batch3 preview 实现验证（真实账号 · 只读）');
lines.push('# time_utc: ' + new Date().toISOString());
lines.push('');

const TARGETS = [
  { p: '/夸克网盘使用指南.pdf', want: 'pdf' },
  { p: '/probe-b.txt', want: 'text' },
  { p: '/夸克网盘使用指南.png', want: 'binary|image' },
  { p: '/quark-cli-selftest-batch3/probe-archive.zip', want: 'archive' },
];

for (const t of TARGETS) {
  lines.push('=== ' + t.p + ' （期望 kind 含 ' + t.want + '） ===');
  try {
    const r = await content.preview(client, { path: t.p });
    lines.push('  kind: ' + r.kind);
    lines.push('  ' + JSON.stringify(r, (k, v) => {
      if (typeof v === 'string' && /^https?:/i.test(v)) return '<signed-url>';
      return v;
    }).slice(0, 700));
  } catch (e) {
    lines.push('  ERROR errno=' + (e && e.errno) + ' reason=' + (e && e.reason) +
      ' msg=' + String((e && e.message) || e).slice(0, 300));
  }
  lines.push('');
}

// Office 类型：不支持登记（errno=16）
lines.push('=== Office 文档（应为 errno=16 不支持） ===');
lines.push('  （网盘里没有现成的 docx —— 用一个**不存在的** .docx 路径验证的是 resolvePath 的 errno=6，');
lines.push('    所以 Office 分支的 errno=16 由单元测试覆盖；这里只验证实现能按扩展名分流） ===');

console.log(lines.join('\n'));
