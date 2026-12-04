// lib/content.js — 网盘文件的内容级读取（cat / head / tail / grep / peek 的底座）
//
// 这是什么：
//   夸克网盘 CLI 的「看内容」底座 —— 按网盘内路径读取**远端文件的字节**，
//   做文本解码（UTF-8 / GBK）、按行取头尾、按行检索、给文件预览。
//
// 为什么这么设计：
//   ① **不落盘**：只在内存里取一段字节，不写临时文件 ——
//      「看一眼文件内容」不该在用户磁盘上留痕。
//   ② **Range 优先**：所有读取都走 Range。tail 用**后缀 Range**（bytes=-N）
//      只取文件末尾 ⇒ 看一个 10 GB 日志的尾巴不必下载 10 GB。
//   ③ **用户正则必须过护栏**：grep --regex 的模式来自用户，
//      静态检测（safeUserRegExp：嵌套量词 / 同层重叠交替 / 超长）
//      + worker 线程 2 秒硬超时（testUserRegExpSync）两道闸都要过。
//   ④ **二进制不猜**：二进制文件 cat 直接报错，不返回乱码 ——
//      Agent 拿到乱码会做出错误判断。
//
// 端点依据（2026-12-04 真实账号实测）：
//   POST /1/clouddrive/file/download  body {fids:[fid]}
//     → data[]{download_url(签名直链), size, md5, file_name}
//   GET <download_url> + Range: bytes=0-511  → 206, content-range: bytes 0-511/1024
//   GET <download_url> + Range: bytes=-128    → 206, content-range: bytes 65408-65535/65536
//   必须带的请求头：Cookie（会话）、Referer: https://pan.quark.cn/、User-Agent。
//   401 → 直链被拒（errno=12）；
//   403 → 鉴权回调拒绝会话（errno=3）或直链过期（errno=12）；
//   412 → CDN 只认浏览器导航（errno=12 且 cdnPrecondition=true）；
//   416 → 读空（范围超出末尾）。
//
// ⚠️ **安全口径**：本模块返回的 content / lines[].content 都是**远端可控文本**
//   （网盘文件正文，可能来自任何人的分享）。本模块**刻意不**自己包边界标记 ——
//   由 CLI 侧统一用 lib/sanitize.js 的 sanitizeUntrusted 包成
//   <untrusted_file>…</untrusted_file>（唯一的出口施加标记，模块层保持数据纯净）。

"use strict";

const filesLib = require("./files");
const guard = require("./guard");
const { describeHead } = require("./verify");
const { REMOTE_MD5_OBFUSCATED } = require("./api");

/** 默认读取上限：1 MiB（cat/grep 的单次读取上限）。 */
const DEFAULT_MAX_BYTES = 1024 * 1024;
/** head / tail 的默认行数。 */
const DEFAULT_HEAD_LINES = 20;
const DEFAULT_TAIL_LINES = 20;
/** peek 的默认预览行数。 */
const DEFAULT_PREVIEW_LINES = 10;
/** peek / head 取字节时的分片大小。 */
const CHUNK_BYTES = 64 * 1024;
/** peek 读取的头部字节数（够判魔数 + 出几行预览）。 */
const PEEK_BYTES = 16 * 1024;
/** 直链请求默认超时。 */
const DEFAULT_TIMEOUT_MS = 60000;
/** 默认 UA（夸克 CDN 对 UA 有要求，不能是空）。 */
const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** 已知二进制魔数（describeHead 的返回值）—— 出现即视为二进制。 */
const BINARY_HEAD_TYPES = new Set([
  "PDF", "PNG", "JPEG", "ZIP", "GZIP", "RIFF/WAV/AVI", "MP4/ISO-BMFF", "MP3(ID3)",
]);

/**
// 构造带 errno 的错误。
// @param {number} errno
// @param {string} message
// @param {string} [reason] 可判定的原因（CLI 侧靠它分支）
// @returns {Error}
 */
function err(errno, message, reason) {
  const e = new Error(message);
  e.errno = errno;
  if (reason) e.reason = reason;
  return e;
}

// ── 文本解码 ──────────────────────────────────────────────────────

/** 数替换字符（U+FFFD）个数 —— 用来比较两种编码的「解码失败率」。 */
function countReplacement(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) === 0xfffd) n += 1;
  }
  return n;
}

