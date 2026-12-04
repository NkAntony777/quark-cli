// TEMP SCRIPT (batch3 forensics) - 抽取预览端点的**上下文代码片段**（请求形态）。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.tmp', 'bundle3');
const s = fs.readFileSync(DIR + '\\index.js', 'utf8');

const targets = [
  '/1/clouddrive/doc/previewnew',
  '/1/clouddrive/doc/preview/refreshnew',
  '/1/clouddrive/pdf/preview',
  '/1/clouddrive/file/advanced_preview',
  '/1/clouddrive/archive/preview_tree',
  '/1/clouddrive/rich_text/preview',
];

const lines = [];
lines.push('# bundle context excerpts for preview endpoints');
lines.push('# source: index.js (share.js is a subset with same strings)');
lines.push('# scan_time_utc: ' + new Date().toISOString());

for (const t of targets) {
  let from = 0;
  let n = 0;
  while (n < 3) {
    const i = s.indexOf(t, from);
    if (i < 0) break;
    const start = Math.max(0, i - 700);
    const end = Math.min(s.length, i + 700);
    lines.push('');
    lines.push('===== ' + t + '  @byte ' + i + ' (occurrence ' + (n + 1) + ') =====');
    lines.push(s.slice(start, end));
    from = i + t.length;
    n += 1;
  }
}

console.log(lines.join('\n'));
