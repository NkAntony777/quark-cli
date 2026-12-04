// TEMP SCRIPT (batch3 forensics) - 预览端点**响应形态**深挖（只读）。
//
// 要回答：
//   A. pdf/preview 的 data 里到底有什么？（page_imgs / extract_info / progress_info）
//   B. doc/previewnew 返回的 WPS preview_url + access_token 能否取到内容？
//   C. rich_text/preview 的 download_url 能否 Range 取回字节？
//
// 纪律：只读；access_token / refresh_token / 签名 URL 一律**不落盘**（只记存在性与长度）。
import fs from 'node:fs';
import path from 'node:path';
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

/** 把 URL 的签名参数去掉；把 token 类值替换成占位符。 */
function maskUrl(u) {
  const s = String(u || '');
  const i = s.indexOf('?');
  return i < 0 ? s : s.slice(0, i) + '?<signed>';
}

/** 递归描述一个值的结构（只给键名与类型，不给敏感值）。 */
function shape(v, depth = 0) {
  if (depth > 4) return '...';
  if (v === null) return 'null';
  if (Array.isArray(v)) {
    if (!v.length) return '[] (empty)';
    return '[' + shape(v[0], depth + 1) + '] x' + v.length;
  }
  if (typeof v === 'object') {
    const parts = [];
    for (const k of Object.keys(v).slice(0, 25)) {
      parts.push(k + ': ' + shape(v[k], depth + 1));
    }
    return '{ ' + parts.join(', ') + ' }';
  }
  if (typeof v === 'string') return 'str(len=' + v.length + ')';
  return typeof v;
}

const lines = [];
lines.push('# batch3 预览端点响应形态取证（真实账号 · 只读）');
lines.push('# probe_time_utc: ' + new Date().toISOString());
lines.push('# 纪律：token 与签名 URL 不落盘（只记存在性与长度）。');
lines.push('');

const PDF = '/夸克网盘使用指南.pdf';
const TXT = '/probe-b.txt';

// ── A. pdf/preview 完整形态 ──────────────────────────────────────
lines.push('### A  POST /1/clouddrive/pdf/preview  body={fid}');
{
  const resolved = await filesLib.resolvePath(client, PDF, {});
  const r = await client.request({ method: 'POST', path: '/1/clouddrive/pdf/preview', body: { fid: resolved.fid } });
  const d = r.data || {};
  lines.push('  data_shape: ' + shape(d));
  for (const k of ['page_number', 'page_width', 'page_height', 'size', 'encrypt_type', 'open_encrypted', 'classifier_type', 'avg_text_length', 'avg_img_number']) {
    if (d[k] !== undefined) lines.push('  ' + k + ' = ' + JSON.stringify(d[k]));
  }
  if (d.download_url) lines.push('  download_url_host: ' + maskUrl(d.download_url));
  if (d.sha1) lines.push('  sha1_present: true (len=' + String(d.sha1).length + ')');
  if (d.sham) lines.push('  sham_present: true (len=' + String(d.sham).length + ')');
  if (d.page_imgs) {
    lines.push('  page_imgs: ' + shape(d.page_imgs));
    const first = Array.isArray(d.page_imgs) ? d.page_imgs[0] : d.page_imgs;
    if (first && typeof first === 'object') {
      for (const [k, v] of Object.entries(first)) {
        if (typeof v === 'string' && /^https?:/i.test(v)) lines.push('    page_imgs[0].' + k + ' = ' + maskUrl(v));
        else if (typeof v === 'number' || typeof v === 'boolean') lines.push('    page_imgs[0].' + k + ' = ' + JSON.stringify(v));
        else lines.push('    page_imgs[0].' + k + ' = ' + shape(v));
      }
    }
  }
  if (d.extract_info) lines.push('  extract_info: ' + shape(d.extract_info));
  if (d.progress_info) lines.push('  progress_info: ' + shape(d.progress_info));
  if (d.draft_info) lines.push('  draft_info: ' + shape(d.draft_info));
}
lines.push('');

// ── B. doc/previewnew + WPS preview_url 可达性 ───────────────────
lines.push('### B  POST /1/clouddrive/doc/previewnew  body={fid,version}');
{
  const resolved = await filesLib.resolvePath(client, PDF, {});
  const r = await client.request({ method: 'POST', path: '/1/clouddrive/doc/previewnew', body: { fid: resolved.fid, version: 1 } });
  const d = r.data || {};
  lines.push('  data_shape: ' + shape(d));
  const pi = d.preview_info || {};
  lines.push('  preview_info_shape: ' + shape(pi));
  for (const k of Object.keys(pi)) {
    if (typeof pi[k] === 'string' && /^https?:/i.test(pi[k])) lines.push('    ' + k + ' = ' + maskUrl(pi[k]));
    else if (typeof pi[k] === 'string') lines.push('    ' + k + ' = str(len=' + pi[k].length + ')');
    else lines.push('    ' + k + ' = ' + shape(pi[k]));
  }
  // 试取 preview_url（带 access_token）—— 只看 HTTP 状态与 Content-Type，不落内容
  if (pi.preview_url && pi.access_token) {
    try {
      const sep = pi.preview_url.includes('?') ? '&' : '?';
      const u = pi.preview_url + sep + 'access_token=' + encodeURIComponent(pi.access_token);
      const res = await fetch(u, { headers: { 'user-agent': UA, referer: 'https://pan.quark.cn/' }, redirect: 'follow' });
      const ct = res.headers.get('content-type') || '';
      lines.push('  preview_url fetch: status=' + res.status + ' content-type=' + ct + ' content-length=' + String(res.headers.get('content-length') || ''));
      const buf = Buffer.from(await res.arrayBuffer());
      lines.push('  preview_url bytes: ' + buf.length);
      lines.push('  first120_printable: ' + JSON.stringify(buf.subarray(0, 120).toString('utf8').replace(/[\u0000-\u001f]/g, '.')));
    } catch (e) {
      lines.push('  preview_url fetch FAILED: ' + (e && e.message));
    }
  }
}
lines.push('');

// ── C. rich_text/preview 的 download_url 能否 Range 取回 ────────
lines.push('### C  POST /1/clouddrive/rich_text/preview  body={fid} → download_url Range');
for (const p of [TXT, PDF]) {
  try {
    const resolved = await filesLib.resolvePath(client, p, {});
    const r = await client.request({ method: 'POST', path: '/1/clouddrive/rich_text/preview', body: { fid: resolved.fid } });
    const d = r.data || {};
    lines.push('  ' + p + ' data_shape: ' + shape(d));
    if (d.download_url) {
      const res = await fetch(d.download_url, {
        headers: { range: 'bytes=0-255', referer: 'https://pan.quark.cn/', 'user-agent': UA, cookie: cred.cookie },
        redirect: 'follow',
      });
      lines.push('    Range status=' + res.status + ' content-range=' + String(res.headers.get('content-range') || ''));
      const buf = Buffer.from(await res.arrayBuffer());
      lines.push('    bytes=' + buf.length + ' first64_printable=' + JSON.stringify(buf.subarray(0, 64).toString('utf8').replace(/[\u0000-\u001f]/g, '.')));
    }
  } catch (e) {
    lines.push('  ' + p + ' FAILED ' + (e && e.message));
  }
}
lines.push('');

console.log(lines.join('\n'));
