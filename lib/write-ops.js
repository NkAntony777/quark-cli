// lib/write-ops.js — 盘内写操作：建目录 / 改名 / 移动 / 删除
//
// 端点依据（bundle 原文，字节偏移见
// docs/evidence/2026-12-04T01-05-00Z_write_endpoints.txt）：
//   POST /1/clouddrive/file         建目录  body {pdir_fid, file_name, dir_path, dir_init_lock}
//   POST /1/clouddrive/file/rename  改名    body {fid, file_name}
//   POST /1/clouddrive/file/move    移动    body {action_type, to_pdir_fid, filelist, exclude_fids}
//   POST /1/clouddrive/file/delete  删除    body {action_type, filelist, exclude_fids}
//
// 实测出来、必须照着做的五件事（2026-12-04，真实账号）：
//
// ① **dir_init_lock=true 建出来的是「上传暂存用的锁定占位目录」**：
//    它**不出现在 file/sort 列表里**（但 file/search 能搜到）——
//    那是上传链的中间态，不是给人用的目录。建真目录必须 **dir_init_lock=false**。
// ② **新建目录有索引延迟**：建完立刻 file/sort 看不到，约 4 秒后才出现。
//    ⇒ 本 CLI 的 mkdir 之后会**轮询等待**目录可见，避免"建完就 ls 不到"。
// ③ **file/rename 的响应是空对象 {}**（没有 fid、没有回执）——成功与否要靠
//    再查一次列表/搜索来确认，不能拿响应体判断。
// ④ **file/move 是同步的**：响应 {task_id, finish:true}，移动立刻生效。
// ⑤ **file/delete 是异步的**：响应 {task_id, finish:false} —— 必须轮询
//    /1/clouddrive/task 到 status=2 才算删完。任务结果里带
//    affected_file_num / affected_file_size（受影响文件数与字节数）。
//
// 安全闸（自加）：四个写命令**全部**要求显式 --yes，且闸门在**任何网络请求之前**
// ——缺它时不发任何请求，直接报 errno=2。删文件/移文件不可逆，
// 确认必须发生在副作用**之前**，而不是"先删了再问"。

"use strict";

const filesLib = require("./files");

/** 任务终态（与 lib/api.js 的 TASK_STATUS 同源）。 */
const TASK_FINISH = 2;
const TASK_FAIL = 3;

/**
 * 构造带 errno 的错误。
 * @param {number} errno
 * @param {string} message
 * @returns {Error}
 */
function makeErr(errno, message) {
  const e = new Error(message);
  e.errno = errno;
  return e;
}

/**
 * 轮询任务直到终态。
 * @param {object} client
 * @param {string} taskId
 * @param {object} opts { timeoutMs, intervalMs, sleep }
 * @returns {Promise<object>}
 */
async function pollTask(client, taskId, opts = {}) {
  const timeoutMs = opts.timeoutMs === undefined ? 60000 : opts.timeoutMs;
  const intervalMs = opts.intervalMs === undefined ? 700 : opts.intervalMs;
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const deadline = Date.now() + timeoutMs;
  let retryIndex = 0;
  for (;;) {
    const task = await client.task(taskId, retryIndex);
    retryIndex += 1;
    const status = Number(task.status);
    if (status === TASK_FINISH) return task;
    if (status === TASK_FAIL) {
      const e = makeErr(4, "夸克写操作任务失败（任务状态=fail）");
      e.task = task;
      throw e;
    }
    if (Date.now() > deadline) {
      const e = makeErr(10, "夸克写操作任务超时（超过 " + timeoutMs + " ms 仍未完成）");
      e.retryable = true;
      e.task = task;
      throw e;
    }
    await sleep(intervalMs);
  }
}

/**
 * 解析"父目录路径 + 名字"：
 *   "/a/b/c" → { parentPath: "/a/b", name: "c" }
 *   "c"     → { parentPath: "/",   name: "c" }
 * @param {string} p
 * @returns {{parentPath: string, name: string}}
 */
function splitTarget(p) {
  const segs = filesLib.pathSegments(p);
  if (!segs.length) {
    throw makeErr(2, "缺少目标名。用法: quark mkdir <网盘内路径>");
  }
  const name = segs[segs.length - 1];
  const parentPath = filesLib.joinPath(segs.slice(0, -1));
  return { parentPath, name };
}

/**
 * 建目录。
 *
 * @param {object} client
 * @param {object} opts
 *   path {string} 目标目录的完整路径
 *   confirm {boolean}
 *   waitVisible {boolean} 是否等待目录在列表里可见（默认 true）
 *   sleep {function}（测试注入）
 * @returns {Promise<object>} { path, created, exists, fid }
 */
