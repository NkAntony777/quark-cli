// TEMP SCRIPT (evidence extraction stage 7)
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const EV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'evidence');
const STAMP = '2026-12-03T16-27-08Z';
const names = ['share.js','index.js','vendor.js'];
const B = {}; for (const n of names) B[n] = fs.readFileSync(EV + '\\' + STAMP + '_' + n);
const out = [];
const W = (b, s, e, label) => { const buf=B[b]; out.push('===== ' + label + ' | ' + b + ' | window ' + s + '..' + Math.min(e,buf.length) + ' ====='); out.push(buf.subarray(s, Math.min(e,buf.length)).toString('utf8')); out.push(''); };
const S = (b, needle, bf, af, mx) => { const buf=B[b], nb=Buffer.from(needle); let i=buf.indexOf(nb), c=0; out.push('### [' + b + '] "' + needle + '"'); while(i!==-1&&c<(mx||6)){c++; out.push('  off=' + i + ' :: ' + buf.toString('utf8', Math.max(0,i-bf), Math.min(buf.length,i+needle.length+af)).replace(/\s+/g,' ')); i=buf.indexOf(nb,i+1);} out.push(''); };

W('index.js', 22500, 23900, 'J1_index_param_builders');
W('share.js', 80150, 80560, 'J2_share_param_builders');
S('share.js','baseParam',260,420,3);
S('index.js','baseParam',260,420,3);

// find enclosing webpack module id for an offset
function moduleId(bundle, off) {
  const txt = B[bundle].toString('latin1');
  const re = /,(\d+):function\(e,t,n\)\{/g;
  let m, id = null;
  while ((m = re.exec(txt))) { if (m.index < off) id = m[1]; else break; }
  return id;
}
const idIdx = moduleId('index.js', 220500);
const idSh = moduleId('share.js', 480052);
out.push('### enclosing module id: index.js@220500 -> ' + idIdx + ' ; share.js@480052 -> ' + idSh);
out.push('');
for (const [b, id] of [['index.js', idIdx], ['share.js', idSh]]) {
  const buf = B[b]; const nb = Buffer.from('n(' + id + ')');
  let i = buf.indexOf(nb), c = 0;
  out.push('### import sites of module ' + id + ' in ' + b);
  while (i !== -1 && c < 14) {
    c++;
    out.push('  off=' + i + ' :: ' + buf.toString('utf8', Math.max(0,i-120), Math.min(buf.length,i+120)).replace(/\s+/g,' '));
    i = buf.indexOf(nb, i+1);
  }
  out.push('');
}
S('index.js','.U)(',300,200,14);
S('index.js','full_path',240,240,8);
const txt = out.join('\n');
fs.writeFileSync(EV + '\\' + STAMP + '_stage7_params_pathlist.txt', txt);
console.log('bytes=' + txt.length);
