// lib/share.js — 分享转存（transfer）
//
// **提取码纪律（本文件是执行者）**：
//   - 提取码只在**当次调用的内存**里流转：命令行 → planTransfer → HTTP 请求体；
//   - 不写缓存、不写日志、不写任何落盘文件；
//   - 成功与失败的输出里**都不出现**码（由 lib/sanitize.js 的脱敏闸兜底）；
//   - 没有码的分享**明确报错**（errno=7），绝不静默走一条错路径。
//
// 提取码的**自加限制**：4 位字母或数字（[A-Za-z0-9]{4}）。
// 限制字符集是为了避免空白/控制字符进入 HTTP 请求体；限制长度 4 是对齐夸克分享码的实际形态。

"use strict";

const { registerSecret } = require("./sanitize");

/** 提取码的字符集与长度限制（写进错误信息，让调用方知道该怎么填）。 */
const PWD_PATTERN = /^[A-Za-z0-9]{4}$/;
const PWD_RULE_TEXT = "提取码必须是 4 位字母或数字（[A-Za-z0-9]{4}）";

/** 允许的分享链接形态。 */
const SHARE_HOSTS = new Set(["pan.quark.cn", "www.quark.cn"]);

/**
 * 解析并校验分享链接 + 提取码。
 *
 * @param {string} shareUrl
 * @param {string} [password] 命令行给的提取码（优先于链接里的 pwd 参数）
 * @returns {{url: string, token: string, password: string}}
 * @throws {Error} 带 errno 的错误
 */
function planTransfer(shareUrl, password) {
  if (typeof shareUrl !== "string" || shareUrl.length > 2048 || /[\x00-\x20\x7f\\]/.test(shareUrl)) {
    throw makeErr(2, "分享链接必须是不含空白或控制字符的夸克网盘 URL");
  }
  let url;
  try {
    url = new URL(shareUrl);
  } catch {
    throw makeErr(2, "分享链接必须是完整的夸克网盘 URL");
  }
  if (!["https:", "http:"].includes(url.protocol)) {
    throw makeErr(2, "分享链接必须是 http(s) 协议");
  }
  if (!SHARE_HOSTS.has(url.hostname)) {
    throw makeErr(2, "仅支持 pan.quark.cn 的分享链接（收到 " + url.hostname + "）");
  }
  if (url.port || url.username || url.password || url.hash) {
    throw makeErr(2, "分享链接不能包含端口、用户名密码或片段");
  }
  const m = url.pathname.match(/^\/s\/([A-Za-z0-9_-]{4,64})\/?$/);
  if (!m) {
    throw makeErr(2, "分享链接格式无效：请使用 https://pan.quark.cn/s/<token> 形态");
  }
  const token = m[1];

  // 链接里可以带 pwd 参数（netdisk-search 会在归一化层剥掉，但用户手粘的链接常带）。
  // 多个 pwd → 链接指向不明确的分享，拒绝。
  if (url.searchParams.getAll("pwd").length > 1) {
    throw makeErr(2, "分享链接不能包含多个 pwd 参数");
  }
  const urlPwd = url.searchParams.get("pwd");
  const pwd = password === undefined || password === null || password === "" ? urlPwd : password;

  if (typeof pwd !== "string" || pwd === "") {
    throw makeErr(
      7,
      "该分享需要提取码，但没有提供。" + PWD_RULE_TEXT +
        "；请加 --pwd <4位字母数字>。无提取码分享本 CLI 不支持（不会静默走错路径）。"
    );
  }
  if (!PWD_PATTERN.test(pwd)) {
    throw makeErr(
      7,
      "提取码格式不合法：" + PWD_RULE_TEXT +
        "（本 CLI 的安全限制：限制字符集以避免空白/控制字符进入请求体）。"
    );
  }
  // 登记为运行时秘密：后续任何输出/日志都会被脱敏闸打码。
  registerSecret(pwd);

  // 归一化 URL：**永远不带码**（输出里的 url 必须干净）。
  return { url: "https://pan.quark.cn/s/" + token, token, password: pwd };
}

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
 * 轮询转存任务直到终态。
 * @param {object} client
 * @param {string} taskId
 * @param {object} opts { timeoutMs, intervalMs, sleep }
 * @returns {Promise<object>} 任务数据
 */
async function pollTask(client, taskId, opts = {}) {
  const { TASK_STATUS } = require("./api");
  const timeoutMs = opts.timeoutMs === undefined ? 120000 : opts.timeoutMs;
  const intervalMs = opts.intervalMs === undefined ? 1000 : opts.intervalMs;
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const deadline = Date.now() + timeoutMs;
  let retryIndex = 0;
  for (;;) {
    const task = await client.task(taskId, retryIndex);
    retryIndex += 1;
    const status = Number(task.status);
    if (status === TASK_STATUS.finish) return task;
    if (status === TASK_STATUS.fail) {
      const e = makeErr(4, "转存任务失败（夸克侧任务状态=fail）");
      e.task = task;
      throw e;
    }
    if (Date.now() > deadline) {
      const e = makeErr(10, "转存任务超时（超过 " + timeoutMs + " ms 仍未完成）");
      e.retryable = true;
      e.task = task;
      throw e;
    }
    await sleep(intervalMs);
  }
}

