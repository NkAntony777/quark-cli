// lib/browser-login.js — 扫码登录（浏览器辅助）
//
// 为什么需要它：夸克 Web API 只认**完整 Cookie 集**，其中关键的两个
// （__pus / __puus）是 HttpOnly —— 页面里的 document.cookie 读不到，
// 从浏览器 Cookie 库里硬取又会撞上 Chrome 的 App-Bound 加密。
//
// 做法（与 bdp 的 browser-login 同思路）：
//   1. 起一个**专用**的 Chrome 实例（独立 profile，落在 D 盘），带 --remote-debugging-port；
//   2. 打开 https://pan.quark.cn/ —— 用户在这个窗口里**用夸克 APP 扫码**（人工动作，不绕过）；
//   3. 通过 CDP 的 Network.getAllCookies 读**全部** cookie（Chrome 自己解密，HttpOnly 也拿得到）；
//   4. 只保留 domain=.quark.cn 的那些（与浏览器发给 drive-pc.quark.cn 的口径一致）；
//   5. 关掉这个专用 Chrome 实例。
//
// 边界：**不碰用户正在用的浏览器**，不自动化验证码，不代替人做任何授权动作。

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

/** 常见 Chrome / Edge 安装位置（按优先级）。 */
const BROWSER_CANDIDATES = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  path.join(os.homedir(), "AppData", "Local", "Google", "Chrome", "Application", "chrome.exe"),
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
];

/** API 主机（cookie 要发给它）。 */
const API_HOST = "drive-pc.quark.cn";

/**
 * 判断某个 cookie **会不会被浏览器发给 API 主机**。
 *
 * CDP 返回的 domain 字段有两种形态：
 *   - 以 "." 开头 = 域 cookie（对所有子域生效，如 ".quark.cn"）→ 会发给 drive-pc.quark.cn；
 *   - 不带 "."   = 主机专属 cookie（只发给同一主机，如 "pan.quark.cn"）→ **不会**发给 drive-pc。
 * 这个区分很重要：把 pan.quark.cn 的主机 cookie 发给 API 虽然多数时候无害，
 * 但会让请求带上不属于该主机的凭据。
 *
 * @param {string} domain
 * @param {string} [apiHost]
 * @returns {boolean}
 */
function isQuarkCookieDomain(domain, apiHost) {
  const d = String(domain || "");
  const host = String(apiHost || API_HOST).toLowerCase();
  if (!d) return false;
  if (d.startsWith(".")) {
    const base = d.slice(1).toLowerCase();
    return host === base || host.endsWith("." + base);
  }
  return d.toLowerCase() === host;
}

/**
 * 把 CDP 返回的 cookie 列表拼成 Cookie 请求头字符串。
 * @param {Array<{name:string,value:string,domain:string}>} cookies
 * @param {string} [apiHost]
 * @returns {string}
 */
function buildCookieHeader(cookies, apiHost) {
  const parts = [];
  for (const c of cookies || []) {
    if (!c || !c.name) continue;
    if (!isQuarkCookieDomain(c.domain, apiHost)) continue;
    parts.push(c.name + "=" + String(c.value === undefined ? "" : c.value));
  }
  return parts.join("; ");
}

/**
 * 判断一份 cookie 集是否代表"已登录"。
 * 依据：__pus（会话）或 __puus（会话）存在，且 __uid 或 __kps 存在。
 * @param {Array} cookies
 * @param {string} [apiHost]
 * @returns {boolean}
 */
function looksLoggedIn(cookies, apiHost) {
  const map = new Map();
  for (const c of cookies || []) {
    if (c && c.name && isQuarkCookieDomain(c.domain, apiHost)) map.set(c.name, c.value);
  }
  const hasSession = map.has("__pus") || map.has("__puus");
  const hasMarker = map.has("__kp") || map.has("__uid") || map.has("__kps");
  return hasSession && hasMarker;
}

/** 找一个可用的浏览器可执行文件。 */
function findBrowser() {
  for (const p of BROWSER_CANDIDATES) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      /* 忽略 */
    }
  }
  return null;
}

