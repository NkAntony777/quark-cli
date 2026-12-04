// lib/api.js — 夸克 Web API 的端点封装
//
// 端点形态**不是凭印象写的**：全部来自夸克 Web 端 4.6.9 前端 bundle 的真实调用代码
// （g.alicdn.com/uc-cloud-drive-web-system/cloud-drive-web/4.6.9/{share,index}.js），
// 抓取记录见 docs/evidence/，逐条规格见 docs/quark-api.md。
//
// 实测信封（2026-12-04 匿名探测，docs/evidence/ 里有原始响应）：
//   成功：{"status":200,"code":0,"message":"...","data":{...},"metadata":{...}}
//   失败：{"status":404,"code":41006,"message":"分享不存在","req_id":"...","timestamp":...}
// 判定口径：**code === 0 才算成功**；非 0 一律按业务错误处理。

"use strict";

const http = require("./http");
const { scrubText } = require("./sanitize");

const API_ROOT = "/1/clouddrive";

/**
 * 夸克接口返回的 md5 是**混淆值**，不是文件内容的明文 MD5。
 *
 * 实测（2026-12-04，真实账号 + 浏览器真实下载）：
 *   网盘声明 md5 = 933298a4b8c02b52c0d3be0144c6897f
 *   文件明文 MD5 = c42e3e93098962fd0ac8d945f22491f5
 *   两者不等，且不等于 md5(md5_hex) / md5(md5_raw)；
 *   同时该文件的字节数（666,920）与接口声明**完全一致**，
 *   文件头 %PDF-1.4、尾部 startxref/%%EOF、含 /Type /Catalog —— 内容完整无损。
 *   ⇒ 结论：md5 字段不可直接比对（与百度侧的 md5 同款口径）。
 *
 * 因此：md5Match = null（未知），verified 以 size 校验为准。
 */
const REMOTE_MD5_OBFUSCATED = true;

/** 任务状态常量（前端 bundle 里的枚举，原样照搬）。 */
const TASK_STATUS = {
  todo: 0,
  running: 1,
  finish: 2,
  fail: 3,
  pause: 4,
};

/** 远端业务码 → 本 CLI 的 errno（实测得到的那几个）。 */
const REMOTE_CODE_ERRNO = {
  31001: 3,   // require login [guest]
  31004: 3,   // require login（登录态失效的另一个码）
  41006: 13,  // 分享不存在
  41008: 7,   // 需要访问码（提取码缺失/错误）
  41016: 13,  // stoken 过期（分享已失效，需重新取 token）
  41017: 17,  // 无法转存自己分享的文件（夸克的硬规则：分享者不能把**自**己的分享存进自己的网盘）
  41030: 4,   // USER_SAVE_ILLEGAL
  14001: 4,   // Bad Parameter
  41010: 4,
};

/**
 * 把远端错误分类成结构化 errno。
 * 依据顺序：**已知的码** → **消息关键字** → 通用远端拒绝。
 * @param {Error} e
 * @returns {Error} 同一条错误，但 errno 被修正
 */
function classifyRemoteError(e) {
  if (!e || !e.errno) return e;
  const code = e.remoteCode;
  if (code !== undefined && code !== null) {
    const mapped = REMOTE_CODE_ERRNO[String(code)];
    if (mapped) {
      e.errno = mapped;
      return e;
    }
  }
  const msg = String((e && e.message) || "");
  const remoteMsg = String((e && e.remoteMessage) || "");
  const haystack = msg + " " + remoteMsg;
  // 关键字要**精确**：早先用 /登录/ 会把「返回的不是 JSON（可能是登录页…）」
  // 这种描述性文案误判成"未登录" —— 措辞相近，语义完全不同。
  if (/提取码|passcode|访问码|密码错误|需要访问码/i.test(haystack)) {
    e.errno = 7;
    return e;
  }
  if (/require login|not logged in|未登录|请先登录|\[guest\]/i.test(haystack)) {
    e.errno = 3;
    return e;
  }
  if (/分享不存在|链接不存在|已失效|已过期|已取消|分享已取消/i.test(haystack)) {
    e.errno = 13;
    return e;
  }
  return e;
}