/** 严格解码（fatal=true）：解码不了就返回 null（不塞替换字符）。 */
function decodeStrict(buf, enc) {
  try {
    return new TextDecoder(enc, { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

/** 宽松解码：解不了的字节替换成 U+FFFD。 */
function decodeLoose(buf, enc) {
  try {
    return new TextDecoder(enc).decode(buf);
  } catch {
    return null;
  }
}

/**
// 判定文本编码并解码。
//
// 判定顺序（按实测口径）：
//   ① 严格 UTF-8 —— 能过就是 UTF-8；
//   ② 尾部被截断的 UTF-8（多字节字符只读到一半）—— 去掉尾部 1~3 字节再试；
//   ③ 开头被截断的 UTF-8（tail 的后缀 Range 可能从字符中间开始）—— 去掉开头 1~3 字节再试；
//   ④ GBK / GB18030 —— 取替换字符**最少**者；
//   ⑤ 兜底：宽松 UTF-8。
//
// @param {Buffer} buf
// @returns {{encoding: string, text: string}}
 */
function detectText(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  if (!b.length) return { encoding: "utf-8", text: "" };

  const strict = decodeStrict(b, "utf-8");
  if (strict !== null) return { encoding: "utf-8", text: strict };

  for (let cut = 1; cut <= 3 && cut < b.length; cut++) {
    const t = decodeStrict(b.subarray(0, b.length - cut), "utf-8");
    if (t !== null) return { encoding: "utf-8", text: t + "\ufffd".repeat(cut) };
  }
  for (let cut = 1; cut <= 3 && cut < b.length; cut++) {
    const t = decodeStrict(b.subarray(cut), "utf-8");
    if (t !== null) return { encoding: "utf-8", text: "\ufffd".repeat(cut) + t };
  }

  let best = null;
  for (const enc of ["gbk", "gb18030"]) {
    const t = decodeLoose(b, enc);
    if (t === null) continue;
    const bad = countReplacement(t);
    if (!best || bad < best.bad) best = { encoding: enc, text: t, bad };
  }
  if (best) return { encoding: best.encoding, text: best.text };

  const fallback = decodeLoose(b, "utf-8");
  return { encoding: "utf-8", text: fallback === null ? "" : fallback };
}

/**
// 这段字节像不像二进制？
// 口径：出现 NUL 字节直接算二进制；控制字符占比超 30% 也算。
// @param {Buffer} buf
// @returns {boolean}
 */
function looksBinary(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  const n = Math.min(b.length, 4096);
  if (!n) return false;
  let ctrl = 0;
  for (let i = 0; i < n; i++) {
    const c = b[i];
    if (c === 0) return true;
    if (c === 8 || c === 9 || c === 10 || c === 11 || c === 12 || c === 13) continue;
    if (c < 0x20 || c === 0x7f) ctrl += 1;
  }
  return ctrl / n > 0.3;
}

/**
// 是不是二进制内容（魔数 + 控制字符两条判据）。
// @param {Buffer} buf
// @param {string} headType
// @returns {boolean}
 */
function isBinaryContent(buf, headType) {
  if (headType && BINARY_HEAD_TYPES.has(String(headType))) return true;
  return looksBinary(buf);
}

/** 按行切分（去掉末尾空行；兼容 \r\n）。 */
function splitLines(text) {
  const s = String(text == null ? "" : text);
  const parts = s.split(/\r?\n/);
  if (parts.length && parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/** 数行数（只数换行符，不用解码 —— 用于决定要不要继续读）。 */
function countNewlines(buf) {
  let n = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 10) n += 1;
  }
  return n;
}

// ── 直链读取 ──────────────────────────────────────────────────────

/**
// 请求直链时的请求头。
// 必须带 Cookie（会话）、Referer、User-Agent —— 实测不带 cookie 直接 403。
// @param {object} client
// @returns {object}
 */
function requestHeaders(client) {
  const state = (client && client.state) || {};
  const headers = {
    referer: "https://pan.quark.cn/",
    "user-agent": String(state.userAgent || DEFAULT_UA),
  };
  const cookie = String(state.cookie || "");
  if (cookie) headers.cookie = cookie;
  return headers;
}

/**
// 从 content-range 头里取总长度。
// @param {string} cr
// @returns {number|null}
 */
function parseTotalFromContentRange(cr) {
  const s = String(cr || "");
  const m = s.match(/bytes\s+\d+-\d+\/(\d+)/);
  if (m) return Number(m[1]);
  const m2 = s.match(/\/\s*(\d+)\s*$/);
  return m2 ? Number(m2[1]) : null;
}

/**
// 发一次带 Range 的直链请求（带超时）。
// @param {string} url
// @param {object} headers
// @param {object} io {fetchImpl, timeoutMs}
// @returns {Promise<Response>}
 */
async function fetchWithTimeout(url, headers, io = {}) {
  const fetchImpl = io.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw err(16, "当前 Node 运行时没有 fetch，无法直连夸克下载直链");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), io.timeoutMs || DEFAULT_TIMEOUT_MS);
  let res;
  try {
    res = await fetchImpl(url, { headers, signal: controller.signal, redirect: "follow" });
  } catch (e) {
    const er = err(10, "读取网盘内容失败（网络请求出错）：" + (e && e.message ? e.message : String(e)));
    er.retryable = true;
    throw er;
  } finally {
    clearTimeout(timer);
  }
  return res;
}

/**
// 读一段字节（Range）。
// @param {object} client
// @param {object} open openRemote 的结果
// @param {object} spec {start, end} 或 {suffix}
// @returns {Promise<{buffer: Buffer, status: number, totalBytes: number|null}>}
 */
async function readRange(client, open, spec) {
  const headers = Object.assign({}, open.headers);
  let range;
  if (spec.suffix !== undefined && spec.suffix !== null) {
    range = "bytes=-" + Math.max(1, Math.floor(spec.suffix));
  } else if (spec.end === null || spec.end === undefined) {
    range = "bytes=" + Math.max(0, Math.floor(spec.start)) + "-";
  } else {
    range = "bytes=" + Math.max(0, Math.floor(spec.start)) + "-" + Math.max(0, Math.floor(spec.end));
  }
  headers.range = range;

  const res = await fetchWithTimeout(open.url, headers, open.io);

  if (res.status === 401) {
    throw err(12, "下载直链被拒绝（HTTP 401），可能已过期；请重新获取直链再试");
  }
  if (res.status === 403) {
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 400);
    } catch {
      detail = "";
    }
    if (/RequestDeniedByCallback|require login/i.test(detail)) {
      throw err(
        3,
        "下载 CDN 的鉴权回调拒绝了本次会话（HTTP 403 / require login）：" +
          "夸克下载只认**网页版登录态**，扫码(UOP)会话过不了这关。"
      );
    }
    throw err(12, "下载直链被拒绝（HTTP 403），可能已过期；请重新获取直链再试");
  }
  if (res.status === 412) {
    const e = err(12, "夸克 CDN 拒绝了本次直链请求（HTTP 412：该签名直链只接受浏览器导航请求）");
    e.cdnPrecondition = true;
    throw e;
  }
  if (res.status === 416) {
    // 范围超出文件末尾 → 读空（不是错误）。
    const cr = String((res.headers && res.headers.get("content-range")) || "");
    return { buffer: Buffer.alloc(0), status: 416, totalBytes: parseTotalFromContentRange(cr) };
  }
  if (res.status !== 200 && res.status !== 206) {
    const e = err(10, "读取网盘内容失败（HTTP " + res.status + "）");
    e.retryable = true;
    throw e;
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  const cr = String((res.headers && res.headers.get("content-range")) || "");
  let totalBytes = parseTotalFromContentRange(cr);
  if (totalBytes === null && res.status === 200) totalBytes = buffer.length;
  return { buffer, status: res.status, totalBytes };
}

/**
// 定位文件并取下载直链（一次操作只做一次 file/download）。
// @param {object} client
// @param {object} opts
// @returns {Promise<object>} {resolved, url, size, md5, headers, io}
 */
async function openRemote(client, opts = {}) {
  const raw = opts.path;
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    throw err(2, "缺少网盘内路径。用法: quark cat <网盘内路径>");
  }
  const resolved = await filesLib.resolvePath(client, raw, {});
  if (resolved.isDir) {
    throw err(2, "路径是目录，没有可读内容：" + filesLib.joinPath(resolved.segments));
  }
  const list = await client.fileDownload({ fids: [resolved.fid] });
  const hit = (Array.isArray(list) ? list : []).find((d) => d && (d.download_url || d.downloadUrl));
  if (!hit || !(hit.download_url || hit.downloadUrl)) {
    throw err(14, "夸克没有返回下载直链（接口结构可能已变更）");
  }
  const hitSize = Number(hit.size);
  const entrySize = Number(resolved.entry && resolved.entry.size);
  const size = Number.isFinite(hitSize)
    ? hitSize
    : (Number.isFinite(entrySize) ? entrySize : null);
  return {
    resolved,
    url: String(hit.download_url || hit.downloadUrl),
    size,
    md5: hit.md5 ? String(hit.md5) : "",
    headers: requestHeaders(client),
    io: { fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs },
  };
}

