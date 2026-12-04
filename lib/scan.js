// lib/scan.js — 网盘目录树扫描（带 fid 的完整遍历，供索引/整理/去重复用）
//
// 是什么：把网盘上一棵目录树"走"一遍，产出**扁平的、带完整网盘路径的文件清单**。
//   目录不进 files（单独计数），文件项形如
//   { path, name, size, mtime, fid, ext, dir:false }。
//
// 为什么自己实现遍历、而不复用 lib/files.js 的 walkTree：
//   walkTree 不返回目录的 fid 与层级，下钻时拿不到"这一层目录的 fid"，
//   而索引与去重都要 fid（索引要按 fid 回链网盘，去重要按 fid 判重）。
//   所以这里自己实现"带 fid 的遍历"，但**列表接口复用** files.listByFid
//   （它已经处理好自动翻页），不重复造轮子。
//
// 端点与事实依据（真实账号实测 2026-12-04）：
//   GET /1/clouddrive/file/sort?pdir_fid=<fid>&_page=1&_size=100&_fetch_total=1
//       &_fetch_sub_dirs=0&_sort=&fetch_all_file=1&fetch_risk_file_name=1
//   → data.list[] 是条目数组；data.metadata.total 是该目录的**总条目数**。
//   条目原始字段：fid、file_name、dir、size、pdir_fid、share_fid_token、format_type、updated_at。
//   ⚠️ updated_at 是**字符串**（形如 "2026-12-04T01:33:29Z"），不是 unix 秒 —— 必须自己解析。
//   ⚠️ size 对目录恒为 0，对文件才是字节数。
//
// 为什么要"宁可说不完整，也不能说扫全了"：
//   partial 的口径是"任何一种没扫全都要体现出来"，否则调用方（索引构建、清理、统计）
//   会把"扫到一部分"当成"扫全了"，写出一份自称完整的索引。
//   四种来源：目录列举失败（failedDirs）、翻页没拿全（pagedOut）、
//   深度封顶（depthCapped）、畸形条目（badEntries）；
//   文件数封顶（truncated）同样意味着"没扫全"，一并计入 partial。

"use strict";

const filesLib = require("./files");

const ROOT_FID = "0";
const PAGE_SIZE = 100;
const DEFAULT_MAX_DEPTH = 12;
const DEFAULT_MAX_FILES = 20000;
const DEFAULT_CONCURRENCY = 4;
const MAX_CONCURRENCY = 16;

/**
 * 取扩展名（小写、不含点）。
 *
 * ⚠️ 网盘文件名**允许尾部空格**（实测有 "报告.pdf " 这种），
 *   所以先 trim 再取扩展名，否则会算出 "pdf " 这种永远搜不到的扩展名。
 * @param {string} name
 * @returns {string} 无扩展名返回 ""
 */
function extOf(name) {
  const raw = String(name === undefined || name === null ? "" : name).trim();
  if (!raw) return "";
  const slash = raw.lastIndexOf("/");
  const base = slash >= 0 ? raw.slice(slash + 1) : raw;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot + 1).toLowerCase();
}

/**
 * 把夸克的 updated_at 解析成 unix 秒。
 *
 * ⚠️ 实测它是 ISO 字符串（"2026-12-04T01:33:29Z"），**不是** unix 秒。
 *   当成数字用会把"最近更新"算成 1970 年，排序与新鲜度全乱。
 *   解析不了就给 null（不猜）。
 * @param {string|number|null} updatedAt
 * @returns {number|null} unix 秒
 */
function mtimeOf(updatedAt) {
  if (updatedAt === undefined || updatedAt === null) return null;
  if (typeof updatedAt === "number") {
    return Number.isFinite(updatedAt) ? Math.floor(updatedAt) : null;
  }
  const s = String(updatedAt).trim();
  if (!s) return null;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  return Math.floor(t / 1000);
}

/**
 * 极简异步任务队列：给固定数量的 worker 取任务。
 *
 * 为什么不用 setImmediate 忙等：忙等会把一个核打满（纯烧电），而且拿不到真正的并发。
 * 这里用"唤醒器"：有任务入队或有任务完成时唤醒等待者，等待期间不占 CPU。
 * @returns {{push: function, release: function, close: function, take: function}}
 */
function createQueue() {
  const items = [];
  const waiters = [];
  let active = 0;
  let closed = false;

  function notify() {
    while (waiters.length) {
      const w = waiters.shift();
      w();
    }
  }

  return {
    push(item) {
      items.push(item);
      notify();
    },
    release() {
      active -= 1;
      notify();
    },
    close() {
      closed = true;
      notify();
    },
    async take() {
      for (;;) {
        if (items.length) {
          active += 1;
          return items.shift();
        }
        // 没有待办、也没有在飞的任务 ⇒ 真的干完了；否则等别人派活。
        if (closed || active === 0) return null;
        await new Promise((resolve) => waiters.push(resolve));
      }
    },
  };
}