/**
 * 创建一个 API 客户端。
 * @param {object} opts
 *   cookie {string} 登录态（可空 —— 分享侧接口允许游客）
 *   userAgent {string}
 *   apiBase {string}（测试用假服务器覆盖）
 *   timeoutMs {number}
 *   retries {number}
 *   fetchImpl {function}（测试注入）
 *   sleep {function}（测试注入）
 * @returns {object} 客户端
 */
function createClient(opts = {}) {
  const state = {
    cookie: String(opts.cookie || ""),
    userAgent: String(opts.userAgent || ""),
    apiBase: String(opts.apiBase || ""),
    timeoutMs: opts.timeoutMs || http.DEFAULT_TIMEOUT_MS,
    retries: opts.retries === undefined ? http.DEFAULT_RETRIES : opts.retries,
    fetchImpl: opts.fetchImpl,
    sleep: opts.sleep,
  };

  /**
   * 发一次请求（统一补上 cookie / UA / 超时 / 重试）。
   * @param {object} req { method, path, query, body, headers }
   * @returns {Promise<{data:object, raw:object, status:number, elapsedMs:number}>}
   */
  async function request(req) {
    try {
      return await http.apiRequest({
        method: req.method || "GET",
        path: req.path,
        query: req.query,
        body: req.body === undefined ? null : req.body,
        headers: req.headers,
        cookie: state.cookie,
        userAgent: state.userAgent,
        baseUrl: state.apiBase,
        timeoutMs: state.timeoutMs,
        retries: state.retries,
        fetchImpl: state.fetchImpl,
        sleep: state.sleep,
      });
    } catch (e) {
      throw classifyRemoteError(e);
    }
  }

  return {
    state,
    request,

    /** 账号/站点配置（hosts、会员信息等）。需要登录态。 */
    async config() {
      const r = await request({ method: "GET", path: API_ROOT + "/config" });
      return r.data;
    },

    /** 会员信息（判断登录态、容量）。需要登录态。 */
    async member() {
      const r = await request({
        method: "GET",
        path: API_ROOT + "/member",
        query: { fetch_subscribe: true, _ch: "home" },
      });
      return r.data;
    },

    /**
     * 分享取 token：POST /1/clouddrive/share/sharepage/token
     * body: { pwd_id, passcode, support_visit_limit_private_share: true }
     * → data.stoken
     */
    async shareToken({ pwdId, passcode }) {
      const r = await request({
        method: "POST",
        path: API_ROOT + "/share/sharepage/token",
        body: {
          pwd_id: String(pwdId),
          passcode: passcode === undefined || passcode === null ? "" : String(passcode),
          support_visit_limit_private_share: true,
        },
      });
      return r.data || {};
    },

    /**
     * 分享目录详情：GET /1/clouddrive/share/sharepage/detail
     * query: ver=2, pwd_id, stoken, pdir_fid, force, _page, _size, _fetch_*, _sort
     */
    async shareDetail({ pwdId, stoken, pdirFid = "0", page = 1, size = 50, sort = [] }) {
      const r = await request({
        method: "GET",
        path: API_ROOT + "/share/sharepage/detail",
        query: {
          ver: 2,
          pwd_id: String(pwdId),
          stoken: String(stoken),
          pdir_fid: String(pdirFid || "0"),
          force: 0,
          _page: page,
          _size: size,
          _fetch_banner: String(pdirFid || "0") === "0" ? 1 : 0,
          _fetch_share: String(pdirFid || "0") === "0" ? 1 : 0,
          fetch_relate_conversation: String(pdirFid || "0") === "0" ? 1 : 0,
          _fetch_total: 1,
          _sort: (sort || []).join(","),
        },
      });
      return r.data || {};
    },

    /**
     * 转存：POST /1/clouddrive/share/sharepage/save
     *
     * ⚠️ stoken 必须放在**请求体**里（实测：放在 x-clouddrive-st 头里服务端报
     * "Bad Parameter: [非法token]"；放请求体才通过鉴权）。
     * 前端的两条路径：桌面端 z(e) 不带头、H5 端 F(e,t) 带 x-clouddrive-st 头 ——
     * 但**两种都把 stoken 放在 body** 里（分享页的 body 组装器只拼 pwd_id/pdir_fid/
     * to_pdir_fid/scene/fid_list/fid_token_list，stoken 由调用方补）。
     *
     * body: { pwd_id, pdir_fid, to_pdir_fid, scene, stoken, pdir_save_all | fid_list+fid_token_list }
     * → data.task_id
     */
    async shareSave({ pwdId, stoken, pdirFid = "0", toPdirFid = "", fidList, fidTokenList, scene = "link" }) {
      const body = {
        pwd_id: String(pwdId),
        pdir_fid: String(pdirFid || "0"),
        to_pdir_fid: String(toPdirFid || ""),
        scene: scene || "link",
      };
      if (stoken) body.stoken = String(stoken);
      if (Array.isArray(fidList) && fidList.length) {
        body.fid_list = fidList;
        body.fid_token_list = Array.isArray(fidTokenList) ? fidTokenList : [];
      } else {
        body.pdir_save_all = true;
      }
      const r = await request({
        method: "POST",
        path: API_ROOT + "/share/sharepage/save",
        body,
      });
      return r.data || {};
    },

    /**
     * 任务查询：GET /1/clouddrive/task?task_id=..&retry_index=..
     * status: todo=0 running=1 finish=2 fail=3 pause=4
     */
    async task(taskId, retryIndex = 0) {
      const r = await request({
        method: "GET",
        path: API_ROOT + "/task",
        query: { task_id: String(taskId), retry_index: retryIndex },
      });
      return r.data || {};
    },

    /**
     * 文件详情 + **权威路径链**。
     *
     * GET /1/clouddrive/file/info?fid=<fid>&_fetch_full_path=1
     * → data.file_name / data.pdir_fid / data.full_path[{fid, file_name, pdir_fid}]
     *
     * 为什么需要它：夸克把**转存**的内容放在「来自：分享」这个 save-as 目录里，
     * **不在根目录** —— 只靠"根目录 + 文件名"拼出来的落地路径是错的（实测过）。
     * full_path 给出从根开始的祖先链，是唯一可靠的路径来源。
     */
    async fileInfo(fid) {
      const r = await request({
        method: "GET",
        path: API_ROOT + "/file/info",
        query: { fid: String(fid), _fetch_full_path: 1 },
      });
      return r.data || {};
    },

    /**
     * 列目录：GET /1/clouddrive/file/sort
     * query: pdir_fid, _page, _size, _fetch_total, _fetch_sub_dirs, _sort, fetch_all_file
     */
    async fileSort({ pdirFid = "0", page = 1, size = 100, sort = [], fetchTotal = true }) {
      const r = await request({
        method: "GET",
        path: API_ROOT + "/file/sort",
        query: {
          pdir_fid: String(pdirFid || "0"),
          _page: page,
          _size: size,
          _fetch_total: fetchTotal ? 1 : 0,
          _fetch_sub_dirs: 0,
          _sort: (sort || []).join(","),
          fetch_all_file: 1,
          fetch_risk_file_name: 1,
        },
      });
      return r.data || {};
    },

    /**
     * 按名字搜：GET /1/clouddrive/file/search?q=..
     * query: q, _page, _size, _fetch_total, _sort, _is_hl
     */
    async fileSearch({ q, page = 1, size = 100, sort = [] }) {
      const r = await request({
        method: "GET",
        path: API_ROOT + "/file/search",
        query: {
          q: String(q),
          _page: page,
          _size: size,
          _fetch_total: 1,
          _sort: (sort || []).join(","),
          _is_hl: 1,
        },
      });
      return r.data || {};
    },

    /**
     * 取下载直链：POST /1/clouddrive/file/download
     * body: { fids: [...], fids_token: [...] }
     * → [{ fid, file_name, size, download_url, ... }]
     */
    async fileDownload({ fids, fidsToken }) {
      const body = { fids: (fids || []).map(String) };
      if (Array.isArray(fidsToken) && fidsToken.length) body.fids_token = fidsToken;
      const r = await request({
        method: "POST",
        path: API_ROOT + "/file/download",
        body,
      });
      return Array.isArray(r.data) ? r.data : (r.data && Array.isArray(r.data.list) ? r.data.list : []);
    },

    /**
     * 建目录：POST /1/clouddrive/file
     * body: { pdir_fid, file_name, dir_path, dir_init_lock }
     *
     * 出处：bundle index.js 偏移 33800..36400 窗口（与 file/rename 同一窗口）。
     * 注意：这个端点在**建目录**与**（前端其它流程）**之间共用，
     * 前端这里传的 dir_path 是"目录全路径"，dir_init_lock 是"是否立即初始化"。
     */
    async createDir({ pdirFid, fileName, dirPath = "", dirInitLock = true }) {
      const r = await request({
        method: "POST",
        path: API_ROOT + "/file",
        body: {
          pdir_fid: String(pdirFid || "0"),
          file_name: String(fileName || ""),
          dir_path: String(dirPath || ""),
          dir_init_lock: dirInitLock !== false,
        },
      });
      return r.data || {};
    },

    /**
     * 改名：POST /1/clouddrive/file/rename
     * body: { fid, file_name }
     */
    async fileRename({ fid, fileName }) {
      const r = await request({
        method: "POST",
        path: API_ROOT + "/file/rename",
        body: { fid: String(fid), file_name: String(fileName || "") },
      });
      return r.data || {};
    },

    /**
     * 移动：POST /1/clouddrive/file/move
     * body: { action_type, to_pdir_fid, filelist, exclude_fids }
     * action_type: 1=SYNC / 2=ASYNC（bundle 枚举 A.SYNC=1 / A.ASYNC=2）
     */
    async fileMove({ fids, targetFid, excludes = [], actionType = 1 }) {
      const r = await request({
        method: "POST",
        path: API_ROOT + "/file/move",
        body: {
          action_type: Number(actionType),
          to_pdir_fid: String(targetFid || "0"),
          filelist: (fids || []).map(String),
          exclude_fids: (excludes || []).map(String),
        },
      });
      return r.data || {};
    },

    /**
     * 删除：POST /1/clouddrive/file/delete
     * body: { action_type, filelist, exclude_fids }
     *
     * ⚠️ 前端对删除用的是 **ASYNC(2)**（bundle 里 X() 函数），移动用 SYNC(1)。
     */
    async fileDelete({ fids, excludes = [], actionType = 2 }) {
      const r = await request({
        method: "POST",
        path: API_ROOT + "/file/delete",
        body: {
          action_type: Number(actionType),
          filelist: (fids || []).map(String),
          exclude_fids: (excludes || []).map(String),
        },
      });
      return r.data || {};
    },


    /**
     * 表单上传预检：POST /1/clouddrive/file/formupload/pre
     * body: { sha1, md5, pdir_fid, size, file_name, format_type, l_updated_at, l_created_at }
     *
     * ⚠️ 实测（2026-12-04，真实账号）：响应**按上传模式**给不同字段：
     *   - `upload_id` 前缀 `form-`  → **表单上传**（大文件/走 OSS 直传）：
     *     带 `upload_auth{auth_key, policy, key_id, headers}` + `callback{callbackUrl, callbackBody}`；
     *   - `upload_id` 前缀 `rapid-` → **快速上传**（小文件/秒传）：
     *     **不带** upload_auth（服务端会直接 finish，不需 OSS 直传）。
     * ⇒ 调用方必须**先看 upload_id 前缀**再决定要不要直传 OSS，不能假设字段总在。
     */
    async formUploadPre({ sha1, md5, pdirFid, size, fileName, formatType }) {
      const now = Date.now();
      const r = await request({
        method: "POST",
        path: API_ROOT + "/file/formupload/pre",
        body: {
          sha1: String(sha1 || ""),
          md5: String(md5 || ""),
          pdir_fid: String(pdirFid || "0"),
          size: Number(size),
          file_name: String(fileName || ""),
          format_type: String(formatType || ""),
          l_updated_at: now,
          l_created_at: now,
        },
      });
      return r.data || {};
    },

    /**
     * 上传收尾：POST /1/clouddrive/file/upload/finish
     * body: { obj_key, task_id }
     * → data{ fid, pdir_fid, size, md5, file_name, finish }
     */
    async uploadFinish({ objKey, taskId }) {
      const r = await request({
        method: "POST",
        path: API_ROOT + "/file/upload/finish",
        body: { obj_key: String(objKey || ""), task_id: String(taskId || "") },
      });
      return r.data || {};
    },

    /**
     * 回收站列表：GET /1/clouddrive/file/recycle/list
     * query: _page, _size
     * → data{ list[], total, deep_recycle_stat{deep_recycle_count} }
     *
     * ⚠️ **只读**：这个端点只列不删。夸克的回收站**没有**公开的清空/还原端点
     * （bundle 里检索不到），所以本 CLI 只提供 list，绝不提供 clear/restore。
     */
    async recycleList({ page = 1, size = 50 } = {}) {
      const r = await request({
        method: "GET",
        path: API_ROOT + "/file/recycle/list",
        query: { _page: page, _size: size },
      });
      const data = r.data || {};
      const meta = (r.raw && r.raw.metadata) || {};
      return {
        list: Array.isArray(data.list) ? data.list : [],
        total: Number.isFinite(Number(meta._total)) ? Number(meta._total) : (Array.isArray(data.list) ? data.list.length : 0),
        deepRecycle: (data.deep_recycle_stat && data.deep_recycle_stat.deep_recycle_count) || 0,
      };
    },

    /**
     * 设置/重置分享提取码：POST /1/clouddrive/share/password
     * body: { share_id }
     */
    async sharePassword({ shareId }) {
      const r = await request({
        method: "POST",
        path: API_ROOT + "/share/password",
        body: { share_id: String(shareId || "") },
      });
      return r.data || {};
    },

    /**
     * 下载列表（备用取直链路径）：POST /1/clouddrive/download/list
     * body: { include_fids: [...] } → { fileInfos: [...], metadata: {...} }
     */
    async downloadList({ includeFids, includeFidsToken }) {
      const body = { include_fids: (includeFids || []).map(String) };
      if (Array.isArray(includeFidsToken) && includeFidsToken.length) {
        body.include_fids_token = includeFidsToken;
      }
      const r = await request({
        method: "POST",
        path: API_ROOT + "/download/list",
        body,
      });
      return r.data || {};
    },

    /**
     * 建分享：POST /1/clouddrive/share
     * body: { fid_list, title, url_type, passcode, expired_type, support_error_code }
     *
     * ⚠️ 实测（2026-12-04，真实账号）：**返回的是异步任务信封**，不是分享对象本身 ——
     *   { task_id, task_sync, task_resp: { status, code, data: { share_id, ... } } }。
     *   分享链接（share_url）不在这个响应里，要拿 share_id 去 mypage/detail 回查。
     */
    async shareCreate({ fidList, title, urlType, passcode, expiredType }) {
      const body = {
        fid_list: (fidList || []).map(String),
        title: String(title || ""),
        url_type: Number(urlType),
        passcode: String(passcode || ""),
        expired_type: Number(expiredType),
        support_error_code: ["41060"],
      };
      const r = await request({
        method: "POST",
        path: API_ROOT + "/share",
        body,
      });
      return r.data || {};
    },

    /**
     * 我的分享列表：GET /1/clouddrive/share/mypage/detail
     * query: _page, _size, _order_field, _order_type, _fetch_total, _fetch_notify_follow, _filter, _share_type
     * → data.list[]，metadata._total 是总数
     */
    async shareMyPageDetail({ page = 1, size = 50, orderField = "created_at", orderType = "desc" }) {
      const r = await request({
        method: "GET",
        path: API_ROOT + "/share/mypage/detail",
        query: {
          _page: page,
          _size: size,
          _order_field: orderField,
          _order_type: orderType,
          _fetch_total: 1,
          _fetch_notify_follow: 1,
          _filter: "all",
          _share_type: "0,1",
        },
      });
      return r.data || {};
    },

    /**
     * 取消分享：POST /1/clouddrive/share/delete
     * body: { share_ids: [...] }
     */
    async shareDelete({ shareIds }) {
      const r = await request({
        method: "POST",
        path: API_ROOT + "/share/delete",
        body: { share_ids: (shareIds || []).map(String) },
      });
      return r.data || {};
    },
  };
}

module.exports = {
  API_ROOT,
  REMOTE_MD5_OBFUSCATED,
  TASK_STATUS,
  REMOTE_CODE_ERRNO,
  createClient,
  classifyRemoteError,
};
