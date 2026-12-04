// TEMP SCRIPT (evidence extraction stage 6)
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const EV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'evidence');
const STAMP = '2026-12-03T16-27-08Z';
const names = ['share.js','index.js','vendor.js'];
const B = {}; for (const n of names) B[n] = fs.readFileSync(EV + '\\' + STAMP + '_' + n);
const out = [];
const W = (b, s, e, label) => { const buf=B[b]; out.push('===== ' + label + ' | ' + b + ' | window ' + s + '..' + Math.min(e,buf.length) + ' ====='); out.push(buf.subarray(s, Math.min(e,buf.length)).toString('utf8')); out.push(''); };
const S = (b, needle, bf, af, mx) => { const buf=B[b], nb=Buffer.from(needle); let i=buf.indexOf(nb), c=0; out.push('### [' + b + '] "' + needle + '"'); while(i!==-1&&c<(mx||6)){c++; out.push('  off=' + i + ' :: ' + buf.toString('utf8', Math.max(0,i-bf), Math.min(buf.length,i+needle.length+af)).replace(/\s+/g,' ')); i=buf.indexOf(nb,i+1);} out.push(''); };

W('share.js', 771900, 779500, 'I1_share_request_module_full');
W('index.js', 11500, 19500, 'I2_index_request_module_full');
W('share.js', 578900, 580600, 'I3_fr_value_config');
S('share.js','252:function',300,900,2);
S('index.js','252:function',300,900,2);
S('vendor.js','252:function',300,900,2);
W('index.js', 219300, 222600, 'I4_index_share_api_module');
S('share.js','return oe',260,260,3);
S('index.js','split("/")',260,260,8);
S('share.js','split("/")',260,260,8);
S('share.js','file_name:asc',160,160,6);
S('index.js','file_name:asc',160,160,6);
const txt = out.join('\n');
fs.writeFileSync(EV + '\\' + STAMP + '_stage6_request_module.txt', txt);
console.log('bytes=' + txt.length);
