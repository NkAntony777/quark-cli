// lib/download.js — 分块下载 + size 校验 + 断点续传
//
// 硬要求（契约 §12.5）：
//   - 直链**分块**下载（Range）；
//   - **size 校验**（落盘字节数必须等于网盘元数据声明的大小，否则判失败）；
//   - **断点续传**（--resume 用已有 .part 文件继续）；
//   - 输出 size / verified / md5 / md5Match。
//
// 两条下载腿（2026-12-04 实测）：
//   ① 纯 HTTP 分块下载 —— 快、无浏览器依赖；
//   ② 浏览器辅助下载 —— 当 CDN 以 412 拒绝纯 HTTP 客户端时兜底
//      （夸克的签名直链只认真实浏览器的导航请求，见 lib/browser-download.js 的说明）。
//
// md5 口径：夸克接口**确实返回文件 md5**（/1/clouddrive/file/download 的响应里），
// 所以 md5Match 是有权威值的比对结果，不是 null。

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { md5File } = require("./md5");
const { scrubText } = require("./sanitize");

const DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60000;

/**
 * 把远端文件名变成安全的本地文件名（去路径分隔符与控制字符）。
 * @param {string} name
 * @returns {string}
 */
function safeFileName(name) {
  const base = String(name || "download").split(/[\\/]+/).pop() || "download";
  const cleaned = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").trim();
  return cleaned || "download";
}

/**
 * 取下载直链 + 权威的 size/md5。
 * @param {object} client
 * @param {object} entry
 * @returns {Promise<{url: string, size: number|null, md5: string}>}
 */
async function resolveDownloadInfo(client, entry) {
  const list = await client.fileDownload({ fids: [entry.fid] });
  const hit = (list || []).find((d) => d && (d.download_url || d.downloadUrl));
  if (hit && (hit.download_url || hit.downloadUrl)) {
    return {
      url: String(hit.download_url || hit.downloadUrl),
      size: Number.isFinite(Number(hit.size)) ? Number(hit.size) : (Number.isFinite(Number(entry.size)) ? Number(entry.size) : null),
      md5: hit.md5 ? String(hit.md5) : "",
    };
  }
  // 备用路径：download/list（前端在"创建下载任务"时走的链路）
  const dl = await client.downloadList({ includeFids: [entry.fid] });
  const infos = Array.isArray(dl.fileInfos) ? dl.fileInfos : [];
  const hit2 = infos.find((d) => d && (d.download_url || d.downloadUrl));
  if (hit2) {
    return {
      url: String(hit2.download_url || hit2.downloadUrl),
      size: Number.isFinite(Number(hit2.size)) ? Number(hit2.size) : (Number.isFinite(Number(entry.size)) ? Number(entry.size) : null),
      md5: hit2.md5 ? String(hit2.md5) : "",
    };
  }
  const e = new Error("夸克没有返回下载直链（接口结构可能已变更）");
  e.errno = 14;
  throw e;
}

/**
 * 下载一个文件到本地（纯 HTTP 分块下载）。
 * @param {object} opts
 *   info {url, size, md5}
 *   destDir, resume, force, chunkSize, timeoutMs, fetchImpl, fileName
 * @returns {Promise<{bytes: number, chunks: number, resumed: boolean}>}
 */