/**
 * 执行一次分享转存。
 *
 * @param {object} client
 * @param {string} shareUrl
 * @param {object} opts { password, dryRun, confirm, pollTimeoutMs, sleep }
 * @returns {Promise<object>} 成功信封的字段部分
 */
async function transferShare(client, shareUrl, opts = {}) {
  const plan = planTransfer(shareUrl, opts.password);

  const info = {
    url: plan.url,
    destination: "quark-root",
    requiresLogin: true,
    savedName: "",
    savedNames: [],
    savedPath: "",
    savedPaths: [],
    workdir: "/",
    workdirKnown: true,
  };

  if (opts.dryRun === true) {
    return Object.assign({}, info, {
      dryRun: true,
      requiresConfirmation: true,
      requiresExtractionCode: true,
    });
  }
  if (opts.confirm !== true) {
    throw makeErr(2, "分享转存会写入网盘，需要显式确认：请加 --yes");
  }

  // 1) 取分享 token（游客也可访问分享侧接口）
  const tokenData = await client.shareToken({ pwdId: plan.token, passcode: plan.password });
  const stoken = tokenData && tokenData.stoken;
  if (!stoken) {
    throw makeErr(14, "夸克接口没有返回 stoken（分享页结构可能已变更）");
  }

  // 2) 读分享顶层目录（拿落地名字）
  const detail = await client.shareDetail({
    pwdId: plan.token,
    stoken,
    pdirFid: "0",
    page: 1,
    size: 100,
  });
  const list = Array.isArray(detail.list) ? detail.list : [];
  const names = list.map((it) => String(it.file_name || "")).filter(Boolean);

  // 3) 转存整个分享到「我的网盘」根目录（to_pdir_fid = "" 即根目录）
  const saved = await client.shareSave({
    pwdId: plan.token,
    stoken,
    pdirFid: "0",
    toPdirFid: "",
    fidList: null,
    fidTokenList: null,
    scene: "link",
  });
  const taskId = saved && (saved.task_id || saved.taskId);
  if (!taskId) {
    throw makeErr(14, "夸克转存接口没有返回 task_id（分享页结构可能已变更）");
  }

  // 4) 等任务落终态
  const task = await pollTask(client, taskId, {
    timeoutMs: opts.pollTimeoutMs,
    sleep: opts.sleep,
  });

  // 5) 落地信息：**路径必须来自接口**（file/info 的 full_path）。
  //
  // 为什么不能自己拼：夸克把转存内容放在「来自：分享」这个 save-as 目录里，
  // **不在根目录** —— 早先按"根目录 + 文件名"拼出来的 savedPath 是错的（实测）。
  let savedNames = names;
  let savedPaths = [];
  let landingDir = "";
  const savedFids = extractSavedFids(task) || extractSavedFids(saved);
  if (savedFids.length) {
    const infos = [];
    for (const fid of savedFids) {
      try {
        infos.push(await client.fileInfo(fid));
      } catch {
        /* 取不到就退回分享里的名字 */
      }
    }
    const paths = [];
    const names2 = [];
    for (const inf of infos) {
      const chain = Array.isArray(inf.full_path) ? inf.full_path.slice() : [];
      // full_path 可能是"祖先链"也可能包含自身 —— 用 fid 对齐一次
      if (chain.length && String(chain[chain.length - 1].fid) === String(inf.fid)) chain.pop();
      const parts = chain.map((f) => String(f.file_name)).filter(Boolean);
      const name = String(inf.file_name || "");
      if (name) parts.push(name);
      if (parts.length) paths.push("/" + parts.join("/"));
      if (inf.file_name) names2.push(String(inf.file_name));
      if (parts.length > 1) landingDir = "/" + parts.slice(0, parts.length - 1).join("/");
    }
    if (paths.length) savedPaths = paths;
    if (names2.length) savedNames = names2;
  }
  if (!savedPaths.length) savedPaths = savedNames.map((n) => "/" + n);
  return Object.assign({}, info, {
    success: true,
    taskId: String(taskId),
    savedName: savedNames[0] || "",
    savedNames,
    savedPath: savedPaths[0] || "",
    savedPaths,
    savedFids,
    landingDir: landingDir || "/",
    destination: landingDir ? "quark-saveas" : "quark-root",
    workdir: landingDir || "/",
    taskStatus: Number(task.status),
  });
}

/**
 * 从任务/保存响应里抠出"已保存条目的 fid"。
 * 夸克的字段名随版本变过，这里按几种常见形状兜底。
 * @param {object} data
 * @returns {string[]}
 */
function extractSavedFids(data) {
  if (!data || typeof data !== "object") return [];
  const out = [];
  const push = (v) => {
    if (Array.isArray(v)) {
      for (const x of v) {
        if (typeof x === "string") out.push(x);
        else if (x && x.fid) out.push(String(x.fid));
      }
    } else if (typeof v === "string" && v) {
      out.push(v);
    }
  };
  const candidates = [
    data.save_as_top_fids,
    data.save_as_select_top_fids,
    data.top_fids,
    data.fid_list,
    data.file_infos,
    data.fileInfos,
    data.save_as,
    data.save_as && data.save_as.save_as_top_fids,
  ];
  for (const c of candidates) push(c);
  return out.filter((x, i) => out.indexOf(x) === i);
}

module.exports = {
  PWD_PATTERN,
  PWD_RULE_TEXT,
  SHARE_HOSTS,
  planTransfer,
  transferShare,
  pollTask,
  extractSavedFids,
};
