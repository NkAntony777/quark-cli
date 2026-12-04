// TEMP SCRIPT (evidence extraction stage 11)
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const EV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'evidence');
const STAMP = '2026-12-03T16-27-08Z';
const names = ['share.js','index.js','vendor.js'];
const B = {}; for (const n of names) B[n] = fs.readFileSync(EV + '\\' + STAMP + '_' + n);
const out = [];
const W = (b, s, e, label) => { const buf=B[b]; out.push('===== ' + label + ' | ' + b + ' | window ' + s + '..' + Math.min(e,buf.length) + ' ====='); out.push(buf.subarray(s, Math.min(e,buf.length)).toString('utf8')); out.push(''); };
const S = (b, needle, bf, af, mx) => { const buf=B[b], nb=Buffer.from(needle); let i=buf.indexOf(nb), c=0; out.push('### [' + b + '] "' + needle + '"'); while(i!==-1&&c<(mx||6)){c++; out.push('  off=' + i + ' :: ' + buf.toString('utf8', Math.max(0,i-bf), Math.min(buf.length,i+needle.length+af)).replace(/\s+/g,' ')); i=buf.indexOf(nb,i+1);} out.push(''); };

W('share.js', 830900, 831900, 'M1_download_info_mapping');
W('share.js', 59250, 59580, 'M2_share_module_export_map');
S('index.js','byPath',220,220,4);
S('index.js','PathBy',220,220,4);
S('share.js','byPath',220,220,4);
// find calls to a module export ".p)(" whose argument mentions path/fid
for (const b of ['share.js','index.js']) {
  const buf = B[b]; const txt = buf.toString('utf8');
  const re = /\.p\)\(/g; let m; let n = 0;
  out.push('### [' + b + '] calls like ".p)(" near path/fid hints');
  while ((m = re.exec(txt)) && n < 40) {
    const seg = txt.slice(m.index, m.index + 260);
    if (/path|fid|stoken/i.test(seg)) { n++; out.push('  off=' + m.index + ' :: ' + seg.replace(/\s+/g,' ')); if (n >= 8) break; }
  }
  out.push('');
}
// module id for index.js share api module (arrow-style modules)
const txtIdx = B['index.js'].toString('latin1');
const re2 = /,(\d+):(?:function\(e,t,n\)|\(e,t,n\)=>)\{/g;
let mm, id = null;
while ((mm = re2.exec(txtIdx))) { if (mm.index < 220500) id = mm[1]; else break; }
out.push('### index.js share-api module id = ' + id);
if (id) {
  const nb = Buffer.from('n(' + id + ')'); const buf = B['index.js'];
  let i = buf.indexOf(nb), c = 0;
  while (i !== -1 && c < 10) { c++; out.push('  off=' + i + ' :: ' + buf.toString('utf8', Math.max(0,i-150), Math.min(buf.length,i+150)).replace(/\s+/g,' ')); i = buf.indexOf(nb, i+1); }
}
out.push('');
const txt = out.join('\n');
fs.writeFileSync(EV + '\\' + STAMP + '_stage11_download_pathlookup.txt', txt);
console.log('bytes=' + txt.length);
