// lib/download.js — 分块下载 + size 校验 + 断点续传
//
// 硬要求（契约 §12.5）：
//   - 直链**分块**下载（Range）；
//   - **size 校验**（落盘字节数必须等于网盘元数据声明的大小，否则判失败）；
//   - **断点续传**（--resume 用已有 .part 文件继续）；
//   - 输出 size / verified / md5 / md5Match。
//
// 与 bdp 的差异：bdp 侧的 md5 是**混淆值**（md5Match 可能为 null）；
// 夸克侧接口不返回文件 md5，所以 md5Match 在没有权威值时为 **null**（而不是 false）——
// null 表示"未知"，false 表示"不匹配"，两者不能混。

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
 * 取下载直链。
 * @param {object} client
 * @param {object} entry
 * @returns {Promise<string>}
 */
async function resolveDownloadUrl(client, entry) {
  const list = await client.fileDownload({ fids: [entry.fid] });
  const hit = (list || []).find((d) => d && (d.download_url || d.downloadUrl));
  if (hit && (hit.download_url || hit.downloadUrl)) {
    return String(hit.download_url || hit.downloadUrl);
  }
  // 备用路径：download/list（前端在"创建下载任务"时走的链路）
  const dl = await client.downloadList({ includeFids: [entry.fid] });
  const infos = Array.isArray(dl.fileInfos) ? dl.fileInfos : [];
  const hit2 = infos.find((d) => d && (d.download_url || d.downloadUrl));
  if (hit2) return String(hit2.download_url || hit2.downloadUrl);
  const e = new Error("夸克没有返回下载直链（接口结构可能已变更）");
  e.errno = 14;
  throw e;
}

/**
 * 下载一个文件到本地。
 *
 * @param {object} opts
 *   client {object}
 *   entry {object} 已定位到的文件条目（fid / file_name / size）
 *   destDir {string} 落盘目录
 *   resume {boolean} 是否续传
 *   force {boolean} 是否丢弃已有残留
 *   chunkSize {number}
 *   timeoutMs {number}
 *   fetchImpl {function}
 * @returns {Promise<object>} { localPath, size, bytes, verified, verifiedBy, md5, md5Match, chunks, resumed }
 */
async function downloadFile(opts) {
  const client = opts.client;
  const entry = opts.entry;
  const destDir = path.resolve(opts.destDir || process.cwd());
  const chunkSize = opts.chunkSize || DEFAULT_CHUNK_SIZE;
  const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;

  await fs.promises.mkdir(destDir, { recursive: true });

  const fileName = safeFileName(entry.name);
  const target = path.join(destDir, fileName);
  const partFile = target + ".part";

  const expectedSize = Number.isFinite(entry.size) ? entry.size : null;

  // 已有残留的处理
  let start = 0;
  if (opts.force === true) {
    await removeIfExists(partFile);
    await removeIfExists(target);
  } else {
    let st = null;
    try { st = await fs.promises.stat(partFile); } catch { st = null; }
    if (st && opts.resume === true) {
      start = st.size;
    } else if (st) {
      // 没有 --resume：重新下载
      await removeIfExists(partFile);
    }
  }

  if (expectedSize !== null && start > expectedSize) {
    // 残留比文件还大 —— 说明是别的文件或已损坏，重来
    await removeIfExists(partFile);
    start = 0;
  }
  if (expectedSize !== null && start === expectedSize) {
    // 已经完整（可能是上次中断在收尾）—— 走校验流程
    return finish(target, partFile, entry, expectedSize, start, 0, opts.resume === true);
  }

  const url = await resolveDownloadUrl(client, entry);
  const handle = await fs.promises.open(partFile, start > 0 ? "r+" : "w");
  let position = start;
  let chunks = 0;
  try {
    for (;;) {
      const end = position + chunkSize - 1;
      const headers = { range: "bytes=" + position + "-" + end };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let res;
      try {
        res = await fetchImpl(url, { headers, signal: controller.signal, redirect: "follow" });
      } finally {
        clearTimeout(timer);
      }
      if (res.status === 416) {
        // 请求范围越界 —— 通常意味着本地已拿完
        break;
      }
      if (res.status === 401 || res.status === 403) {
        const e = new Error("下载直链被拒绝（HTTP " + res.status + "），可能已过期");
        e.errno = 12;
        throw e;
      }
      if (res.status !== 200 && res.status !== 206) {
        const e = new Error("下载分片失败（HTTP " + res.status + "）");
        e.errno = 15;
        throw e;
      }
      // 服务端忽略了 Range（返回 200 + 完整内容）—— 从头写
      if (res.status === 200 && position > 0) {
        await handle.truncate(0);
        position = 0;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === 0) break;
      await handle.write(buf, 0, buf.length, position);
      position += buf.length;
      chunks += 1;
      if (expectedSize !== null && position >= expectedSize) break;
      if (buf.length < chunkSize && expectedSize === null) break;
    }
  } catch (e) {
    await handle.close().catch(() => {});
    if (e.errno === undefined) {
      const err = new Error("下载中断：" + scrubText(e.message || String(e)));
      err.errno = 15;
      throw err;
    }
    throw e;
  }
  await handle.close();

  return finish(target, partFile, entry, expectedSize, position, chunks, start > 0);
}

/**
 * 收尾：校验 size → 改名为正式文件 → 算 md5。
 * @returns {Promise<object>}
 */
async function finish(target, partFile, entry, expectedSize, bytes, chunks, resumed) {
  const st = await fs.promises.stat(partFile).catch(() => null);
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

  await fs.promises.rename(partFile, target);

  const md5 = await md5File(target);
  const serverMd5 = String(entry.md5 || (entry.hashInfo && entry.hashInfo.md5) || "");
  const md5Match = serverMd5 ? md5.toLowerCase() === serverMd5.toLowerCase() : null;

  return {
    localPath: target,
    destDir: path.dirname(target),
    size: expectedSize === null ? actual : expectedSize,
    bytes: actual,
    verified: true,
    verifiedBy: "size",
    md5,
    md5Match,
    md5Obfuscated: false,
    chunks,
    resumed: resumed === true,
  };
}

async function removeIfExists(p) {
  try { await fs.promises.unlink(p); } catch { /* 不存在就算了 */ }
}

module.exports = {
  DEFAULT_CHUNK_SIZE,
  safeFileName,
  resolveDownloadUrl,
  downloadFile,
};
