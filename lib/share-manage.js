// lib/share-manage.js — 分享管理：建分享 / 列我的分享 / 取消分享
//
// 端点依据（**全部来自夸克 Web 端 4.6.9 前端 bundle 的真实调用代码**，
// 字节偏移见 docs/evidence/2026-12-04T*-share_endpoints.txt）：
//   POST /1/clouddrive/share              建分享
//   GET  /1/clouddrive/share/mypage/detail 列我的分享
//   POST /1/clouddrive/share/delete       取消分享（body: { share_ids: [...] }）
//
// 实测出来、容易踩的三个坑（2026-12-04，真实账号）：
//
// ① **建分享是异步任务**：POST /share 的响应不是分享对象，而是
//    { task_id, task_sync, task_resp: { status, code, data: { share_id, ... } } }。
//    分享链接（share_url）**不在**响应里 —— 要拿 share_id 去 mypage/detail 回查。
//
// ② **服务端会用自己的文件名覆盖 body 里的 title**：传 title="quark-cli 探测"
//    之后列表里显示的仍是文件名。所以本 CLI 的 title 取被分享文件的真实文件名，
//    不给用户一个"能设但设不动"的选项。
//
// ③ **带码分享的提取码由使用者自备**：前端是本地生成 4 位码再放进 body.passcode
//    （url_type=2=private 时才带）。本 CLI 不生成、也不回显提取码：
//    给了 --pwd 就是带码分享，不给就是公开分享。

"use strict";

const filesLib = require("./files");

/** expired_type 枚举（bundle 原样照搬：forever=1 / oneDay=2 / sevenDay=3 / thirtyDay=4）。 */
const EXPIRED_TYPE = { forever: 1, oneDay: 2, sevenDay: 3, thirtyDay: 4 };

/** 天数 → expired_type。0 表示永久。 */
const EXPIRED_BY_DAYS = { 0: 1, 1: 2, 7: 3, 30: 4 };

/** expired_type → 中文文案（bundle 的分享结果弹窗同款口径）。 */
const EXPIRED_LABEL = {
  1: "永久有效",
  2: "1天后失效",
  3: "7天后失效",
  4: "30天后失效",
};

/** url_type 枚举（bundle：public=1 / private=2）。 */
const URL_TYPE = { public: 1, private: 2 };

/** 分享提取码的字符集与长度（与 transfer 的提取码同款限制）。 */
const PWD_PATTERN = /^[A-Za-z0-9]{4}$/;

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
 * 取列表页的原始条目（内部用）。
 * @param {object} client
 * @param {object} opts { page, size }
 * @returns {Promise<{items: object[], total: number|null}>}
 */
async function fetchShareItems(client, opts = {}) {
  const page = Number(opts.page) > 0 ? Number(opts.page) : 1;
  const size = Number(opts.size) > 0 ? Number(opts.size) : 50;
  const r = await client.request({
    method: "GET",
    path: "/1/clouddrive/share/mypage/detail",
    query: {
      _page: page,
      _size: size,
      _order_field: "created_at",
      _order_type: "desc",
      _fetch_total: 1,
      _fetch_notify_follow: 1,
      _filter: "all",
      _share_type: "0,1",
    },
  });
  const data = r.data || {};
  const items = Array.isArray(data.list) ? data.list : [];
  const raw = r.raw || {};
  const meta = raw.metadata || {};
  const total = Number.isFinite(Number(meta._total)) ? Number(meta._total) : null;
  return { items, total };
}

/**
 * 把列表条目规整成 CLI 的输出形状。
 *
 * 纪律：**不回显提取码**（只给 hasPasscode 布尔），也**不带 stoken**。
 * @param {object} item
 * @param {number} index
 * @returns {object}
 */
function normalizeShare(item, index) {
  const src = item || {};
  const expiredType = Number(src.expired_type);
  return {
    index,
    shareId: String(src.share_id || ""),
    link: String(src.share_url || ""),
    title: String(src.title || ""),
    urlType: Number(src.url_type) === URL_TYPE.private ? "private" : "public",
    hasPasscode: Boolean(src.passcode),
    expiredType: Number.isFinite(expiredType) ? expiredType : null,
    expiredLabel: EXPIRED_LABEL[expiredType] || "",
    expiredAt: src.expired_at ? new Date(Number(src.expired_at)).toISOString() : null,
    createdAt: src.created_at ? new Date(Number(src.created_at)).toISOString() : null,
    fileCount: Number.isFinite(Number(src.file_num)) ? Number(src.file_num) : null,
    size: Number.isFinite(Number(src.size)) ? Number(src.size) : null,
    status: Number(src.status),
    auditStatus: Number(src.audit_status),
    visitCount: Number(src.visit_user_count) || 0,
    saveCount: Number(src.save_pv) || 0,
    downloadCount: Number(src.download_pv) || 0,
  };
}

/**
 * 列我的分享。
 * @param {object} client
 * @param {object} opts { page, size }
 * @returns {Promise<object>}
 */
async function listShares(client, opts = {}) {
  const page = Number(opts.page) > 0 ? Number(opts.page) : 1;
  const size = Number(opts.size) > 0 ? Number(opts.size) : 50;
  const { items, total } = await fetchShareItems(client, { page, size });
  const shares = items.map((it, i) => normalizeShare(it, (page - 1) * size + i + 1));
  return {
    shares,
    count: shares.length,
    total: total === null ? shares.length : total,
    page,
    hasMore: total === null ? false : page * size < total,
    source: "quark-web-api",
  };
}

