// TEMP SCRIPT (batch3 forensics) - md5 混淆语义 + 内容读取编码探测（**只读**）。
//
// 要回答三个问题：
//   Q1 同一个文件连续两次取 download 元数据，md5 是否稳定？
//   Q2 两个**不同路径、同样大小**的文件，md5 是否相同？（若是 ⇒ md5 是内容派生；若是 ⇒ 必须下载重算）
//   Q3 文本文件用 Range 取回后是 UTF-8 还是 GBK？（决定内容级命令的解码口径）
//
// 纪律：不写网盘、不删数据；下载的字节只做统计与编码判定，不落盘、不打印原文。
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
lines.push('# batch3 md5 混淆语义 + 内容解码取证（真实账号 · 只读）');
lines.push('# probe_time_utc: ' + new Date().toISOString());
lines.push('# node: ' + process.version);
lines.push('# 纪律：只读；不落盘文件内容；不打印用户数据原文。');
lines.push('');

/** 取一个文件的 download 元数据（url + size + md5），并可选地 Range 取回头部字节。 */
async function probeFile(p, { range = null } = {}) {
  const resolved = await filesLib.resolvePath(client, p, {});
  const list = await client.fileDownload({ fids: [resolved.fid] });
  const hit = (list || []).find((d) => d && (d.download_url || d.downloadUrl));
  const out = {
    path: p,
    fid: resolved.fid,
    size: hit ? Number(hit.size) : null,
    md5: hit && hit.md5 ? String(hit.md5) : null,
    url: hit ? (hit.download_url || hit.downloadUrl) : null,
    bytes: null,
    realMd5: null,
    encoding: null,
  };
  if (out.url && range) {
    const res = await fetch(out.url, {
      headers: { range, referer: 'https://pan.quark.cn/', 'user-agent': UA, cookie: cred.cookie },
      redirect: 'follow',
    });
    if (res.status === 200 || res.status === 206) {
      const buf = Buffer.from(await res.arrayBuffer());
      out.bytes = buf.length;
      out.realMd5 = crypto.createHash('md5').update(buf).digest('hex');
      // UTF-8 严格解码是否成立？
      const dec = new TextDecoder('utf-8', { fatal: true });
      try {
        const text = dec.decode(buf);
        out.encoding = 'utf-8';
        // 中文可打印比例（粗判）
        const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
        out.cjkChars = cjk;
        out.hasReplacement = text.includes('\uFFFD');
      } catch {
        out.encoding = 'not-utf8';
      }
    }
  }
  return out;
}

// ── Q1：同一文件两次取元数据，md5 稳定吗？ ──────────────────────
lines.push('### Q1  md5 稳定性（同一文件，连续两次 file/download）');
for (const p of ['/probe-b.txt']) {
  const a = await probeFile(p);
  const b = await probeFile(p);
  lines.push('  path: ' + p);
  lines.push('  md5_call1: ' + a.md5);
  lines.push('  md5_call2: ' + b.md5);
  lines.push('  stable_across_calls: ' + (a.md5 === b.md5));
  lines.push('  size: ' + a.size);
}
lines.push('');

// ── Q2：不同路径、同样大小 ⇒ md5 相同吗？ ────────────────────────
lines.push('### Q2  md5 是否内容派生（不同路径同大小对比）');
const same = ['/probe-a.txt', '/probe-b.txt'];
const got = [];
for (const p of same) {
  try {
    const r = await probeFile(p, { range: 'bytes=0-1023' });
    got.push(r);
    lines.push('  ' + p + ' size=' + r.size + ' md5=' + r.md5);
  } catch (e) {
    lines.push('  ' + p + ' FAILED ' + (e && e.message));
  }
}
if (got.length === 2) {
  lines.push('  md5_equal_across_paths: ' + (got[0].md5 === got[1].md5));
  lines.push('  realmd5_equal_across_paths: ' + (got[0].realMd5 === got[1].realMd5));
  lines.push('  => 结论：' + (got[0].md5 === got[1].md5
    ? '网盘 md5 **是内容派生**（同内容同 md5）⇒ 可直接用于去重判定'
    : '网盘 md5 **是每路径混淆值**（同内容不同 md5）⇒ 不可用于去重，必须下载重算或用 size+名称组合判定'));
}
lines.push('');

// ── Q3：文本内容解码口径 ────────────────────────────────────────
lines.push('### Q3  文本内容解码（Range 取回头部 → UTF-8?）');
for (const p of ['/probe-b.txt', '/probe-c.txt']) {
  try {
    const r = await probeFile(p, { range: 'bytes=0-2047' });
    lines.push('  ' + p + ' bytes=' + r.bytes + ' encoding=' + r.encoding +
      ' cjkChars=' + (r.cjkChars === undefined ? 'n/a' : r.cjkChars) +
      ' hasReplacementChar=' + (r.hasReplacement === undefined ? 'n/a' : r.hasReplacement));
  } catch (e) {
    lines.push('  ' + p + ' FAILED ' + (e && e.message));
  }
}
lines.push('');

// ── Q4：tail 需要"从末尾读" —— 服务端支持 suffix range 吗？ ──────
lines.push('### Q4  suffix Range（尾读）支持情况');
try {
  const resolved = await filesLib.resolvePath(client, '/probe-d.txt', {});
  const list = await client.fileDownload({ fids: [resolved.fid] });
  const hit = (list || []).find((d) => d && (d.download_url || d.downloadUrl));
  const res = await fetch(hit.download_url || hit.downloadUrl, {
    headers: { range: 'bytes=-128', referer: 'https://pan.quark.cn/', 'user-agent': UA, cookie: cred.cookie },
    redirect: 'follow',
  });
  lines.push('  suffix_range_status: ' + res.status);
  lines.push('  content_range: ' + String(res.headers.get('content-range') || ''));
  lines.push('  bytes: ' + (await res.arrayBuffer()).byteLength);
} catch (e) {
  lines.push('  FAILED ' + (e && e.message));
}
lines.push('');

console.log(lines.join('\n'));