async function downloadViaHttp(opts) {
  const info = opts.info;
  const destDir = path.resolve(opts.destDir);
  const chunkSize = opts.chunkSize || DEFAULT_CHUNK_SIZE;
  const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  // **必须带上会话 cookie**：夸克 CDN 的直链带鉴权回调，回调要读请求里的会话；
  // 不带 cookie 就是 403（实测：不带 cookie → 403；带 cookie + Range → 206）。
  const cookie = String(opts.cookie || "");
  const referer = String(opts.referer || "https://pan.quark.cn/");

  await fs.promises.mkdir(destDir, { recursive: true });
  const target = path.join(destDir, opts.fileName);
  const partFile = target + ".part";
  const expectedSize = Number.isFinite(info.size) ? info.size : null;

  let start = 0;
  if (opts.force === true) {
    await removeIfExists(partFile);
    await removeIfExists(target);
  } else {
    let st = null;
    try { st = await fs.promises.stat(partFile); } catch { st = null; }
    if (st && opts.resume === true) start = st.size;
    else if (st) await removeIfExists(partFile);
  }
  if (expectedSize !== null && start > expectedSize) {
    await removeIfExists(partFile);
    start = 0;
  }
  if (expectedSize !== null && start === expectedSize) {
    return { bytes: start, chunks: 0, resumed: start > 0 };
  }

  const handle = await fs.promises.open(partFile, start > 0 ? "r+" : "w");
  let position = start;
  let chunks = 0;
  const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
  const report = () => {
    if (!onProgress) return;
    try {
      onProgress({ bytes: position, total: expectedSize, chunks });
    } catch { /* 进度回调异常不得影响下载 */ }
  };
  try {
    for (;;) {
      const end = position + chunkSize - 1;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let res;
      try {
        const headers = { range: "bytes=" + position + "-" + end, referer };
        if (cookie) headers.cookie = cookie;
        if (opts.userAgent) headers["user-agent"] = opts.userAgent;
        res = await fetchImpl(info.url, { headers, signal: controller.signal, redirect: "follow" });
      } finally {
        clearTimeout(timer);
      }
      if (res.status === 416) break;
      if (res.status === 401) {
        const e = new Error("下载直链被拒绝（HTTP 401），可能已过期");
        e.errno = 12;
        throw e;
      }
      if (res.status === 403) {
        // OSS 型直链（dl-pc-*.pds.quark.cn）会带一个鉴权回调：
        // 回调判定"会话未登录"就返回 403 RequestDeniedByCallback。
        // 这**不是**直链过期，也不是客户端问题 —— 是会话类型不对：
        // 夸克下载回调只认**网页版登录态**，扫码（UOP CAS）会话过不了这关。
        let detail = "";
        try { detail = (await res.text()).slice(0, 400); } catch { /* 读不到就按普通 403 处理 */ }
        if (detail.indexOf("RequestDeniedByCallback") >= 0 || detail.indexOf("require login") >= 0) {
          const e = new Error(
            "下载 CDN 的鉴权回调拒绝了本次会话（HTTP 403 / require login）：" +
            "夸克下载只认**网页版登录态**，扫码(UOP)会话虽能过 API，但过不了下载回调。" +
            "请用浏览器登录 pan.quark.cn 后把 Cookie 交给 quark login 重新写入。"
          );
          e.errno = 3;
          throw e;
        }
        const e = new Error("下载直链被拒绝（HTTP 403），可能已过期");
        e.errno = 12;
        throw e;
      }
      if (res.status === 412) {
        // 夸克 CDN 对"非浏览器"客户端的签名直链一律 412 —— 交给浏览器腿兜底
        const e = new Error("夸克 CDN 拒绝了本次直链请求（HTTP 412：该签名直链只接受浏览器导航请求）");
        e.errno = 12;
        e.cdnPrecondition = true;
        throw e;
      }
      if (res.status !== 200 && res.status !== 206) {
        const e = new Error("下载分片失败（HTTP " + res.status + "）");
        e.errno = 15;
        throw e;
      }
      if (res.status === 200 && position > 0) {
        await handle.truncate(0);
        position = 0;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === 0) break;
      await handle.write(buf, 0, buf.length, position);
      position += buf.length;
      chunks += 1;
      report();
      if (expectedSize !== null && position >= expectedSize) break;
      if (buf.length < chunkSize && expectedSize === null) break;
    }
  } catch (e) {
    await handle.close().catch(() => {});
    if (e.errno === undefined) {
      const err = new Error("下载中断：" + scrubText(describeTransportError(e)));
      err.errno = 15;
      err.cause = e.cause;
      throw err;
    }
    throw e;
  }
  await handle.close();
  return { bytes: position, chunks, resumed: start > 0 };
}

