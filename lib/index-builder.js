// lib/index-builder.js — 从网盘构建/清理**文件名级**索引
//
// 是什么：两件事 ——
//   buildIndex()  扫描网盘，把文件名与元数据写进索引库（增量，只写变化过的条目）；
//   pruneIndex()   扫描网盘，把索引里"网盘上已经不存在"的条目删掉。
//
// ⚠️ 零正文流量：遍历只用 file/sort 列表接口，**从不下载文件内容**。
//   索引表里只有 path/name/size/mtime/ext/fid，没有"内容"列，
//   所以提取码、分享 token 这类凭据级东西不可能落盘。
//
// 为什么三种状态必须分开（"失败不得被包装成成功"）：
//   complete  扫全了 ⇒ 写 index_state=complete 并**刷新** indexed_at；
//   partial   只扫到一部分 ⇒ 写 index_state=partial 与 index_partial_at，
//             但**不刷新** indexed_at（"这份索引有多旧"仍按上次完整构建算）；
//   failed    一个目录都没扫成 ⇒ **绝不刷新 indexed_at、也不写 meta 标记**，
//             直接返回 status:"failed"。
//             ⚠️ 少了这条，一次网络故障就会把"749 小时没更新的老索引"
//               刷新成"0 小时前刚更新"，新鲜度判定直接被骗过去。
//
// 为什么清理时扫描不完整就**一律不删**：
//   "没扫到" ≠ "已被删除"。扫描只覆盖了一半网盘时，
//   把没扫到的文件当成已删除并删掉索引条目 = 用户文件凭空消失（只是索引消失）。
//   所以 partial 时保留原样，并把"本应删除但无法判定"的条目原样留在索引里。

"use strict";

const fs = require("fs");

const filesLib = require("./files");
const scanLib = require("./scan");
const store = require("./index-store");

/** 返回给调用方看的前 N 条路径（全部返回太长，Agent 读不动）。 */
const SAMPLE_LIMIT = 50;

/**
 * 规范化目录前缀：补前导 "/"、去尾 "/"（根 "/" 表示不限）。
 * @param {string} p
 * @returns {string}
 */
function normalizePrefix(p) {
  if (p === undefined || p === null) return "";
  const s = String(p).trim();
  if (!s || s === "/") return "";
  return filesLib.joinPath(filesLib.pathSegments(s));
}

/**
 * 路径是否落在某个前缀下（**必须落在路径分段边界上**）：
 *   "/med" 不应命中 "/medical/x"。
 * @param {string} p
 * @param {string} prefix
 * @returns {boolean}
 */
function underPrefix(p, prefix) {
  if (!prefix) return true;
  const s = String(p === undefined || p === null ? "" : p);
  return s === prefix || s.startsWith(prefix + "/");
}

/**
 * 构建/更新索引。
 *
 * @param {object} client 夸克 API 客户端
 * @param {object} [opts]
 *   root {string} 扫描根（默认 "/"）
 *   dbPath {string} 索引库路径（默认 <configDir>/index/<profile>.db）
 *   profile {string} 指定 profile（仅用于算默认路径）
 *   maxDepth {number} maxFiles {number} concurrency {number}
 *   incremental {boolean} 默认 true：没变的条目跳过不重写
 *   onProgress {function}
 * @returns {Promise<object>}
 */
