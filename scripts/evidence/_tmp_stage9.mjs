// TEMP SCRIPT (evidence extraction stage 9)
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const EV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'evidence');
const STAMP = '2026-12-03T16-27-08Z';
const names = ['share.js','index.js','vendor.js'];
const B = {}; for (const n of names) B[n] = fs.readFileSync(EV + '\\' + STAMP + '_' + n);
const out = [];
const S = (b, needle, bf, af, mx) => { const buf=B[b], nb=Buffer.from(needle); let i=buf.indexOf(nb), c=0; out.push('### [' + b + '] "' + needle + '"'); while(i!==-1&&c<(mx||6)){c++; out.push('  off=' + i + ' :: ' + buf.toString('utf8', Math.max(0,i-bf), Math.min(buf.length,i+needle.length+af)).replace(/\s+/g,' ')); i=buf.indexOf(nb,i+1);} out.push(''); };

for (const p of ['we.p(','o.p(','p.p(','Rt.p(','c.p(']) S('share.js', p, 700, 300, 3);
S('share.js','isLogin',300,300,6);
S('index.js','isLogin',300,300,6);
S('index.js','member_type',320,320,5);
S('share.js','31001',300,300,4);
S('index.js','md5',170,170,8);
S('index.js','hash_info',170,170,5);
S('share.js','hash_info',170,170,5);
const txt = out.join('\n');
fs.writeFileSync(EV + '\\' + STAMP + '_stage9_login_hash.txt', txt);
console.log('bytes=' + txt.length);
