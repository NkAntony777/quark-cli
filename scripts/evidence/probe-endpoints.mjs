// TEMP SCRIPT (anonymous runtime probes) - read-only, no credentials, no writes.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const EV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'evidence');
const STAMP = '2026-12-03T16-27-08Z';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BASE_HDR = { 'user-agent': UA, 'accept': '*/*', 'accept-language': 'zh-CN,zh;q=0.9' };
const WEB_HDR = { ...BASE_HDR, 'origin': 'https://pan.quark.cn', 'referer': 'https://pan.quark.cn/' };
const Q = 'pr=ucpro&fr=pc&uc_param_str=';

const PROBES = [
  { id:'P1 config (with origin/referer)', url:'https://drive-pc.quark.cn/1/clouddrive/config?' + Q, method:'GET', headers:WEB_HDR },
  { id:'P2 config (no origin/referer)', url:'https://drive-pc.quark.cn/1/clouddrive/config?' + Q, method:'GET', headers:BASE_HDR },
  { id:'P3 member (anonymous)', url:'https://drive-member-h.quark.cn/1/clouddrive/member?' + Q + 'fetch_subscribe=true&_ch=home&fetch_identity=true', method:'GET', headers:WEB_HDR },
  { id:'P4 sharepage/token (bogus pwd_id)', url:'https://drive-h.quark.cn/1/clouddrive/share/sharepage/token?' + Q, method:'POST', headers:{...WEB_HDR,'content-type':'application/json'}, body:JSON.stringify({pwd_id:'00000000000000000000000000000000',passcode:'',support_visit_limit_private_share:true}) },
  { id:'P5 sharepage/detail (bogus)', url:'https://drive-h.quark.cn/1/clouddrive/share/sharepage/detail?' + Q + 'ver=2&pwd_id=00000000000000000000000000000000&stoken=bogus&pdir_fid=0&force=0&_page=1&_size=50&_fetch_total=1', method:'GET', headers:WEB_HDR },
  { id:'P6 file/sort root (anonymous)', url:'https://drive-pc.quark.cn/1/clouddrive/file/sort?' + Q + 'pdir_fid=0&_page=1&_size=10&_fetch_total=1&_fetch_sub_dirs=0&_sort=file_type:asc,file_name:asc', method:'GET', headers:WEB_HDR },
  { id:'P7 task (bogus task_id)', url:'https://drive-pc.quark.cn/1/clouddrive/task?' + Q + 'task_id=0', method:'GET', headers:WEB_HDR },
];

const lines = [];
lines.push('');
lines.push('# ===== ANONYMOUS RUNTIME PROBES (read-only, no credentials, no write ops) =====');
lines.push('# probe_time_utc: ' + new Date().toISOString());
lines.push('# common_query: ' + Q);
lines.push('');
for (const p of PROBES) {
  const t0 = Date.now();
  lines.push('=== ' + p.id + ' ===');
  lines.push('request: ' + p.method + ' ' + p.url);
  lines.push('request_headers: ' + JSON.stringify(p.headers));
  if (p.body) lines.push('request_body: ' + p.body);
  try {
    const res = await fetch(p.url, { method: p.method, headers: p.headers, body: p.body, redirect: 'manual' });
    const txt = await res.text();
    lines.push('response_status: ' + res.status);
    for (const [k,v] of res.headers.entries()) lines.push('  hdr ' + k + ': ' + v);
    lines.push('response_body: ' + txt.slice(0, 1200));
    lines.push('elapsed_ms: ' + (Date.now()-t0));
  } catch (e) {
    lines.push('ERROR: ' + (e && e.message ? e.message : String(e)));
  }
  lines.push('');
}
const logFile = EV + '\\' + STAMP + '_fetch_log.txt';
fs.appendFileSync(logFile, lines.join('\n'));
console.log(lines.join('\n').slice(0, 12000));