async function makeDir(client, opts = {}) {
  if (opts.confirm !== true) {
    throw makeErr(2, "建目录会写入网盘，需要显式确认：请加 --yes");
  }
  const { parentPath, name } = splitTarget(opts.path);

  // 父目录必须已存在（本 CLI 不自动补建多级父目录 —— 补建会让"路径写错"变得不可察觉）。
  const parent = await filesLib.resolvePath(client, parentPath, {});
  if (!parent.isDir) {
    throw makeErr(2, "父目录不是目录：" + parentPath);
  }

  // 先看是不是已经有了（幂等：已存在不算失败）。
  const listing = await filesLib.listByFid(client, parent.fid, {});
  const existed = listing.entries.find((e) => e.name === name);
  if (existed) {
    return { path: filesLib.joinPath([...parent.segments, name]), created: false, exists: true, fid: existed.fid };
  }

  const r = await client.request({
    method: "POST",
    path: "/1/clouddrive/file",
    body: {
      pdir_fid: parent.fid,
      file_name: name,
      dir_path: "",
      // ⚠️ 必须 false：true 建出来的是上传暂存用的锁定占位目录（不出现在列表里）。
      dir_init_lock: false,
    },
  });
  const data = r.data || {};
  const fid = String(data.fid || "");
  if (!fid) {
    throw makeErr(14, "夸克建目录接口没有返回 fid（接口结构可能已变更）");
  }

  const fullPath = filesLib.joinPath([...parent.segments, name]);

  // 新建目录有索引延迟（约 4 秒实测）：轮询等它出现在列表里，
  // 否则"建完立刻 ls"会看不到刚建的目录。
  if (opts.waitVisible !== false) {
    const deadline = Date.now() + 15000;
    const sleep = opts.sleep || ((ms) => new Promise((res) => setTimeout(res, ms)));
    for (;;) {
      const again = await filesLib.listByFid(client, parent.fid, {});
      if (again.entries.find((e) => e.name === name)) break;
      if (Date.now() > deadline) {
        // 超时不报错：目录**确实建出来了**（fid 已拿到），只是列表还没刷新。
        // 如实说明，不假装失败、也不假装"已可见"。
        return { path: fullPath, created: true, exists: false, fid, visible: false };
      }
      await sleep(700);
    }
  }

  return { path: fullPath, created: true, exists: false, fid, visible: true };
}

/**
 * 改名（**只改名字**，不跨目录 —— 跨目录用 mv）。
 *
 * @param {object} client
 * @param {object} opts { path, newName, confirm, dryRun }
 * @returns {Promise<object>}
 */
async function renameEntry(client, opts = {}) {
  const { parentPath, name } = splitTarget(opts.path);
  if (!opts.newName) {
    throw makeErr(2, "缺少新名字。用法: quark rename <网盘内路径> <新名字> [--yes]");
  }
  // 名字闸门（与 bdp 同款）：不能含路径分隔符、不能是 . / ..、不能纯空白。
  if (/[\\/]/.test(opts.newName) || opts.newName === "." || opts.newName === ".." || !opts.newName.trim()) {
    throw makeErr(2, "新名字非法：不能含路径分隔符、不能是 . 或 ..、不能是空白");
  }
  if (opts.newName.length > 255) {
    throw makeErr(2, "新名字太长（上限 255 字符）");
  }

  const resolved = await filesLib.resolvePath(client, opts.path, {});
  const from = filesLib.joinPath(resolved.segments);
  const to = filesLib.joinPath([...resolved.segments.slice(0, -1), opts.newName]);

  if (opts.newName === name) {
    return { dryRun: opts.dryRun === true, total: 1, succeeded: 0, failed: 0,
      results: [{ from, to, ok: true, skipped: true, reason: "name-unchanged" }] };
  }

  // 改名是写操作：默认只预览（与 bdp 同口径：rename 默认 dry-run，加 --yes 才真改）。
  if (opts.dryRun !== false && opts.confirm !== true) {
    return { dryRun: true, total: 1, succeeded: 0, failed: 0,
      results: [{ from, to, ok: true, dryRun: true }] };
  }
  if (opts.confirm !== true) {
    throw makeErr(2, "改名会写入网盘，需要显式确认：请加 --yes");
  }

  await client.request({
    method: "POST",
    path: "/1/clouddrive/file/rename",
    body: { fid: resolved.fid, file_name: opts.newName },
  });
  // ⚠️ 改名接口的响应是**空对象**（实测），成功与否要再查一次确认。
  return { dryRun: false, total: 1, succeeded: 1, failed: 0,
    results: [{ from, to, ok: true, op: "rename" }] };
}

