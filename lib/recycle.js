// lib/recycle.js — 回收站（**只读**）
//
// 端点依据：**真实账号实测**（2026-12-04）——
//   GET /1/clouddrive/file/recycle/list?_page=&_size=
//   → data{ list[], total, deep_recycle_stat{ deep_recycle_count } }
//   证据：docs/evidence/2026-12-04T03-00-00Z_write_endpoints.txt
//
// ⚠️ **只做 list，不做清空/还原**：
//   bundle 里检索不到回收站的**清空**或**还原**端点（只有列表），
//   且删除接口 `file/delete` 的语义是"移入回收站"而不是"从回收站删除"。
//   ⇒ 提供 clear/restore 就是**假实现** —— 本 CLI 明确登记为不支持（errno=16）。

"use strict";

/**
 * 列回收站。
 *
 * @param {object} client
 * @param {object} opts { page, size }
 * @returns {Promise<object>} { items[], count, total, page, deepRecycleCount }
 */
async function listRecycle(client, opts = {}) {
  const page = Number(opts.page) > 0 ? Number(opts.page) : 1;
  const size = Number(opts.size) > 0 ? Number(opts.size) : 50;
  const data = await client.recycleList({ page, size });
  const items = (data.list || []).map((it, i) => ({
    index: (page - 1) * size + i + 1,
    recordId: String(it.record_id || ""),
    name: String(it.file_name || ""),
    fid: String(it.fid || ""),
    type: it.file_type === 1 ? "file" : "dir",
    size: Number.isFinite(Number(it.size)) ? Number(it.size) : null,
    status: it.status === undefined ? null : Number(it.status),
    createdAt: it.created_at ? new Date(Number(it.created_at)).toISOString() : null,
    // 距离"进回收站"的时间（前端用 move_recycle_at）
    movedToRecycleAt: it.move_recycle_at ? new Date(Number(it.move_recycle_at)).toISOString() : null,
    // 深回收（彻底清除）的到期时间
    purgeAt: it.move_deep_recycle_at ? new Date(Number(it.move_deep_recycle_at)).toISOString() : null,
    pdirFid: it.pdir_fid === undefined ? null : String(it.pdir_fid),
  }));
  return {
    items,
    count: items.length,
    total: Number.isFinite(Number(data.total)) ? Number(data.total) : items.length,
    page,
    deepRecycleCount: Number(data.deepRecycle) || 0,
  };
}

/**
 * 回收站清空/还原 —— **不支持**（端点不存在）。
 *
 * 为什么要显式登记而不是留空：调用方（Agent）需要能判定"这条路走不通"，
 * 而不是拿到一个空结果以为"回收站本来就是空的"。
 *
 * @throws {Error} errno=16
 */
function assertNotSupported(action) {
  const e = new Error(
    "回收站" + action + "在本 CLI 不支持（errno=16）：夸克 Web 端没有公开的" +
      "回收站清空/还原接口（bundle 里检索不到，只有列表端点 file/recycle/list）。" +
      "如需彻底清除，请在夸克网盘客户端操作。"
  );
  e.errno = 16;
  e.reason = "unsupported-recycle-mutation";
  throw e;
}

module.exports = { listRecycle, assertNotSupported };