/** 最小 CDP 客户端（Node 内置 WebSocket，无需依赖）。 */
function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    ws.addEventListener("message", (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
      } catch {
        return;
      }
      if (msg && msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) entry.reject(new Error("CDP " + entry.method + " 失败: " + JSON.stringify(msg.error)));
        else entry.resolve(msg.result || {});
      }
    });
    ws.addEventListener("error", (e) => reject(new Error("CDP 连接失败: " + (e && e.message ? e.message : e))));
    ws.addEventListener("close", () => {
      for (const [, entry] of pending) entry.reject(new Error("CDP 连接已关闭"));
      pending.clear();
    });
    ws.addEventListener("open", () => {
      resolve({
        /**
         * 发送一条 CDP 命令。
         * @param {string} method
         * @param {object} [params]
         * @param {string} [sessionId]
         */
        send(method, params = {}, sessionId) {
          const id = ++seq;
          const payload = { id, method, params };
          if (sessionId) payload.sessionId = sessionId;
          return new Promise((res, rej) => {
            pending.set(id, { resolve: res, reject: rej, method });
            ws.send(JSON.stringify(payload));
          });
        },
        close() {
          try { ws.close(); } catch { /* 忽略 */ }
        },
      });
    });
  });
}

/** 等 CDP 调试端口就绪。 */
async function waitForDevTools(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch("http://127.0.0.1:" + port + "/json/version");
      if (res.ok) return await res.json();
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("Chrome 调试端口未就绪（" + port + "）：" + (lastErr ? lastErr.message : "超时"));
}

/**
 * 扫码登录：起专用 Chrome → 用户扫码 → 读全部 cookie。
 *
 * @param {object} opts
 *   profileDir {string} 专用 profile 目录（落 D 盘）
 *   port {number} 调试端口
 *   timeoutMs {number} 等待用户扫码的最长时间
 *   url {string} 登录页
 *   onQr {function} 回调：把「请扫码」的提示交给调用方打印
 *   pollIntervalMs {number}
 * @returns {Promise<{cookie: string, cookies: Array, browser: string}>}
 */