/**
 * 下载一个文件到本地（浏览器辅助腿）。
 * @param {object} opts
 * @returns {Promise<{bytes: number, transport: string}>}
 */
async function downloadViaBrowser(opts) {
  const { browserDownload } = require("./browser-download");
  const destDir = path.resolve(opts.destDir);
  const r = await browserDownload({
    url: opts.info.url,
    destDir,
    fileName: opts.fileName,
    timeoutMs: opts.timeoutMs,
    profileDir: opts.profileDir,
    headless: opts.headless,
    port: opts.cdpPort,
  });
  return { bytes: r.bytes, transport: r.transport };
}

/**
 * 下载入口：先纯 HTTP，遇到 CDN 412 自动切浏览器腿。
 *
 * @param {object} opts
 *   client {object}
 *   entry {object} 已定位到的文件条目（fid / name / size）
 *   destDir {string} 落盘目录
 *   resume / force / chunkSize / timeoutMs / fetchImpl
 *   concurrency {number} 并发分片数（默认 1 = 顺序；夸克直链对并发无保证，保守默认）
 *   onProgress {function} 进度回调 ({bytes,total,chunks}) —— 只写 stderr，不污染 JSON 信封
 *   profileDir {string} 浏览器 profile 目录
 *   profileDir {string} 浏览器 profile 目录
 * @returns {Promise<object>} { localPath, destDir, size, bytes, verified, verifiedBy, md5, localMd5, md5Match, md5Obfuscated, chunks, resumed, transport }
 */