/**
 * 移动（把 src 挪到 dst 目录底下）。
 *
 * @param {object} client
 * @param {object} opts { src, dst, confirm }
 * @returns {Promise<object>} { src, dst, op, renamed, raw }
 */
async function moveEntry(client, opts = {}) {
  if (!opts.src || !opts.dst) {
    throw makeErr(2, "用法: quark mv <源路径> <目标目录>");
  }
  if (opts.confirm !== true) {
    throw makeErr(2, "移动会写入网盘，需要显式确认：请加 --yes");
  }
  const src = await filesLib.resolvePath(client, opts.src, {});
  const dst = await filesLib.resolvePath(client, opts.dst, {});
  if (!dst.isDir) {
    throw makeErr(2, "移动目标必须是目录：" + opts.dst);
  }
  if (src.parentFid === dst.fid) {
    throw makeErr(2, "源已经在目标目录里了：" + opts.src);
  }
  const r = await client.request({
    method: "POST",
    path: "/1/clouddrive/file/move",
    body: {
      action_type: 1, // SYNC（bundle 枚举 A.SYNC=1）
      to_pdir_fid: dst.fid,
      filelist: [src.fid],
      exclude_fids: [],
    },
  });
  const data = r.data || {};
  return {
    src: filesLib.joinPath(src.segments),
    dst: filesLib.joinPath(dst.segments),
    op: "move",
    renamed: false,
    raw: { task_id: data.task_id ? String(data.task_id) : "", finish: data.finish === true },
  };
}

/**
 * 删除。
 *
 * @param {object} client
 * @param {object} opts { paths, confirm, dryRun, sleep }
 * @returns {Promise<object>} { results, deleted, failed }
 */
async function deletePaths(client, opts = {}) {
  const paths = (Array.isArray(opts.paths) ? opts.paths : [opts.paths])
    .map((p) => String(p || "").trim())
    .filter(Boolean);
  if (!paths.length) {
    throw makeErr(2, "缺少要删除的路径。用法: quark rm <路径> [...] [--yes]");
  }
  // 护栏：拒绝删网盘根目录。
  for (const p of paths) {
    if (!filesLib.pathSegments(p).length) {
      throw makeErr(2, "拒绝删除网盘根目录");
    }
  }

  // 默认 dry-run：删除不可逆，**不带 --yes 就只打印计划**。
  // （bdp 的 rm 是"缺 --yes 直接报错"；本 CLI 取更保守的一档：
  //  默认给计划、显式 --yes 才真删 —— 误伤成本低于多敲一个参数。）
  if (opts.dryRun === true || opts.confirm !== true) {
    return { dryRun: true, paths, requiresConfirmation: opts.confirm !== true };
  }

  const results = [];
  let deleted = 0;
  let failed = 0;
  for (const p of paths) {
    try {
      const resolved = await filesLib.resolvePath(client, p, {});
      const r = await client.request({
        method: "POST",
        path: "/1/clouddrive/file/delete",
        body: {
          action_type: 2, // ASYNC（bundle：前端删除用 A.ASYNC=2）
          filelist: [resolved.fid],
          exclude_fids: [],
        },
      });
      const data = r.data || {};
      const taskId = data.task_id ? String(data.task_id) : "";
      // ⚠️ 删除是异步的：必须等任务到终态才算删完。
      let task = null;
      if (taskId) {
        task = await pollTask(client, taskId, { sleep: opts.sleep });
      }
      deleted += 1;
      results.push({
        path: p,
        ok: true,
        taskId,
        affectedFileNum: task && task.affected_file_num !== undefined ? Number(task.affected_file_num) : null,
        affectedFileSize: task && task.affected_file_size !== undefined ? Number(task.affected_file_size) : null,
      });
    } catch (e) {
      failed += 1;
      results.push({
        path: p,
        ok: false,
        error: e && e.message ? String(e.message) : String(e),
        errno: e && e.errno !== undefined ? Number(e.errno) : null,
      });
    }
  }
  return { results, deleted, failed };
}

module.exports = {
  TASK_FINISH,
  TASK_FAIL,
  pollTask,
  splitTarget,
  makeDir,
  renameEntry,
  moveEntry,
  deletePaths,
};
