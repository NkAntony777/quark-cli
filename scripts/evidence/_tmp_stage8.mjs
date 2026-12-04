// TEMP SCRIPT (evidence extraction stage 8)
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const EV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'evidence');
const STAMP = '2026-12-03T16-27-08Z';
const names = ['share.js','index.js','vendor.js'];
const B = {}; for (const n of names) B[n] = fs.readFileSync(EV + '\\' + STAMP + '_' + n);
const out = [];
const W = (b, s, e, label) => { const buf=B[b]; out.push('===== ' + label + ' | ' + b + ' | window ' + s + '..' + Math.min(e,buf.length) + ' ====='); out.push(buf.subarray(s, Math.min(e,buf.length)).toString('utf8')); out.push(''); };
const S = (b, needle, bf, af, mx) => { const buf=B[b], nb=Buffer.from(needle); let i=buf.indexOf(nb), c=0; out.push('### [' + b + '] "' + needle + '"'); while(i!==-1&&c<(mx||6)){c++; out.push('  off=' + i + ' :: ' + buf.toString('utf8', Math.max(0,i-bf), Math.min(buf.length,i+needle.length+af)).replace(/\s+/g,' ')); i=buf.indexOf(nb,i+1);} out.push(''); };

W('index.js', 269200, 270400, 'K1_share_detail_response_usage');
S('share.js','stoken:',420,320,6);
S('index.js','stoken:',420,320,6);
S('share.js','D.p(',500,400,6);
S('index.js','searchKey',300,400,6);
S('share.js','searchKey',300,400,6);

// improved module id finder
function moduleId(bundle, off) {
  const txt = B[bundle].toString('latin1');
  const re = /\},(\d+):function\(/g;
  let m, id = null;
  while ((m = re.exec(txt))) { if (m.index < off) id = m[1]; else break; }
  return id;
}
const idIdx = moduleId('index.js', 220500);
out.push('### improved enclosing module id for index.js@220500 -> ' + idIdx);
if (idIdx) {
  const buf = B['index.js'], nb = Buffer.from('n(' + idIdx + ')');
  let i = buf.indexOf(nb), c = 0;
  out.push('### import sites of module ' + idIdx + ' in index.js');
  while (i !== -1 && c < 12) { c++; out.push('  off=' + i + ' :: ' + buf.toString('utf8', Math.max(0,i-160), Math.min(buf.length,i+160)).replace(/\s+/g,' ')); i = buf.indexOf(nb, i+1); }
  out.push('');
}
const txt = out.join('\n');
fs.writeFileSync(EV + '\\' + STAMP + '_stage8_shapes.txt', txt);
console.log('bytes=' + txt.length);