/**
// 把 opts 换算成 Range 规格。
// @param {object} opts
// @returns {object} {start, end} 或 {suffix}
 */
function rangeSpec(opts) {
  const tailBytes = Number(opts.tailBytes);
  if (Number.isFinite(tailBytes) && tailBytes > 0) {
    return { suffix: Math.floor(tailBytes) };
  }
  const offset = Number(opts.offset);
  const length = Number(opts.length);
  const maxBytes = Number(opts.maxBytes);
  if (Number.isFinite(offset) && offset >= 0) {
    const start = Math.floor(offset);
    if (Number.isFinite(length) && length > 0) {
      return { start, end: start + Math.floor(length) - 1 };
    }
    const cap = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : DEFAULT_MAX_BYTES;
    return { start, end: start + cap - 1 };
  }
  if (Number.isFinite(maxBytes) && maxBytes > 0) {
    return { start: 0, end: Math.floor(maxBytes) - 1 };
  }
  return { start: 0, end: null };
}

/**
// 读一段远端文件的字节（内容级读取的底座）。
//
// opts:
//   path {string} 网盘内路径
//   maxBytes {number} 从头读多少字节（默认 1 MiB）
//   offset {number} 起始偏移（配合 length 用）
//   length {number} 读多少字节
//   tailBytes {number} **后缀**读多少字节（走 bytes=-N，不下载整个文件）
//
// @param {object} client
// @param {object} opts
// @returns {Promise<{buffer: Buffer, size: number, totalBytes: number|null,
//                    encoding: string, truncated: boolean, headType: string,
//                    downloadUrl: string, md5: string}>}
 */
