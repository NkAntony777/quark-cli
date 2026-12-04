// TEMP SCRIPT (evidence extraction stage 1): locate endpoint path literals in bundles
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const EV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'evidence');
const STAMP = '2026-12-03T16-27-08Z';
const bundles = ['share.js', 'index.js', 'vendor.js'].map(n => ({ name: n, buf: fs.readFileSync(EV + '\\' + STAMP + '_' + n) }));

const PATHS = [
 'share/sharepage/token','share/sharepage/detail','share/sharepage/save','share/sharepage/dir',
 'share/sharepage/file/info','share/sharepage/params/stash','share/sharepage/report','share/sharepage/select_file_stat',
 'file/sort','file/search','file/download','file/info','file/info/path_list','file/system_path',
 'task','task/status','task/list','task/current/single','config','member','file/update/hash','file/v2/info/list',
 'download/list','auth/pc/flush'
];

const out = [];
for (const p of PATHS) {
  const needle = Buffer.from('/1/clouddrive/' + p);
  for (const b of bundles) {
    let idx = b.buf.indexOf(needle);
    const hits = [];
    while (idx !== -1 && hits.length < 4) {
      // find end of literal
      let end = idx + needle.length;
      const s = b.buf.toString('latin1', Math.max(0, idx - 90), Math.min(b.buf.length, end + 110));
      hits.push({ off: idx, ctx: s.replace(/\s+/g, ' ') });
      idx = b.buf.indexOf(needle, idx + 1);
    }
    if (hits.length) {
      out.push('### ' + p + '  [' + b.name + ']  hits=' + hits.length);
      for (const h of hits) out.push('  off=' + h.off + ' :: ' + h.ctx);
    }
  }
}
const txt = out.join('\n');
fs.writeFileSync(EV + '\\' + STAMP + '_stage1_literal_scan.txt', txt);
console.log(txt.slice(0, 60000));
console.log('\n[stage1 total chars: ' + txt.length + ']');