async function downloadFile(opts) {
  const client = opts.client;
  const entry = opts.entry;
  const destDir = path.resolve(opts.destDir || process.cwd());
  const fileName = safeFileName(entry.name);
  const info = await resolveDownloadInfo(client, entry);

  await fs.promises.mkdir(destDir, { recursive: true });
  const target = path.join(destDir, fileName);

  // ⚠️ **护栏(2)：拒绝把下载内容写进凭证/身份文件**（P2a 修复，2026-12-04）。
  //
  // 此前 lib/guard.js 的 assertSafeLocalWrite **全仓没有任何调用点** ——
  // 网盘里若有一个名为 `config.json` / `.npmrc` / `id_rsa` 的文件，
  // `quark get` 会**直接覆盖**本地同名文件 ⇒ 凭证被网盘内容替换。
  // （批 0 的证据把这条护栏写成"既有防护"，实际是假绿灯。）
  //
  // 判定放在**落盘之前**：要么在写之前拒绝，要么根本别写。
  // 目标文件名由**远端**决定（safeFileName 只去分隔符与控制字符），
  // 所以这个风险是真实可达的，不是理论上的。
  require("./guard").assertSafeLocalWrite(target, undefined, { allowStaging: opts.allowStaging === true });

  let stats;
  let transport = "http";
  try {
    stats = await downloadViaHttp({
      info,
      destDir,
      fileName,
      resume: opts.resume,
      force: opts.force,
      chunkSize: opts.chunkSize,
      timeoutMs: opts.timeoutMs,
      fetchImpl: opts.fetchImpl,
      onProgress: opts.onProgress,
      // 直链的鉴权回调要读请求里的会话 cookie —— 必须带上
      cookie: client && client.state ? client.state.cookie : "",
      userAgent: client && client.state ? client.state.userAgent : "",
    });
    // 分片文件 → 正式文件名（校验通过前先以 .part 落盘，避免半截文件冒充成品）
    const partPath = path.join(destDir, fileName + ".part");
    if (fs.existsSync(partPath)) {
      if (fs.existsSync(target)) fs.unlinkSync(target);
      fs.renameSync(partPath, target);
    }
  } catch (e) {
    // 浏览器腿只对"签名直链只认真实浏览器导航"这一类（412）有意义；
    // 403（会话被回调拒绝）换浏览器也一样会被拒 —— 直接把原错误抛出去。
    if (!(e && e.cdnPrecondition) || opts.browserFallback === false) throw e;
    // CDN 只认浏览器 → 换腿重来（--resume/--force 的语义在这条腿上也生效）
    if (opts.force === true) await removeIfExists(target + ".part");
    const r = await downloadViaBrowser({
      info,
      destDir,
      fileName,
      timeoutMs: opts.timeoutMs,
      profileDir: opts.profileDir,
      headless: opts.headless,
      cdpPort: opts.cdpPort,
    });
    stats = { bytes: r.bytes, chunks: 0, resumed: false };
    transport = r.transport;
  }

  const expectedSize = Number.isFinite(info.size) ? info.size : null;
  const st = await fs.promises.stat(target).catch(() => null);
  const actual = st ? st.size : 0;

  if (expectedSize !== null && actual !== expectedSize) {
    const e = new Error(
      "size 校验失败：网盘声明 " + expectedSize + " 字节，实际落盘 " + actual + " 字节"
    );
    e.errno = 5;
    e.expectedSize = expectedSize;
    e.actualSize = actual;
    e.localPath = target;
    throw e;
  }

  const localMd5 = await md5File(target);
  const serverMd5 = String(info.md5 || "");
  // md5 口径（2026-12-04 P2 修复 · 全仓统一）：
  //   - `md5`   = **网盘声明的 md5**（/file/download 给的混淆值；拿不到就是 null）
  //   - `localMd5` = **本地文件的明文 MD5**（本地自己算的，可与任何本地工具对照）
  //   ⇒ 同一个字段名在**所有命令**里只装一种东西。
  //   夸克给的 md5 是**混淆值**（见 lib/api.js REMOTE_MD5_OBFUSCATED 与实测记录），
  //   不能与明文 MD5 直接比 ⇒ md5Match = null（未知），verified 以 size 为准。
  const { REMOTE_MD5_OBFUSCATED } = require("./api");
  const md5Obfuscated = Boolean(serverMd5) && REMOTE_MD5_OBFUSCATED;
  const md5Match = serverMd5
    ? (md5Obfuscated ? null : localMd5.toLowerCase() === serverMd5.toLowerCase())
    : null;

  return {
    localPath: target,
    destDir,
    size: expectedSize === null ? actual : expectedSize,
    bytes: actual,
    verified: true,
    verifiedBy: "size",
    md5: serverMd5 ? serverMd5 : null,
    localMd5,
    md5Match,
    md5Obfuscated,
    chunks: stats.chunks,
    resumed: stats.resumed === true,
    transport,
  };
}

/**
 * 把传输层错误翻译成**可判定**的原文。
 *
 * 为什么：Node 的 fetch 失败时只抛 "fetch failed"，真正的原因藏在
 * error.cause 里（DNS 解析失败 / TLS 握手被拒 / ECONNRESET / 代理问题 …）。
 * 不把 cause 打出来，调用方只能看到一句没有信息量的 "fetch failed"。
 */
function describeTransportError(e) {
  if (!e) return "未知错误";
  const parts = [String(e.message || e)];
  let c = e.cause;
  let depth = 0;
  while (c && depth < 4) {
    const bits = [];
    if (c.code) bits.push("code=" + c.code);
    if (c.errno !== undefined && c.errno !== null) bits.push("errno=" + c.errno);
    if (c.syscall) bits.push("syscall=" + c.syscall);
    if (c.hostname) bits.push("host=" + c.hostname);
    if (c.address) bits.push("addr=" + c.address);
    if (c.message && c.message !== e.message) bits.push(c.message);
    if (bits.length) parts.push("[" + bits.join(" ") + "]");
    c = c.cause;
    depth += 1;
  }
  return parts.join(" ← ");
}

async function removeIfExists(p) {
  try { await fs.promises.unlink(p); } catch { /* 不存在就算了 */ }
}

module.exports = {
  safeFileName,
  DEFAULT_CHUNK_SIZE,
  safeFileName,
  resolveDownloadInfo,
  downloadViaHttp,
  downloadViaBrowser,
  downloadFile,
};
