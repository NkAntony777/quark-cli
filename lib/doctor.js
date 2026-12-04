// lib/doctor.js — 一次报出：配置、登录态、接口可达性
//
// 与 bdp 的 doctor 同口径：ok=false 时**退出码非 0**。
// 登录态判定：拿得到 member 接口的响应 = 已登录；31001/401 = 未登录。

"use strict";

const config = require("./config");
const { createClient } = require("./api");
const { classifySession } = require("./browser-login");

/**
 * @param {object} opts { profile, env, client }
 * @returns {Promise<object>} 诊断结果
 */
async function doctor(opts = {}) {
  const env = opts.env || process.env;
  const health = config.configHealth();
  const cred = config.resolveCredentials(opts.profile, env);
  const warnings = [];

  const configOk = !!(health && health.ok);
  if (!configOk) warnings.push("配置文件不可读");

  const hasCookie = Boolean(cred.cookie);
  if (!hasCookie) warnings.push("未登录：没有找到登录态（QUARK_COOKIE 或配置里的 cookie）");

  const client = opts.client || createClient({
    cookie: cred.cookie,
    userAgent: cred.userAgent,
    apiBase: cred.apiBase,
    timeoutMs: opts.timeoutMs,
    retries: opts.retries,
    fetchImpl: opts.fetchImpl,
    sleep: opts.sleep,
  });

  let api = { ok: false, detail: "未检测" };
  let member = { ok: false, detail: "未检测" };
  if (!hasCookie) {
    api = { ok: false, detail: "未登录，未发起接口探测" };
    member = { ok: false, detail: "未登录，未发起接口探测" };
  } else {
    try {
      await client.config();
      api = { ok: true, detail: "接口可达（/1/clouddrive/config 正常返回）" };
    } catch (e) {
      api = { ok: false, detail: detailOf(e), errno: e && e.errno };
      if (e && e.errno === 3) warnings.push("登录态已失效（接口返回 require login）");
    }
    try {
      const m = await client.member();
      member = {
        ok: true,
        detail: "账号信息可读",
        nickname: m && (m.nickname || m.nick_name) ? String(m.nickname || m.nick_name) : "",
        level: m && m.level ? String(m.level) : "",
      };
    } catch (e) {
      member = { ok: false, detail: detailOf(e), errno: e && e.errno };
    }
  }

  // ── 会话类型判定（C · 1）────────────────────────────────────────
  //
  // 夸克有两种登录会话，**能力面不同**（实测，见
  // docs/evidence/2026-12-04T00-05-00Z_direct_download_fix.txt）：
  //   web（网页版登录）：带 __pus + __puus ⇒ **能下载**（CDN 鉴权回调认它）
  //   app（扫码 UOP CAS）：只有 __pus       ⇒ 能浏览/转存，**不能下载**（403）
  //
  // 为什么要单独报出来：APP 扫码会话下 `get` 必然失败，
  // 若不提前说清，用户会以为这是 CLI 的 bug。
  const session = classifySession(
    (cred.cookie || "").split(";").map((part) => {
      const i = part.indexOf("=");
      if (i < 0) return null;
      return { name: part.slice(0, i).trim(), value: part.slice(i + 1), domain: ".quark.cn" };
    }).filter(Boolean)
  );

  // 登录态要区分三态：**已登录 / 未登录 / 无法判定**。
  // 早期实现把网络故障也报成"未登录" —— 那会把"网断了"误导成"cookie 过期"，让排查方向跑偏。
  let loginState = "unknown";
  let loginDetail = "无法判定登录态";
  if (!hasCookie) {
    loginState = "not-logged-in";
    loginDetail = "未登录：没有找到登录态（QUARK_COOKIE 与配置里都没有 cookie）";
  } else if (member.ok) {
    loginState = "logged-in";
    loginDetail = "已登录";
  } else if (member.errno === 3) {
    loginState = "not-logged-in";
    loginDetail = "未登录：登录态已失效（接口返回 require login）";
  } else {
    loginState = "unknown";
    loginDetail = "无法判定登录态：" + (member.detail || "接口探测失败");
    warnings.push("登录态无法判定（不是明确的未登录）：" + (member.detail || "接口探测失败"));
  }
  if (loginState === "not-logged-in" && hasCookie && member.errno === 3) {
    warnings.push("登录态失效：请重新登录并更新 cookie");
  }
  const loginOk = loginState === "logged-in";

  return {
    ok: loginOk && configOk,
    profile: cred.profile,
    login: {
      ok: loginOk,
      state: loginState,
      source: cred.source,
      cookie: cred.cookie ? "***set***" : "",
      detail: loginDetail,
      // 会话类型与**下载能力**（web ⇒ 能下载；app ⇒ 不能）
      sessionType: session.sessionType,
      canDownload: session.canDownload,
      downloadHint:
        session.canDownload === false
          ? "当前是 APP 扫码会话（只有 __pus、没有 __puus）：可以浏览/转存，但**不能下载**" +
            "（夸克下载 CDN 的鉴权回调只认网页版登录会话）。" +
            "要用 quark login --cdp --port <端口> 从已登录的网页版 Chrome 抓取会话。"
          : session.canDownload === true
            ? "当前是网页版登录会话（含 __puus）：下载直链可用。"
            : "",
    },
    config: {
      ok: configOk,
      file: health && health.file,
      detail: configOk ? "配置可读" : "配置文件不可读或已损坏",
    },
    api,
    member,
    warnings,
  };
}

function detailOf(e) {
  if (!e) return "未知错误";
  return e.message ? String(e.message) : String(e);
}

module.exports = { doctor };
