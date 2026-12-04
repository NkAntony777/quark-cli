// TEMP SCRIPT (batch3 forensics) - 重新抓取夸克 Web bundle，用于定位**预览类端点**的请求形态。
// 只做静态阅读（不写网盘、不带凭据、不回显任何 cookie）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const BASE = 'https://g.alicdn.com/uc-cloud-drive-web-system/cloud-drive-web/4.6.9/';
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.tmp', 'bundle3');
fs.mkdirSync(OUT, { recursive: true });

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HDRS = {
  'user-agent': UA,
  'accept': '*/*',
  'accept-language': 'zh-CN,zh;q=0.9',
  'referer': 'https://pan.quark.cn/',
  'origin': 'https://pan.quark.cn',
};

const targets = ['share.js', 'index.js'];
const logLines = [];
logLines.push('# quark web bundle fetch log (batch3 preview-endpoint forensics)');
logLines.push('# fetch_time_utc: ' + new Date().toISOString());
logLines.push('# node: ' + process.version + '  platform: ' + process.platform + ' ' + process.arch);
logLines.push('# base_url: ' + BASE);
logLines.push('# note: 仅静态分析用；本次抓取**不带**任何 cookie / 凭据');
logLines.push('');

for (const name of targets) {
  const url = BASE + name;
  const t0 = Date.now();
  const line = [];
  try {
    const res = await fetch(url, { headers: HDRS, redirect: 'follow' });
    const buf = Buffer.from(await res.arrayBuffer());
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    const file = path.join(OUT, name);
    fs.writeFileSync(file, buf);
    line.push('=== ' + name + ' ===');
    line.push('request_url: ' + url);
    line.push('response_status: ' + res.status + ' ' + res.statusText);
    line.push('bytes: ' + buf.length);
    line.push('sha256: ' + sha);
    line.push('elapsed_ms: ' + (Date.now() - t0));
    line.push('saved_to: ' + file);
  } catch (e) {
    line.push('=== ' + name + ' ===');
    line.push('request_url: ' + url);
    line.push('ERROR: ' + (e && e.message ? e.message : String(e)));
  }
  logLines.push(line.join('\n'));
  logLines.push('');
}
console.log(logLines.join('\n'));
