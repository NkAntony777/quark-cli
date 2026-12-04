// TEMP SCRIPT (evidence extraction stage 5): full /1/clouddrive/ path inventory + wide windows
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const EV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'evidence');
const STAMP = '2026-12-03T16-27-08Z';
const names = ['share.js','index.js','vendor.js'];
const B = {}; for (const n of names) B[n] = fs.readFileSync(EV + '\\' + STAMP + '_' + n);

const out = [];
// ---- full path inventory
const inv = new Map();
for (const n of names) {
  const buf = B[n];
  let i = buf.indexOf(Buffer.from('/1/clouddrive/'));
  while (i !== -1) {
    let e = i;
    while (e < buf.length && buf[e] !== 0x22 && buf[e] !== 0x27 && buf[e] !== 0x60) e++;
    const p = buf.toString('utf8', i, e);
    if (!inv.has(p)) inv.set(p, []);
    inv.get(p).push(n + '@' + i);
    i = buf.indexOf(Buffer.from('/1/clouddrive/'), i + 1);
  }
}
out.push('##### INVENTORY: unique "/1/clouddrive/..." literals across share.js, index.js, vendor.js');
out.push('total_unique=' + inv.size);
const sorted = [...inv.entries()].sort((a,b) => b[1].length - a[1].length);
for (const [p, where] of sorted) out.push('  ' + p + '   [' + where.length + 'x] e.g. ' + where[0]);
out.push('');

// ---- wide windows
const WINDOWS = [
 ['share.js', 223595, 1400, 1400, 'G1_save_payload_call'],
 ['index.js', 565314, 1400, 1400, 'G2_index_save_payload_call'],
 ['share.js', 827891, 1500, 1500, 'G3_download_flow'],
 ['share.js', 480052, 900, 2200, 'G4_path_list_module_tail'],
 ['index.js', 2581258, 300, 200, 'G5_qr_token_start'],
 ['share.js', 578000, 1500, 600, 'G6_config_hosts'],
 ['share.js', 308900, 2400, 600, 'G7_save_payload_builder'],
];
for (const [b, off, bf, af, label] of WINDOWS) {
  const buf = B[b];
  const s = Math.max(0, off - bf), e = Math.min(buf.length, off + af);
  out.push('===== ' + label + ' | ' + b + ' | off=' + off + ' | window ' + s + '..' + e + ' =====');
  out.push(buf.subarray(s, e).toString('utf8'));
  out.push('');
}
// ---- interceptor hunt
for (const n of names) {
  const buf = B[n]; const nb = Buffer.from('interceptors');
  let i = buf.indexOf(nb), c = 0;
  while (i !== -1 && c < 6) {
    c++;
    out.push('===== H_interceptor_' + n + '_' + c + ' | off=' + i + ' =====');
    out.push(buf.toString('utf8', Math.max(0, i - 900), Math.min(buf.length, i + 1400)));
    out.push('');
    i = buf.indexOf(nb, i + 1);
  }
}
const txt = out.join('\n');
fs.writeFileSync(EV + '\\' + STAMP + '_stage5_inventory_windows.txt', txt);
console.log('bytes=' + txt.length);