async function browserQrLogin(opts = {}) {
  const browser = findBrowser();
  if (!browser) {
    const e = new Error(
      "找不到 Chrome/Edge 可执行文件（查过：" + BROWSER_CANDIDATES.join(", ") + "）。" +
        "请手动登录后用环境变量 QUARK_COOKIE 或 quark login 写入登录态。"
    );
    e.errno = 8;
    throw e;
  }

  const profileDir = opts.profileDir || path.join(os.homedir(), ".quark-cli", "browser-profile");
  fs.mkdirSync(profileDir, { recursive: true });
  const port = opts.port || 9527;
  const timeoutMs = opts.timeoutMs === undefined ? 180000 : opts.timeoutMs;
  const intervalMs = opts.pollIntervalMs || 2000;
  const url = opts.url || "https://pan.quark.cn/";

  const child = spawn(
    browser,
    [
      "--remote-debugging-port=" + port,
      "--user-data-dir=" + profileDir,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-popup-blocking",
      "--new-window",
      url,
    ],
    { detached: false, stdio: "ignore", windowsHide: false }
  );

  let cdp = null;
  try {
    await waitForDevTools(port, 20000);
    const version = await (await fetch("http://127.0.0.1:" + port + "/json/version")).json();
    cdp = await connectCdp(version.webSocketDebuggerUrl);

    const target = await cdp.send("Target.createTarget", { url });
    const attached = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    const sessionId = attached.sessionId;
    await cdp.send("Network.enable", {}, sessionId);

    if (typeof opts.onQr === "function") {
      opts.onQr({
        browser,
        profileDir,
        port,
        url,
        deadline: Date.now() + timeoutMs,
      });
    }

    const deadline = Date.now() + timeoutMs;
    let lastCookies = [];
    while (Date.now() < deadline) {
      const all = await cdp.send("Network.getAllCookies", {}, sessionId);
      const cookies = (all && all.cookies) || [];
      lastCookies = cookies;
      if (looksLoggedIn(cookies)) {
        const cookie = buildCookieHeader(cookies);
        if (cookie) {
          return { cookie, cookies, browser, profileDir };
        }
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    const e = new Error(
      "等待扫码登录超时（" + timeoutMs + " ms）。" +
        "已抓到 " + lastCookies.length + " 条 cookie，但没等到登录标志（__pus/__kp）。"
    );
    e.errno = 8;
    throw e;
  } finally {
    if (cdp) cdp.close();
    try { child.kill(); } catch { /* 忽略 */ }
  }
}


/**
 * 判断一份 cookie 集属于**哪种会话**。
 *
 * 实测（2026-12-04，真实账号；证据见 docs/evidence/2026-12-04T00-05-00Z_direct_download_fix.txt）：
 *   - **网页版登录会话**：同时带 `__pus` 与 `__puus`（另有 __kp/__uid/__kps/__ktd 等）
 *     ⇒ 下载 CDN 的鉴权回调**认**，直链分块下载可直连（实测 206/200）。
 *   - **扫码（UOP CAS）会话**：只有 `__pus`、**没有** `__puus`
 *     ⇒ 能过 API（浏览/转存都行），但**过不了下载回调**（实测 403 RequestDeniedByCallback）。
 *
 * ⇒ **`__puus` 才是"能不能下载"的判据**，不是 `__pus`（两种会话都有 __pus）。
 *
 * @param {Array} cookies
 * @param {string} [apiHost]
 * @returns {{sessionType: string, canDownload: boolean|null, markers: object}}
 *   sessionType: "web" | "app" | "unknown"
 *   canDownload: true / false / null（unknown 时为 null —— 不猜）
 */
function classifySession(cookies, apiHost) {
  const map = new Map();
  for (const c of cookies || []) {
    if (c && c.name && isQuarkCookieDomain(c.domain, apiHost)) map.set(c.name, c.value);
  }
  const hasPus = map.has("__pus");
  const hasPuus = map.has("__puus");
  const hasKp = map.has("__kp");
  const hasUid = map.has("__uid") || map.has("__kps");
  const markers = { __pus: hasPus, __puus: hasPuus, __kp: hasKp, __uid: hasUid };
  if (!hasPus && !hasPuus) {
    return { sessionType: "unknown", canDownload: null, markers };
  }
  if (hasPuus) {
    return { sessionType: "web", canDownload: true, markers };
  }
  // 只有 __pus：扫码（UOP CAS）会话 —— 能过 API，不能下载。
  return { sessionType: "app", canDownload: false, markers };
}

/**
 * 从**已在运行的** Chrome 调试端口抓取夸克 cookie（网页版会话固化）。
 *
 * 为什么要有它：网页版登录会话是 `get` 直连下载的**硬前提**，
 * 但它的取得方式此前只存在于 .tmp 的一次性脚本里（不可复现、也不在命令面上）。
 * 本函数把它固化成 CLI 能力：`quark login --cdp --port 9528`。
 *
 * 边界（重要）：
 *   - **只读**：从已运行的实例里读 cookie，不导航、不点击、不改浏览器状态；
 *   - **不关闭**那个实例（它可能是用户的专用登录会话，要续着用）；
 *   - 只取 domain 属于 quark.cn 的 cookie（与浏览器真会发给 API 主机的口径一致）。
 *
 * @param {object} opts
 *   port {number} Chrome 调试端口（默认 9528）
 *   timeoutMs {number}
 * @returns {Promise<{cookie: string, cookies: Array, sessionType: string, canDownload: boolean|null, port: number}>}
 */
async function captureFromCdp(opts = {}) {
  const port = Number(opts.port) || 9528;
  const timeoutMs = opts.timeoutMs === undefined ? 15000 : opts.timeoutMs;
  const version = await waitForDevTools(port, timeoutMs);
  const cdp = await connectCdp(version.webSocketDebuggerUrl);
  try {
    // 先看有没有已经打开的夸克页面；没有就**新建一个标签页**（只读导航）。
    const targets = await cdp.send("Target.getTargets");
    const infos = (targets && targets.targetInfos) || [];
    let page = infos.find((t) => t.type === "page" && /quark\.cn/.test(String(t.url || "")));
    let created = null;
    if (!page) {
      created = await cdp.send("Target.createTarget", { url: "https://pan.quark.cn/" });
      page = { targetId: created.targetId };
      // 等页面加载，让 cookie 落库
      await new Promise((r) => setTimeout(r, 2500));
    }
    const attached = await cdp.send("Target.attachToTarget", { targetId: page.targetId, flatten: true });
    const sessionId = attached.sessionId;
    await cdp.send("Network.enable", {}, sessionId);
    const all = await cdp.send("Network.getAllCookies", {}, sessionId);
    const cookies = (all && all.cookies) || [];
    const kept = cookies.filter(
      (c) => c && c.name && isQuarkCookieDomain(c.domain, opts.apiHost)
    );
    const cookie = buildCookieHeader(kept, opts.apiHost);
    const cls = classifySession(kept, opts.apiHost);
    return {
      cookie,
      cookies: kept,
      cookieNames: kept.map((c) => c.name),
      sessionType: cls.sessionType,
      canDownload: cls.canDownload,
      markers: cls.markers,
      port,
    };
  } finally {
    cdp.close();
    // ⚠️ **不关闭**那个 Chrome 实例 —— 它是用户的登录会话，后续还要续用。
  }
}

module.exports = {
  BROWSER_CANDIDATES,
  API_HOST,
  isQuarkCookieDomain,
  buildCookieHeader,
  looksLoggedIn,
  classifySession,
  findBrowser,
  connectCdp,
  waitForDevTools,
  browserQrLogin,
  captureFromCdp,
};
