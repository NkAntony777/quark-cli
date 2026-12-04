// TEMP SCRIPT (evidence extraction stage 4): targeted literal search with raw context
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const EV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'evidence');
const STAMP = '2026-12-03T16-27-08Z';
const B = {};
for (const n of ['share.js','index.js']) B[n] = fs.readFileSync(EV + '\\' + STAMP + '_' + n);

function hits(bundle, needle, before, after, max) {
  const buf = B[bundle], nb = Buffer.from(needle);
  let i = buf.indexOf(nb), out = [], c = 0;
  while (i !== -1 && c < (max||6)) {
    c++;
    out.push('  off=' + i + ' :: ' + buf.toString('utf8', Math.max(0,i-before), Math.min(buf.length,i+needle.length+after)).replace(/\s+/g,' '));
    i = buf.indexOf(nb, i+1);
  }
  return { count: c, out };
}

const QUERIES = [
 ['share.js','fid_list',150,150,10],
 ['index.js','fid_list',150,150,10],
 ['share.js','to_pdir_fid',150,150,8],
 ['index.js','to_pdir_fid',150,150,8],
 ['share.js','pdir_save_all',150,150,5],
 ['share.js','exclude_fids',150,150,5],
 ['index.js','exclude_fids',150,150,5],
 ['share.js','download_url',200,200,8],
 ['index.js','download_url',200,200,8],
 ['share.js','_total',140,140,8],
 ['share.js','paramInfo',200,300,6],
 ['index.js','paramInfo',200,300,6],
 ['share.js','uc_param_str',200,300,4],
 ['index.js','getTokenForQrcodeLogin',700,700,1],
 ['index.js','getServiceTicketByQrcodeToken',700,900,1],
 ['share.js','document.cookie',200,200,6],
 ['index.js','document.cookie',200,200,6],
 ['share.js','cookieDomain',150,250,4],
 ['share.js','ucpro',200,250,5],
];

const out = [];
for (const [b,n,bf,af,mx] of QUERIES) {
  const r = hits(b,n,bf,af,mx);
  out.push('### [' + b + '] "' + n + '" total_hits_shown=' + r.count);
  out.push(...r.out);
}
const txt = out.join('\n');
fs.writeFileSync(EV + '\\' + STAMP + '_stage4_search.txt', txt);
console.log('bytes=' + txt.length);
