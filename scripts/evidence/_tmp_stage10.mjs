// TEMP SCRIPT (evidence extraction stage 10): login cookie helpers
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const EV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'evidence');
const STAMP = '2026-12-03T16-27-08Z';
const names = ['share.js','index.js','vendor.js'];
const B = {}; for (const n of names) B[n] = fs.readFileSync(EV + '\\' + STAMP + '_' + n);
const out = [];
const W = (b, s, e, label) => { const buf=B[b]; out.push('===== ' + label + ' | ' + b + ' | window ' + s + '..' + Math.min(e,buf.length) + ' ====='); out.push(buf.subarray(s, Math.min(e,buf.length)).toString('utf8')); out.push(''); };
const S = (b, needle, bf, af, mx) => { const buf=B[b], nb=Buffer.from(needle); let i=buf.indexOf(nb), c=0; out.push('### [' + b + '] "' + needle + '"'); while(i!==-1&&c<(mx||6)){c++; out.push('  off=' + i + ' :: ' + buf.toString('utf8', Math.max(0,i-bf), Math.min(buf.length,i+needle.length+af)).replace(/\s+/g,' ')); i=buf.indexOf(nb,i+1);} out.push(''); };

W('share.js', 79350, 79960, 'L1_share_user_module_head');
S('share.js','__uid',300,300,4);
S('index.js','__uid',300,300,4);
S('share.js','service_ticket',400,400,5);
S('index.js','service_ticket',400,400,5);
S('share.js','getCookie',260,260,6);
S('share.js','cookieDomain',260,260,4);
S('share.js','"ucid"',300,300,4);
S('index.js','"ucid"',300,300,4);
const txt = out.join('\n');
fs.writeFileSync(EV + '\\' + STAMP + '_stage10_login_cookies.txt', txt);
console.log('bytes=' + txt.length);