async function readRemoteFile(client, opts = {}) {
  const open = await openRemote(client, opts);
  const r = await readRange(client, open, rangeSpec(opts));
  const det = detectText(r.buffer);
  const total = r.totalBytes === null ? open.size : r.totalBytes;
  return {
    buffer: r.buffer,
    size: r.buffer.length,
    totalBytes: total,
    encoding: det.encoding,
    truncated: total !== null && r.buffer.length < total,
    headType: describeHead(r.buffer),
    downloadUrl: open.url,
    md5: open.md5,
  };
}

/**
// 读正文（文本）。二进制文件报错而不是返回乱码。
// @param {object} client
// @param {object} opts {path, maxBytes}
// @returns {Promise<object>} {path, content, truncated, totalBytes, readBytes, encoding, marker}
 */
async function cat(client, opts = {}) {
  const open = await openRemote(client, opts);
  const maxBytes =
    Number.isFinite(Number(opts.maxBytes)) && Number(opts.maxBytes) > 0
      ? Math.floor(Number(opts.maxBytes))
      : DEFAULT_MAX_BYTES;
  const r = await readRange(client, open, { start: 0, end: maxBytes - 1 });
  const headType = describeHead(r.buffer);
  if (isBinaryContent(r.buffer, headType)) {
    throw err(
      2,
      "这是二进制文件（" + headType + "），没有可读文本；" +
        "用 peek 看元信息，或先下载到本地再处理。",
      "binary-file"
    );
  }
  const det = detectText(r.buffer);
  const total = r.totalBytes === null ? open.size : r.totalBytes;
  const truncated = total !== null && r.buffer.length < total;
  const marker = truncated
    ? "[truncated] 共 " + total + " 字节，已读 " + r.buffer.length + " 字节"
    : null;
  return {
    path: filesLib.joinPath(open.resolved.segments),
    content: marker ? det.text + "\n" + marker : det.text,
    truncated,
    totalBytes: total,
    readBytes: r.buffer.length,
    encoding: det.encoding,
    marker,
  };
}

/**
// 取文件开头若干行。
// @param {object} client
// @param {object} opts {path, lines, maxBytes}
// @returns {Promise<object>} {path, lines, truncated, totalBytes, encoding}
 */
