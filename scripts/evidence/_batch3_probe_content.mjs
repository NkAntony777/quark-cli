// TEMP SCRIPT (batch3 forensics) - 真实账号**只读**探测：
//   ① 下载直链 + Range 请求能否取到字节（决定 cat/head/tail/grep 的实现路径）
//   ② 预览类端点的真实响应形态（决定 preview 是"实现"还是"登记不支持"）
//
// 纪律：不带任何写操作；输出里**不含** cookie、不含下载直链的签名串（掩码）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SECRETS = path.join(REPO, '.secrets');
process.env.QUARK_CONFIG_DIR = SECRETS;
process.env.QUARK_HOME = SECRETS;

const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const config = require(path.join(REPO, 'lib', 'config.js'));
const { createClient } = require(path.join(REPO, 'lib', 'api.js'));
const filesLib = require(path.join(REPO, 'lib', 'files.js'));

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const cred = config.resolveCredentials('default', process.env);
const client = createClient({ cookie: cred.cookie, userAgent: cred.userAgent, apiBase: cred.apiBase });

/** 把下载直链的签名参数抹掉（签名是凭据的一部分，不落盘）。 */
function maskUrl(u) {
  const s = String(u || '');
  const i = s.indexOf('?');
  return i < 0 ? s : s.slice(0, i) + '?<signed>';
}

/** 响应体摘要：只保留前 N 字符 + 结构键名（不含敏感值）。 */
function summarize(text, n = 700) {
  const s = String(text || '');
  return s.length > n ? s.slice(0, n) + ' …[truncated]' : s;
}

const lines = [];
lines.push('# batch3 内容级端点取证（真实账号 · 只读）');
lines.push('# probe_time_utc: ' + new Date().toISOString());
lines.push('# node: ' + process.version + '  platform: ' + process.platform);
lines.push('# 纪律：本次探测**只读**（GET / 预览 POST 均不改网盘内容）；');
lines.push('#       cookie 与下载直链签名**不落盘**，直链只记录去签名后的 host+path。');
lines.push('# 目标文件：用户自己网盘里的既有文件（不新建、不删除）。');
lines.push('');

// 目标：根目录下的 probe-b.txt（1 KiB）与 夸克网盘使用指南.pdf（PDF 预览取证）
const TARGETS = [
  { label: 'probe-b.txt (text, 1KiB)', path: '/probe-b.txt' },
  { label: '夸克网盘使用指南.pdf (pdf, 666920B)', path: '/夸克网盘使用指南.pdf' },
];

for (const t of TARGETS) {
  lines.push('################################################################');
  lines.push('# TARGET: ' + t.label);
  lines.push('################################################################');

  let resolved = null;
  try {
    resolved = await filesLib.resolvePath(client, t.path, {});
    lines.push('resolve: ok fid=' + resolved.fid + ' type=' + (resolved.isDir ? 'dir' : 'file') + ' size=' + resolved.size);
  } catch (e) {
    lines.push('resolve: FAILED ' + (e && e.message));
    continue;
  }

  // ── ① 下载直链 + Range 请求 ────────────────────────────────────
  lines.push('');
  lines.push('--- probe A: POST /1/clouddrive/file/download + Range GET ---');
  let url = null;
  let declaredSize = null;
  try {
    const list = await client.fileDownload({ fids: [resolved.fid] });
    const hit = (list || []).find((d) => d && (d.download_url || d.downloadUrl));
    if (!hit) {
      lines.push('download: no download_url in response; keys=' + JSON.stringify(Object.keys(list[0] || {})));
    } else {
      url = hit.download_url || hit.downloadUrl;
      declaredSize = Number(hit.size);
      lines.push('download_url: ' + maskUrl(url));
      lines.push('declared_size: ' + declaredSize + '  declared_md5_present: ' + Boolean(hit.md5));
      // Range 取前 512 字节
      const res = await fetch(url, {
        headers: {
          range: 'bytes=0-511',
          referer: 'https://pan.quark.cn/',
          'user-agent': UA,
          cookie: cred.cookie,
        },
        redirect: 'follow',
      });
      lines.push('range_status: ' + res.status + ' ' + res.statusText);
      lines.push('content-range: ' + String(res.headers.get('content-range') || ''));
      lines.push('content-length: ' + String(res.headers.get('content-length') || ''));
      lines.push('accept-ranges: ' + String(res.headers.get('accept-ranges') || ''));
      const buf = Buffer.from(await res.arrayBuffer());
      lines.push('range_bytes_received: ' + buf.length);
      // 内容只记「可打印性摘要」，不落原文（可能是用户数据）
      const printable = buf.subarray(0, 64).toString('utf8').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '.');
      lines.push('first64_printable: ' + JSON.stringify(printable));
      lines.push('looks_text: ' + /^[^\x00-\x08\x0e-\x1f]*$/.test(buf.subarray(0, 512).toString('utf8')));
    }
  } catch (e) {
    lines.push('download/range: FAILED ' + (e && e.message));
  }

  // ── ② 预览端点 ────────────────────────────────────────────────
  lines.push('');
  lines.push('--- probe B: preview endpoints (POST, read-only) ---');
  const previewProbes = [
    { id: 'pdf/preview', path: '/1/clouddrive/pdf/preview', body: { fid: resolved.fid } },
    { id: 'doc/previewnew', path: '/1/clouddrive/doc/previewnew', body: { fid: resolved.fid, version: 1 } },
    { id: 'rich_text/preview', path: '/1/clouddrive/rich_text/preview', body: { fid: resolved.fid } },
  ];
  for (const p of previewProbes) {
    try {
      const r = await client.request({ method: 'POST', path: p.path, body: p.body });
      const raw = JSON.stringify(r.raw);
      lines.push('  ' + p.id + ': HTTP ' + r.status + ' code=' + (r.raw && r.raw.code) + ' data_keys=' + JSON.stringify(Object.keys(r.data || {})));
      lines.push('    raw: ' + summarize(raw, 500).replace(/https?:\/\/[^"\s]+/g, (m) => maskUrl(m)));
    } catch (e) {
      lines.push('  ' + p.id + ': ERROR errno=' + (e && e.errno) + ' remoteCode=' + (e && e.remoteCode) + ' msg=' + summarize(String((e && e.message) || e), 300));
    }
  }
  lines.push('');
}

console.log(lines.join('\n'));
