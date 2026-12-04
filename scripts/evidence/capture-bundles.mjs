// TEMP SCRIPT (fetch evidence) - downloads quark web bundles and logs HTTP metadata.
// node docs/_tmp_fetch_bundles.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const BASE = 'https://g.alicdn.com/uc-cloud-drive-web-system/cloud-drive-web/4.6.9/';
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'evidence');
fs.mkdirSync(OUT, { recursive: true });

const TS = new Date().toISOString().replace(/[:.]/g, '-').replace('Z', 'Z');
const stamp = TS.replace(/\.\d{3}Z$/, 'Z');
const stampSafe = stamp.replace(/:/g, '-');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HDRS = {
  'user-agent': UA,
  'accept': '*/*',
  'accept-language': 'zh-CN,zh;q=0.9',
  'referer': 'https://pan.quark.cn/',
  'origin': 'https://pan.quark.cn',
};

const targets = ['share.js', 'index.js', 'vendor.js'];
const logLines = [];
logLines.push('# quark web bundle fetch log');
logLines.push('# fetch_time_utc: ' + new Date().toISOString());
logLines.push('# node: ' + process.version + '  platform: ' + process.platform + ' ' + process.arch);
logLines.push('# base_url: ' + BASE);
logLines.push('');

const written = [];
for (const name of targets) {
  const url = BASE + name;
  const t0 = Date.now();
  const line = [];
  try {
    const res = await fetch(url, { headers: HDRS, redirect: 'follow' });
    const buf = Buffer.from(await res.arrayBuffer());
    const dt = Date.now() - t0;
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    const file = path.join(OUT, stampSafe + '_' + name);
    fs.writeFileSync(file, buf);
    line.push('=== ' + name + ' ===');
    line.push('request_url: ' + url);
    line.push('request_method: GET');
    line.push('request_headers:');
    for (const [k, v] of Object.entries(HDRS)) line.push('  ' + k + ': ' + v);
    line.push('response_status: ' + res.status + ' ' + res.statusText);
    line.push('response_status_text: ' + res.statusText);
    line.push('response_url_final: ' + res.url);
    line.push('response_headers:');
    for (const [k, v] of res.headers.entries()) line.push('  ' + k + ': ' + v);
    line.push('bytes: ' + buf.length);
    line.push('sha256: ' + sha);
    line.push('elapsed_ms: ' + dt);
    line.push('saved_to: ' + file);
    written.push({ name, file, bytes: buf.length, sha, status: res.status });
  } catch (e) {
    line.push('=== ' + name + ' ===');
    line.push('request_url: ' + url);
    line.push('ERROR: ' + (e && e.message ? e.message : String(e)));
    if (e && e.cause) line.push('cause: ' + (e.cause.code || e.cause.message));
  }
  logLines.push(line.join('\n'));
  logLines.push('');
}

const logFile = path.join(OUT, stampSafe + '_fetch_log.txt');
fs.writeFileSync(logFile, logLines.join('\n'));
console.log(JSON.stringify({ stampSafe, written, logFile }, null, 2));
