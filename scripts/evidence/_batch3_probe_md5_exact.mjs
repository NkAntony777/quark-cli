// TEMP SCRIPT (batch3 forensics) - 网盘声明 md5 与**本地重算 md5** 的逐字节比对（只读）。
//
// 背景：第 0 批实测过「网盘 md5 ≠ 文件明文 MD5」（对象是 666,920 字节的 PDF）。
// 本脚本要回答：这是**普遍现象**还是**特定文件的现象**？
// ⇒ 直接决定 dedup 的判定依据（能否用网盘 md5，还是必须下载重算）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
process.env.QUARK_CONFIG_DIR = path.join(REPO, '.secrets');
process.env.QUARK_HOME = path.join(REPO, '.secrets');

const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const config = require(path.join(REPO, 'lib', 'config.js'));
const { createClient } = require(path.join(REPO, 'lib', 'api.js'));
const filesLib = require(path.join(REPO, 'lib', 'files.js'));

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const cred = config.resolveCredentials('default', process.env);
const client = createClient({ cookie: cred.cookie, userAgent: cred.userAgent, apiBase: cred.apiBase });

const lines = [];
lines.push('# batch3 网盘 md5 vs 本地重算 md5（真实账号 · 只读 · 全量下载到内存不落盘）');
lines.push('# probe_time_utc: ' + new Date().toISOString());
lines.push('# node: ' + process.version);
lines.push('# 纪律：内容只在内存里过一遍，不落盘、不打印原文。');
lines.push('');

const TARGETS = [
  '/probe-a.txt',
  '/probe-b.txt',
  '/probe-c.txt',
  '/probe-d.txt',
  '/quark-cli-upload-probe.txt',
  '/夸克网盘使用指南.pdf',
  '/夸克网盘使用指南.png',
];

for (const p of TARGETS) {
  try {
    const resolved = await filesLib.resolvePath(client, p, {});
    const list = await client.fileDownload({ fids: [resolved.fid] });
    const hit = (list || []).find((d) => d && (d.download_url || d.downloadUrl));
    if (!hit) { lines.push(p + ' :: no download_url'); continue; }
    const url = hit.download_url || hit.downloadUrl;
    const declaredMd5 = hit.md5 ? String(hit.md5) : null;
    const declaredSize = Number(hit.size);
    const res = await fetch(url, {
      headers: { referer: 'https://pan.quark.cn/', 'user-agent': UA, cookie: cred.cookie },
      redirect: 'follow',
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const realMd5 = crypto.createHash('md5').update(buf).digest('hex');
    lines.push(p);
    lines.push('  http_status: ' + res.status + '  bytes_received: ' + buf.length + '  declared_size: ' + declaredSize);
    lines.push('  declared_md5: ' + declaredMd5);
    lines.push('  computed_md5: ' + realMd5);
    lines.push('  md5_equal: ' + (declaredMd5 === realMd5));
    lines.push('  size_equal: ' + (buf.length === declaredSize));
    // 混淆值是否可能是「某些变换」？记录几个候选以备将来复用
    const hex = declaredMd5 || '';
    const cands = {
      md5_of_md5_hex: crypto.createHash('md5').update(hex).digest('hex'),
      md5_of_md5_raw: crypto.createHash('md5').update(Buffer.from(hex, 'hex')).digest('hex'),
    };
    for (const [k, v] of Object.entries(cands)) {
      if (v === realMd5) lines.push('  MATCH ' + k);
    }
    lines.push('  md5_of_md5_hex_equals_real: ' + (cands.md5_of_md5_hex === realMd5));
  } catch (e) {
    lines.push(p + ' :: FAILED ' + (e && e.message));
  }
  lines.push('');
}

console.log(lines.join('\n'));