/**
 * 扫描网盘目录树。
 *
 * @param {object} client 夸克 API 客户端（需要 fileSort）
 * @param {object} [opts]
 *   root {string} 扫描根（网盘路径，默认 "/"）
 *   maxDepth {number} 相对根的最大深度（默认 12；根=0，直接子目录=1）
 *   maxFiles {number} 最多收多少个文件（默认 20000）
 *   concurrency {number} 并发列目录数（默认 4，上限 16）
 *   onProgress {function} 进度回调（它自己抛异常不影响扫描）
 * @returns {Promise<{files: object[], dirs: number, failed: number, failedDirs: string[],
 *   partial: boolean, truncated: boolean, depthCapped: boolean, pagedOut: boolean,
 *   badEntries: number, elapsedMs: number}>}
 */
async function scanTree(client, opts) {
  const o = opts || {};
  const startedAt = Date.now();
  const rootInput = o.root === undefined || o.root === null ? "/" : String(o.root);
  const maxDepth = clampInt(o.maxDepth, DEFAULT_MAX_DEPTH, 0, 64);
  const maxFiles = clampInt(o.maxFiles, DEFAULT_MAX_FILES, 1, 100000000);
  const concurrency = clampInt(o.concurrency, DEFAULT_CONCURRENCY, 1, MAX_CONCURRENCY);
  const onProgress = typeof o.onProgress === "function" ? o.onProgress : null;

  // 根定位：非 "/" 时要逐段下钻找到根目录的 fid；根不存在由 resolvePath 报 errno=6。
  const rootSegs = filesLib.pathSegments(rootInput);
  let rootFid = ROOT_FID;
  if (rootSegs.length) {
    const resolved = await filesLib.resolvePath(client, rootInput);
    if (!resolved.isDir) {
      const e = new Error("扫描根路径必须是目录：" + filesLib.joinPath(rootSegs));
      e.errno = 2;
      throw e;
    }
    rootFid = resolved.fid;
  }
  const rootPath = filesLib.joinPath(rootSegs);

  const files = [];
  const failedDirs = [];
  let dirs = 0;
  let failed = 0;
  let badEntries = 0;
  let depthCapped = false;
  let pagedOut = false;
  let truncated = false;

  const queue = createQueue();

  async function listDir(task) {
    let listing;
    try {
      listing = await filesLib.listByFid(client, task.fid, { pageSize: PAGE_SIZE });
    } catch (err) {
      // 单个目录失败**不中断**整体扫描：
      // 但必须记下来（failedDirs），否则调用方会把"少扫了"当成"扫全了"。
      failed += 1;
      failedDirs.push(task.path);
      report(task.path);
      return;
    }
    const entries = listing && Array.isArray(listing.entries) ? listing.entries : [];
    const total = listing ? listing.total : null;
    if (typeof total === "number" && Number.isFinite(total) && total > entries.length) {
      // 接口给的总数比实际拿到的条目多 ⇒ 翻页没拿全（撞到翻页上限，或有条目被丢弃）。
      pagedOut = true;
    }
    for (const e of entries) {
      if (!e || typeof e !== "object") {
        badEntries += 1;
        continue;
      }
      const name = String(e.name || "");
      const fid = e.fid === undefined || e.fid === null ? "" : String(e.fid);
      if (!name || !fid || fid === "undefined" || fid === "null") {
        // 缺名字或缺 fid ⇒ 这条定位不了、入不了库，算畸形条目。
        badEntries += 1;
        continue;
      }
      const childPath = task.path === "/" ? "/" + name : task.path + "/" + name;
      if (e.dir) {
        dirs += 1;
        if (task.depth + 1 > maxDepth) {
          depthCapped = true;
          continue;
        }
        queue.push({ fid: fid, path: childPath, depth: task.depth + 1 });
      } else {
        if (files.length >= maxFiles) {
          truncated = true;
          queue.close();
          return;
        }
        files.push({
          path: childPath,
          name: name,
          size: typeof e.size === "number" && Number.isFinite(e.size) ? e.size : null,
          mtime: mtimeOf(e.updatedAt),
          fid: fid,
          ext: extOf(name),
          dir: false,
        });
      }
    }
    report(task.path);
  }

  function report(path) {
    if (!onProgress) return;
    try {
      onProgress({
        phase: "scan",
        path: path,
        files: files.length,
        dirs: dirs,
        failed: failed,
      });
    } catch (err) {
      // 进度回调是"给人看的"，它自己挂了不该影响扫描结果。
    }
  }

  async function worker() {
    for (;;) {
      const task = await queue.take();
      if (!task) return;
      try {
        await listDir(task);
      } finally {
        queue.release();
      }
    }
  }

  queue.push({ fid: rootFid, path: rootPath, depth: 0 });
  const workers = [];
  for (let i = 0; i < concurrency; i += 1) {
    workers.push(worker());
  }
  await Promise.all(workers);

  // 并发下到达顺序不确定 ⇒ 排序后输出，让调用方拿到**稳定**的结果。
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return {
    files: files,
    dirs: dirs,
    failed: failed,
    failedDirs: failedDirs,
    partial: depthCapped || pagedOut || truncated || failedDirs.length > 0 || badEntries > 0,
    truncated: truncated,
    depthCapped: depthCapped,
    pagedOut: pagedOut,
    badEntries: badEntries,
    elapsedMs: Date.now() - startedAt,
  };
}

/**
 * 把可选整数参数夹到 [min,max]，非数字用默认值。
 * @param {*} v
 * @param {number} def
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clampInt(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

module.exports = { scanTree, extOf };