async function head(client, opts = {}) {
  const want =
    Number.isFinite(Number(opts.lines)) && Number(opts.lines) > 0
      ? Math.floor(Number(opts.lines))
      : DEFAULT_HEAD_LINES;
  const maxBytes =
    Number.isFinite(Number(opts.maxBytes)) && Number(opts.maxBytes) > 0
      ? Math.floor(Number(opts.maxBytes))
      : DEFAULT_MAX_BYTES;
  const open = await openRemote(client, opts);
  let buf = Buffer.alloc(0);
  let total = open.size;
  let offset = 0;
  for (;;) {
    if (buf.length >= maxBytes) break;
    const wantBytes = Math.min(CHUNK_BYTES, maxBytes - buf.length);
    const r = await readRange(client, open, { start: offset, end: offset + wantBytes - 1 });
    if (r.totalBytes !== null) total = r.totalBytes;
    if (!r.buffer.length) break;
    buf = Buffer.concat([buf, r.buffer]);
    offset += r.buffer.length;
    if (r.buffer.length < wantBytes) break; // 读到文件末尾了
    if (countNewlines(buf) >= want) break;
  }
  const det = detectText(buf);
  const all = splitLines(det.text);
  const lines = all.slice(0, want);
  const truncated = lines.length < all.length || (total !== null && buf.length < total);
  return {
    path: filesLib.joinPath(open.resolved.segments),
    lines,
    truncated,
    totalBytes: total,
    encoding: det.encoding,
  };
}

/**
// 取文件末尾若干行（**后缀 Range**，不下载整个文件）。
// @param {object} client
// @param {object} opts {path, lines, maxBytes}
// @returns {Promise<object>} {path, lines, truncated, totalBytes, encoding}
 */
async function tail(client, opts = {}) {
  const want =
    Number.isFinite(Number(opts.lines)) && Number(opts.lines) > 0
      ? Math.floor(Number(opts.lines))
      : DEFAULT_TAIL_LINES;
  const maxBytes =
    Number.isFinite(Number(opts.maxBytes)) && Number(opts.maxBytes) > 0
      ? Math.floor(Number(opts.maxBytes))
      : DEFAULT_MAX_BYTES;
  const open = await openRemote(client, opts);
  let total = open.size;
  let suffix = Math.min(maxBytes, Math.max(4096, want * 256));
  let buf = Buffer.alloc(0);
  for (;;) {
    const r = await readRange(client, open, { suffix });
    if (r.totalBytes !== null) total = r.totalBytes;
    buf = r.buffer;
    if (countNewlines(buf) >= want) break;
    if (total !== null && buf.length >= total) break;
    if (suffix >= maxBytes) break;
    suffix = Math.min(maxBytes, suffix * 4);
  }
  const det = detectText(buf);
  const all = splitLines(det.text);
  const lines = all.slice(Math.max(0, all.length - want));
  const truncated = (total !== null && buf.length < total) || all.length > want;
  return {
    path: filesLib.joinPath(open.resolved.segments),
    lines,
    truncated,
    totalBytes: total,
    encoding: det.encoding,
  };
}

/**
// 在文件正文里按行检索。
//
// regex 模式必须过 lib/guard.js 的两道闸：
//   ① safeUserRegExp —— 静态检测灾难性回溯（嵌套量词 / 同层重叠交替）与超长；
//   ② testUserRegExpSync —— worker 线程 2 秒硬超时。
// 两道闸抛的错（errno=2，reason 如 "regex-redos" / "regex-too-long" /
// "regex-timeout"）**原样透出**，不改写 —— 调用方靠 reason 分支。
//
// @param {object} client
// @param {object} opts {path, pattern, regex, ignoreCase, maxBytes}
// @returns {Promise<object>} {path, pattern, matches, truncated, totalBytes, encoding}
 */