/**
 * 建分享。
 *
 * @param {object} client
 * @param {object} opts
 *   path {string} 网盘内路径（文件或目录）
 *   passcode {string} 带码分享的提取码（可空 → 公开分享）
 *   expireDays {number} 0/1/7/30
 *   dryRun {boolean}
 *   confirm {boolean}
 *   sleep {function}（测试注入）
 * @returns {Promise<object>}
 */
async function createShare(client, opts = {}) {
  const pathArg = String(opts.path || "").trim();
  if (!pathArg) {
    throw makeErr(2, "缺少网盘内路径。用法: quark share set <path> [--pwd CODE] [--expire-days N] [--yes]");
  }

  const passcode = opts.passcode === undefined || opts.passcode === null ? "" : String(opts.passcode);
  if (passcode && !PWD_PATTERN.test(passcode)) {
    throw makeErr(
      2,
      "分享提取码必须是 4 位字母或数字（[A-Za-z0-9]{4}）：本 CLI 自加的限制，" +
        "用来避免空白/控制字符进入请求体。"
    );
  }

  const days = opts.expireDays === undefined || opts.expireDays === null ? 1 : Number(opts.expireDays);
  if (!Object.prototype.hasOwnProperty.call(EXPIRED_BY_DAYS, days)) {
    throw makeErr(2, "--expire-days 只支持 0（永久）、1、7、30");
  }
  const expiredType = EXPIRED_BY_DAYS[days];
  const urlType = passcode ? URL_TYPE.private : URL_TYPE.public;

  // 确认闸必须**在任何请求之前**：缺 --yes 时不该先发请求、
  // 更不该把"没确认"报成"路径不存在"（errno=6）——那是两回事。
  if (opts.dryRun !== true && opts.confirm !== true) {
    throw makeErr(2, "创建分享会在网盘里生成对外链接，需要显式确认：请加 --yes");
  }

  const resolved = await filesLib.resolvePath(client, pathArg, {});
  const plan = {
    path: filesLib.joinPath(resolved.segments),
    fid: resolved.fid,
    title: resolved.entry.name,
    type: resolved.isDir ? "dir" : "file",
    urlType: urlType === URL_TYPE.private ? "private" : "public",
    hasPasscode: Boolean(passcode),
    expiredType,
    expiredLabel: EXPIRED_LABEL[expiredType],
    expireDays: days,
  };

  if (opts.dryRun === true) {
    return Object.assign({}, plan, { dryRun: true, requiresConfirmation: true });
  }

  const r = await client.request({
    method: "POST",
    path: "/1/clouddrive/share",
    body: {
      fid_list: [resolved.fid],
      // title 用服务端会给的那个：文件名。实测服务端会覆盖 body.title（见文件头坑 ②）。
      title: resolved.entry.name,
      url_type: urlType,
      passcode: passcode,
      expired_type: expiredType,
      support_error_code: ["41060"],
    },
  });

  const data = r.data || {};
  const resp = (data.task_resp && data.task_resp.data) || {};
  const taskId = String(data.task_id || resp.task_id || "");
  const shareId = String(resp.share_id || "");
  const snapshot = resp.creation_snapshot || {};
  const failedCount = Number(snapshot.failed_count) || 0;
  const successCount = Number(snapshot.success_count) || 0;

  if (!shareId) {
    throw makeErr(
      14,
      "夸克建分享接口没有返回 share_id（任务 id=" + taskId + "）：接口结构可能已变更，" +
        "或该任务尚未完成 —— 请稍后用 quark share list 复核。"
    );
  }
  if (failedCount > 0) {
    const e = makeErr(9, "建分享部分失败：成功 " + successCount + " 项、失败 " + failedCount + " 项");
    e.shareId = shareId;
    throw e;
  }

  // 回查分享链接：创建响应里没有 share_url（坑 ①），要按 share_id 去列表里找。
  const listed = await listShares(client, { page: 1, size: 50 });
  const found = listed.shares.find((s) => s.shareId === shareId) || null;

  const out = Object.assign({}, plan, {
    success: true,
    shareId,
    taskId,
    link: found ? found.link : "",
    resolved: Boolean(found),
    createdCount: successCount,
    failedCount: 0,
  });
  if (found) {
    out.title = found.title || out.title;
    out.expiredAt = found.expiredAt || null;
    out.status = found.status;
    out.auditStatus = found.auditStatus;
  }
  return out;
}

/**
 * 取消分享。
 * @param {object} client
 * @param {string[]} shareIds
 * @returns {Promise<object>}
 */
async function cancelShares(client, shareIds) {
  const ids = (Array.isArray(shareIds) ? shareIds : [shareIds])
    .map((x) => String(x || "").trim())
    .filter(Boolean);
  if (!ids.length) {
    throw makeErr(2, "缺少 shareId。用法: quark share cancel <shareId>...");
  }
  const r = await client.request({
    method: "POST",
    path: "/1/clouddrive/share/delete",
    body: { share_ids: ids },
  });
  return {
    cancelled: ids.slice(),
    count: ids.length,
    source: "quark-web-api",
    raw: r.raw && r.raw.status !== undefined ? { status: r.raw.status, code: r.raw.code } : null,
  };
}

module.exports = {
  EXPIRED_TYPE,
  EXPIRED_BY_DAYS,
  EXPIRED_LABEL,
  URL_TYPE,
  PWD_PATTERN,
  normalizeShare,
  fetchShareItems,
  listShares,
  createShare,
  cancelShares,
};
