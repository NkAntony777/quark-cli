// TEMP SCRIPT (evidence extraction stage 12): task status enum + member fields
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const EV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'evidence');
const STAMP = '2026-12-03T16-27-08Z';
const names = ['share.js','index.js'];
const B = {}; for (const n of names) B[n] = fs.readFileSync(EV + '\\' + STAMP + '_' + n);
const out = [];
const S = (b, needle, bf, af, mx) => { const buf=B[b], nb=Buffer.from(needle); let i=buf.indexOf(nb), c=0; out.push('### [' + b + '] "' + needle + '"'); while(i!==-1&&c<(mx||6)){c++; out.push('  off=' + i + ' :: ' + buf.toString('utf8', Math.max(0,i-bf), Math.min(buf.length,i+needle.length+af)).replace(/\s+/g,' ')); i=buf.indexOf(nb,i+1);} out.push(''); };
S('share.js','e.finish=',420,420,3);
S('index.js','e.finish=',420,420,3);
S('share.js','is_real_name',300,300,4);
S('share.js','fetch_pdir_name',260,260,3);
S('share.js','op_type',200,200,5);
S('share.js','tq_gap',200,200,5);
const txt = out.join('\n');
fs.writeFileSync(EV + '\\' + STAMP + '_stage12_task_member.txt', txt);
console.log(txt.slice(0, 14000));