async function grep(client, opts = {}) {
  const pattern = opts.pattern === undefined || opts.pattern === null ? "" : String(opts.pattern);
  if (!pattern) {
    throw err(2, "缺少检索模式（pattern）");
  }
  const maxBytes =
    Number.isFinite(Number(opts.maxBytes)) && Number(opts.maxBytes) > 0
      ? Math.floor(Number(opts.maxBytes))
      : DEFAULT_MAX_BYTES;
  const open = await openRemote(client, opts);
  const r = await readRange(client, open, { start: 0, end: maxBytes - 1 });
  const headType = describeHead(r.buffer);
  if (isBinaryContent(r.buffer, headType)) {
    throw err(
      2,
      "这是二进制文件（" + headType + "），不做文本检索；" +
        "用 peek 看元信息，或先下载到本地再处理。",
      "binary-file"
    );
  }
  const det = detectText(r.buffer);
  const lines = splitLines(det.text);
  const total = r.totalBytes === null ? open.size : r.totalBytes;
  const matches = [];

  if (opts.regex === true) {
    // m 标志：^/$ 按行匹配（与 grep 的语义一致）
    const flags = (opts.ignoreCase === true ? "i" : "") + "m";
    // 护栏 ①：静态检测（拒绝嵌套量词 / 同层重叠交替 / 超长）
    const re = guard.safeUserRegExp(pattern, flags);
    // 护栏 ②：worker 线程硬超时（默认 2 秒）。
    // 为什么对**整篇正文**跑一次就够：同一正则、同一引擎，最长输入就是整篇正文 ——
    // 它能在硬超时内跑完，逐行匹配就不可能比它更慢。
    await guard.testUserRegExpSync(pattern, det.text, {
      flags,
      timeoutMs: opts.regexTimeoutMs,
    });
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) matches.push({ line: i + 1, content: lines[i] });
    }
  } else {
    const ignore = opts.ignoreCase === true;
    const needle = ignore ? pattern.toLowerCase() : pattern;
    for (let i = 0; i < lines.length; i++) {
      const hay = ignore ? lines[i].toLowerCase() : lines[i];
      if (hay.indexOf(needle) >= 0) matches.push({ line: i + 1, content: lines[i] });
    }
  }

  return {
    path: filesLib.joinPath(open.resolved.segments),
    pattern,
    matches,
    truncated: total !== null && r.buffer.length < total,
    totalBytes: total,
    encoding: det.encoding,
  };
}

/**
// 预览一个文件：元信息 + 前几行。
// @param {object} client
// @param {object} opts {path}
// @returns {Promise<object>} {path, name, size, type, headType, encoding, preview,
//                            md5, md5Obfuscated, downloadUrlAvailable}
 */
async function peek(client, opts = {}) {
  const open = await openRemote(client, opts);
  const r = await readRange(client, open, { start: 0, end: PEEK_BYTES - 1 });
  const headType = describeHead(r.buffer);
  const det = detectText(r.buffer);
  const preview = isBinaryContent(r.buffer, headType) ? [] : splitLines(det.text).slice(0, DEFAULT_PREVIEW_LINES);
  return {
    path: filesLib.joinPath(open.resolved.segments),
    name: open.resolved.entry.name,
    size: open.size,
    type: open.resolved.entry.type,
    headType,
    encoding: det.encoding,
    preview,
    md5: open.md5,
    // ⚠️ 网盘声明的 md5 是**混淆值**（不是明文 MD5），只能用于「同内容分组」，
    //    不能用来验证下载字节（见 lib/api.js 的 REMOTE_MD5_OBFUSCATED）。
    md5Obfuscated: REMOTE_MD5_OBFUSCATED === true,
    downloadUrlAvailable: true,
  };
}