async function buildIndex(client, opts) {
  const o = opts || {};
  const startedAt = Date.now();
  const rootInput = o.root === undefined || o.root === null ? "/" : String(o.root);
  const dbPath = o.dbPath ? String(o.dbPath) : store.defaultIndexPath(o.profile);
  const incremental = o.incremental !== false;

  const scan = await scanLib.scanTree(client, {
    root: rootInput,
    maxDepth: o.maxDepth,
    maxFiles: o.maxFiles,
    concurrency: o.concurrency,
    onProgress: o.onProgress,
  });

  const handle = store.openIndex(dbPath);
  let indexed = 0;
  let skipped = 0;
  let failed = 0;
  let considered = 0;
  let dbBytes = 0;

  try {
    for (const f of scan.files) {
      considered += 1;
      const item = {
        path: f.path,
        name: f.name,
        dir: false,
        size: f.size,
        mtime: f.mtime,
        ext: f.ext,
        fid: f.fid,
      };
      if (incremental) {
        let need = true;
        try {
          need = store.needsReindex(handle, item);
        } catch (e) {
          need = true; // 判不出来就当要重建（保守）
        }
        if (!need) {
          skipped += 1;
          continue;
        }
      }
      try {
        store.upsertFile(handle, item);
        indexed += 1;
      } catch (e) {
        // 单条写库失败不中断整轮，但要计数（写库失败也是"不完整"）。
        failed += 1;
      }
    }

    // 三个状态：failed（什么都没扫成）/ partial（扫到一部分）/ complete（扫全了）。
    // allFailed 的口径是"**每个目录都扫失败**" ⇒ 根目录都没列出来（dirs=0）
    // ⇒ 本次任何东西都没索引。若根列出来了、只是下面某几个目录失败，
    //    那属于 partial（partial 更诚实：明确告诉调用方"只覆盖了一部分"）。
    const allFailed = scan.failed > 0 && scan.dirs === 0 && considered === 0 && indexed === 0;
    // 两种"不完整"要分开记，但**对外都是 partial**（这次不是整库的完整产物）：
    //   scanIncomplete —— 扫描本身不完整（目录列举失败/分页截断/深度封顶/条目异常）；
    //   scoped        —— 扫描本身完整，但**只覆盖了 root 之下的一部分**（root !== "/"）。
    //
    // ⚠️ scoped 也必须报 partial（2026-12-04 第 3 批核验 P2-1）：
    //   此前 scoped 构建对外报 status:"complete"，调用方会以为**整库**都刷新过了 ——
    //   而未被重扫的条目仍停留在上次全量构建的时刻。这与"全失败刷新鲜度"是同一类假绿灯。
    const scanIncomplete = !allFailed && (scan.partial || failed > 0);
    const now = Date.now();

    // ⚠️⚠️ **scoped 构建（root !== "/"）不得刷新全局新鲜度时钟**（2026-12-04 第 3 批核验 P2-1）。
    //
    // 这是**又一处假绿灯**，与本文件头批评的"749 小时老索引被刷成 0 小时"同类，
    // 只是触发条件从"全失败"变成"子目录构建"：
    //   `index build /音乐` 只扫了 /音乐，却把**整库**标成 complete + fresh ⇒
    //   核验方实测：一次只扫 1 个子目录的 scoped build 把 meta.indexed_at
    //   从 1795660988196 刷成 1796352188203、state=complete、fresh=true、ageHours=0，
    //   而 /音乐 之外的条目（/root.txt 等）**根本没重扫**；
    //   在真实库上试：一次 3 文件的 scoped build 把 1908 行老索引的 indexed_at 全刷成"现在"。
    //
    // ⇒ **只有全量扫描（root === "/"）才有资格刷新 indexed_at**。
    //   scoped 构建走 partial 语义（"只更新了一部分"），并另设标记说明本次更新了哪些范围。
    const isFullScan = rootInput === "/" || normalizePrefix(rootInput) === "";
    const scoped = !isFullScan;
    const partial = scanIncomplete || scoped;
    const status = allFailed ? "failed" : partial ? "partial" : "complete";

    if (allFailed) {
      // 一个目录都没扫成 ⇒ **什么都不写**：不刷新 indexed_at，也不写任何 meta 标记。
      // 理由见文件头：否则一次网络故障会把老索引"刷新"成新的。
    } else if (scanIncomplete) {
      store.writeMeta(handle, store.META_INDEX_STATE, store.INDEX_STATE_PARTIAL);
      store.writeMeta(handle, store.META_INDEX_PARTIAL_AT, String(now));
      // ⚠️ 刻意**不**写 indexed_at：这份索引有多旧，仍按上次完整构建算。
      if (scoped) {
        store.writeMeta(handle, store.META_SCOPED_ROOT, normalizePrefix(rootInput));
        store.writeMeta(handle, store.META_SCOPED_AT, String(now));
      }
    } else if (scoped) {
      // scoped 构建：**只更新了 root 之下的一部分** ⇒ 整库的新鲜度**不能**按"现在"算。
      //
      // 口径：index_state 记 partial（整库**不是**这次构建的完整产物），
      // 但另设 META_SCOPED_ROOT / META_SCOPED_AT 记录"本次更新了哪个范围、什么时候"。
      // indexHealth 会据此把 state 报成 partial，并在降级说明里讲清"哪些是新的、哪些是旧的"。
      store.writeMeta(handle, store.META_INDEX_STATE, store.INDEX_STATE_PARTIAL);
      store.writeMeta(handle, store.META_INDEX_PARTIAL_AT, String(now));
      store.writeMeta(handle, store.META_SCOPED_ROOT, normalizePrefix(rootInput));
      store.writeMeta(handle, store.META_SCOPED_AT, String(now));
      // ⚠️ **不写** indexed_at：未被重扫的条目仍停留在上次全量构建的时刻。
    } else {
      store.writeMeta(handle, store.META_INDEX_STATE, store.INDEX_STATE_COMPLETE);
      store.writeMeta(handle, store.META_INDEXED_AT, String(now));
      // 全量构建 ⇒ 之前任何 scoped 痕迹都不再成立（整库都被重扫了）。
      store.writeMeta(handle, store.META_SCOPED_ROOT, "");
      store.writeMeta(handle, store.META_SCOPED_AT, "");
      if (store.readMetaNumber(handle, store.META_BUILT_AT) === null) {
        store.writeMeta(handle, store.META_BUILT_AT, String(now));
      }
    }

    // 把 WAL 落回主库文件：否则 dbBytes 只看到空壳大小。
    try {
      handle.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch (e) {
      // 内存库或不支持 checkpoint 时忽略。
    }
    dbBytes = store.status(handle).dbBytes;

    return {
      root: filesLib.joinPath(filesLib.pathSegments(rootInput)),
      scannedFiles: scan.files.length,
      scannedDirs: scan.dirs,
      failedDirs: scan.failed,
      considered: considered,
      indexed: indexed,
      skipped: skipped,
      failed: failed,
      indexPath: handle.path,
      dbBytes: dbBytes,
      elapsedMs: Date.now() - startedAt,
      status: status,
      partial: partial,
      allFailed: allFailed,
      // scoped 构建（root !== "/"）⇒ 只更新了一部分，**没有**刷新整库新鲜度时钟。
      // 调用方要能一眼看出"这次不是全量"，否则会把局部更新当成整库已刷新。
      scoped: scoped,
      scopedRoot: scoped ? normalizePrefix(rootInput) : null,
      // 扫描本身是否不完整（与 scoped 分开：前者是"没扫全"，后者是"只扫了一部分"）
      scanIncomplete: scanIncomplete,
      failedDirPaths: scan.failedDirs.slice(0, SAMPLE_LIMIT),
      truncated: scan.truncated,
    };
  } finally {
    handle.close();
  }
}

/**
 * 清理索引里"网盘上已经不存在"的条目。
 *
 * @param {object} client 夸克 API 客户端
 * @param {object} [opts]
 *   root {string} 扫描根（默认 "/"）
 *   dbPath {string} indexPath {string} profile {string}
 *   maxDepth {number} maxFiles {number} concurrency {number}
 * @returns {Promise<{removed: number, paths: string[], indexPath: string, partial: boolean,
 *   skipped: number, skippedSample: string[], reason: string}>}
 */
async function pruneIndex(client, opts) {
  const o = opts || {};
  const rootInput = o.root === undefined || o.root === null ? "/" : String(o.root);
  const dbPath = o.dbPath ? String(o.dbPath) : store.defaultIndexPath(o.profile);

  if (!fs.existsSync(dbPath)) {
    return {
      removed: 0,
      paths: [],
      indexPath: dbPath,
      partial: false,
      skipped: 0,
      skippedSample: [],
      reason: "索引库还不存在，无需清理。",
    };
  }

  const scan = await scanLib.scanTree(client, {
    root: rootInput,
    maxDepth: o.maxDepth,
    maxFiles: o.maxFiles,
    concurrency: o.concurrency,
    onProgress: o.onProgress,
  });

  const handle = store.openIndex(dbPath);
  try {
    const live = new Set();
    for (const f of scan.files) live.add(f.path);
    const prefix = normalizePrefix(rootInput);
    const rows = store.listFiles(handle, { noLimit: true });
    const missing = rows.filter((row) => underPrefix(row.path, prefix) && !live.has(row.path));

    if (scan.partial) {
      // 扫描不完整 ⇒ "没扫到" ≠ "已删除" ⇒ 一律不删。
      return {
        removed: 0,
        paths: [],
        indexPath: handle.path,
        partial: true,
        skipped: missing.length,
        skippedSample: missing.slice(0, SAMPLE_LIMIT).map((row) => row.path),
        reason:
          "本次扫描不完整（有目录列举失败、翻页截断或深度封顶），" +
          "无法判定哪些文件已被删除；已跳过全部删除，索引保持原样。",
      };
    }

    let removed = 0;
    const paths = [];
    for (const row of missing) {
      if (store.removeFile(handle, row.path)) {
        removed += 1;
        if (paths.length < SAMPLE_LIMIT) paths.push(row.path);
      }
    }
    return {
      removed: removed,
      paths: paths,
      indexPath: handle.path,
      partial: false,
      skipped: 0,
      skippedSample: [],
      reason: removed
        ? "已清理 " + removed + " 条网盘上已不存在的条目。"
        : "索引与网盘一致，无需清理。",
    };
  } finally {
    handle.close();
  }
}

module.exports = { buildIndex, pruneIndex };
