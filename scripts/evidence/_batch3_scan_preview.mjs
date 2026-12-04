// TEMP SCRIPT (batch3 forensics) - 在 bundle 里定位预览类端点及其请求形态。
// 纯静态阅读：不带凭据、不发任何网盘请求。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.tmp', 'bundle3');
const files = ['index.js', 'share.js'];
const lines = [];
lines.push('# bundle static scan: preview / content endpoints');
lines.push('# scan_time_utc: ' + new Date().toISOString());

const patterns = [
  { id: 'preview-path', re: /[/]1[/]clouddrive[/][A-Za-z0-9_/-]*[Pp]review[A-Za-z0-9_/-]*/g },
  { id: 'preview-word-near-api', re: /[Pp]review[A-Za-z0-9_]{0,20}[/]1[/]clouddrive[/][A-Za-z0-9_/-]{0,40}/g },
  { id: 'doc-preview', re: /doc[/][a-z_]*preview[A-Za-z0-9_/-]*/gi },
  { id: 'pdf-preview', re: /pdf[/][a-z_]*preview[A-Za-z0-9_/-]*/gi },
  { id: 'advanced-preview', re: /advanced_preview[A-Za-z0-9_/-]*/g },
  { id: 'preview-tree', re: /preview_tree[A-Za-z0-9_/-]*/g },
];

for (const f of files) {
  const s = fs.readFileSync(DIR + '\\' + f, 'utf8');
  lines.push('');
  lines.push('=== file: ' + f + '  bytes=' + Buffer.byteLength(s, 'utf8') + ' ===');
  for (const p of patterns) {
    const set = new Set();
    let m;
    p.re.lastIndex = 0;
    while ((m = p.re.exec(s)) !== null) {
      set.add(m[0]);
      if (set.size > 60) break;
    }
    lines.push('-- pattern ' + p.id + ' (' + set.size + ' unique) --');
    for (const v of [...set].sort()) lines.push('   ' + v);
  }
}

console.log(lines.join('\n'));