// ── 多类型内容预览（preview）──────────────────────────────────────────────
//
// 端点依据（**真实账号实测**，见 docs/evidence/2026-12-04T01-55-00Z_batch3_content_endpoints.txt）：
//
//   POST /1/clouddrive/pdf/preview        body {fid}
//       → 对 PDF 成功：page_number / page_width / page_height / page_imgs[] /
//         extract_info.pdf / avg_text_length / size
//       → 对 .txt 失败：HTTP 400 / code=26001 "doc preview unsupported" ⇒ **按类型分流**
//
//   POST /1/clouddrive/archive/preview_tree  body {fid,path_no,pwd,remember_pwd,_page,_size}
//       → data{finish, archive_id, file_list, total_file_count, total_file_size, file_struct}
//       ⚠️ 键名是 file_list（**不是** list）—— 首轮按 list 取会读到 0 条（本批踩过的坑）
//
//   POST /1/clouddrive/rich_text/preview   body {fid}
//       → data{fid,pdir_fid,file_name,download_url,size}；其 download_url 支持 Range
//
//   POST /1/clouddrive/doc/previewnew       body {fid,version}
//       → data{preview_info{preview_url, access_token, refresh_token, ...}}
//       实测 preview_url 取回的是 **WPS 在线预览的 HTML 页面**（57,600 字节），
//       **不是文件正文** ⇒ Office 文档**拿不到正文**，登记为不支持（errno=16）。
//
// 为什么不做「假实现」：拿不到正文就明说拿不到，而不是把 WPS 预览器的 HTML 当正文吐出来。
const PREVIEW_PDF_EXTS = new Set(["pdf"]);
const PREVIEW_ARCHIVE_EXTS = new Set(["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz"]);
const PREVIEW_OFFICE_EXTS = new Set(["doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "epub"]);
const PREVIEW_TEXT_EXTS = new Set([
  "txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "xml", "html", "htm",
  "log", "ini", "cfg", "conf", "yaml", "yml", "toml", "js", "mjs", "ts", "jsx",
  "tsx", "py", "rb", "go", "rs", "java", "c", "cpp", "h", "hpp", "cs", "php",
  "sh", "bat", "ps1", "sql", "srt", "vtt", "tex", "rst", "org",
]);

/**
// 取文件扩展名（小写，不含点）。网盘文件名允许尾部空格 ⇒ 先 trim。
// @param {string} name
// @returns {string}
 */
function extOfName(name) {
  const base = String(name || "").split("/").pop().trim();
  const i = base.lastIndexOf(".");
  return i <= 0 ? "" : base.slice(i + 1).toLowerCase().trim();
}

/**
// 多类型内容预览。
//
// 按类型分流到**实测可用**的端点；拿不到正文的类型**明确说不支持**（errno=16），
// 不做假实现。
//
// @param {object} client
// @param {object} opts {path, maxBytes, maxPages}
// @returns {Promise<object>} {path, kind, ...}
//   kind: "pdf" | "archive" | "text" | "office" | "unsupported" | "image" | "binary"
 */
async function preview(client, opts = {}) {
  const raw = opts.path;
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    throw err(2, "缺少网盘内路径。用法: quark preview <网盘内路径>");
  }
  const resolved = await filesLib.resolvePath(client, raw, {});
  if (resolved.isDir) {
    throw err(2, "路径是目录，没有可预览内容：" + filesLib.joinPath(resolved.segments));
  }
  const path = filesLib.joinPath(resolved.segments);
  const name = resolved.entry.name;
  const ext = extOfName(name);
  const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : DEFAULT_MAX_BYTES;

  // ① 压缩包：列成员（**不必下载整个包**）
  if (PREVIEW_ARCHIVE_EXTS.has(ext)) {
    const r = await client.request({
      method: "POST",
      path: "/1/clouddrive/archive/preview_tree",
      body: { fid: resolved.fid, path_no: 0, pwd: "", remember_pwd: false, _page: 1, _size: 200 },
    });
    const d = r.data || {};
    // ⚠️ 键名是 file_list（实测踩过：按 list 取会读到 0 条）
    const list = Array.isArray(d.file_list) ? d.file_list : [];
    const members = list.map((it) => ({
      name: String(it.file_name || it.name || ""),
      size: it.size === undefined ? null : Number(it.size),
      dir: it.dir === true || it.dir === 1 || it.dir === "1",
      pathNo: it.path_no === undefined ? null : Number(it.path_no),
    }));
    return {
      path: path,
      name: name,
      kind: "archive",
      members: members,
      memberCount: members.length,
      totalFileCount: d.total_file_count === undefined ? null : Number(d.total_file_count),
      totalFileSize: d.total_file_size === undefined ? null : Number(d.total_file_size),
      note: "通过 /1/clouddrive/archive/preview_tree 列出成员，**未下载整个压缩包**。",
    };
  }

  // ② PDF：服务端渲染的页信息（页数 / 页面尺寸 / 页面图 URL）
  if (PREVIEW_PDF_EXTS.has(ext)) {
    const r = await client.request({
      method: "POST",
      path: "/1/clouddrive/pdf/preview",
      body: { fid: resolved.fid },
    });
    const d = r.data || {};
    const pages = [];
    const imgs = Array.isArray(d.page_imgs) ? d.page_imgs : [];
    for (const it of imgs) {
      pages.push({
        page: it.page === undefined ? null : Number(it.page),
        width: it.page_width === undefined ? null : Number(it.page_width),
        height: it.page_height === undefined ? null : Number(it.page_height),
        // 页面图 URL 是**签名直链**（含凭据性质的签名）⇒ 只报**数量**，不回显 URL。
        imageCount: Array.isArray(it.img_urls) ? it.img_urls.length : 0,
      });
    }
    const avgText = Number(d.avg_text_length);
    const hasTextLayer = Number.isFinite(avgText) && avgText > 0;
    return {
      path: path,
      name: name,
      kind: "pdf",
      pages: pages,
      pageCount: d.page_number === undefined ? pages.length : Number(d.page_number),
      size: d.size === undefined ? null : Number(d.size),
      encrypted: d.open_encrypted === true,
      hasTextLayer: hasTextLayer,
      avgTextLength: Number.isFinite(avgText) ? avgText : null,
      note: hasTextLayer
        ? "通过 /1/clouddrive/pdf/preview 取得服务端渲染的页信息（页面图为签名直链，只报数量不回显）。"
        : "该 PDF **无文本层**（avg_text_length=0，扫描件）—— 本 CLI 不承诺抽文字层；" +
          "需要文字请 quark get 下载后本地 OCR。",
    };
  }

  // ③ Office 文档：夸克只给 WPS 在线预览 ⇒ **拿不到正文**，明确登记不支持
  if (PREVIEW_OFFICE_EXTS.has(ext)) {
    const e = err(
      16,
      "该类型（" + ext + "）在本 CLI 不支持正文预览（errno=16）：" +
        "夸克的 /1/clouddrive/doc/previewnew 只返回 **WPS 在线预览**（preview_url + 一次性 access_token），" +
        "实测取回的是 WPS 预览器的 **HTML 页面**（57,600 字节），不是文件正文；" +
        "而该 token 属凭据、本 CLI 不落盘不回显 ⇒ 无法用它取正文。" +
        "替代路径：quark get 下载到本地后本地处理。"
    );
    e.reason = "unsupported-preview-office";
    throw e;
  }

  // ④ 文本类：取正文片段（走 rich_text/preview 的直链 + Range）
  if (PREVIEW_TEXT_EXTS.has(ext)) {
    const r = await client.request({
      method: "POST",
      path: "/1/clouddrive/rich_text/preview",
      body: { fid: resolved.fid },
    });
    const d = r.data || {};
    const url = d.download_url ? String(d.download_url) : "";
    if (!url) {
      throw err(14, "夸克的 rich_text/preview 没有返回 download_url（接口结构可能已变更）");
    }
    const open = {
      url: url,
      size: d.size === undefined ? null : Number(d.size),
      headers: requestHeaders(client),
      io: { fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs },
    };
    const got = await readRange(client, open, { start: 0, end: maxBytes - 1 });
    const det = detectText(got.buffer);
    const lines = splitLines(det.text).slice(0, DEFAULT_PREVIEW_LINES);
    return {
      path: path,
      name: name,
      kind: "text",
      encoding: det.encoding,
      lines: lines,
      totalBytes: got.totalBytes,
      truncated: got.totalBytes !== null && got.buffer.length < got.totalBytes,
      note: "通过 /1/clouddrive/rich_text/preview 的直链 + Range 取正文片段（未下载整个文件）。",
    };
  }

  // ⑤ 其它类型：给元信息 + 前几行；二进制只报类型
  const pk = await peek(client, { path: path });
  if (pk.preview && pk.preview.length) {
    return {
      path: path,
      name: name,
      kind: "text",
      encoding: pk.encoding,
      lines: pk.preview,
      size: pk.size,
      note: "未命中专用预览端点，按文本取前几行。",
    };
  }
  return {
    path: path,
    name: name,
    kind: "binary",
    size: pk.size,
    headType: pk.headType,
    md5: pk.md5,
    md5Obfuscated: pk.md5Obfuscated,
    note: "该类型没有可预览的正文（" + (pk.headType || "二进制") + "）—— 需要内容请 quark get 下载。",
  };
}

module.exports = {
  DEFAULT_MAX_BYTES,
  DEFAULT_HEAD_LINES,
  DEFAULT_TAIL_LINES,
  DEFAULT_PREVIEW_LINES,
  readRemoteFile,
  cat,
  head,
  tail,
  grep,
  peek,
  preview,
  // 下面几个是解码/切分的内部能力，导出便于测试与复用
  detectText,
  looksBinary,
  splitLines,
  extOfName,
};
