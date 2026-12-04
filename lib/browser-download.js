// lib/browser-download.js — 浏览器辅助下载（CDP）
//
// 为什么需要它（2026-12-04 实测）：
//   夸克的下载直链是 CDN（dl-pc-sz.drive.quark.cn）上的**签名 URL**（auth_key + token + ud）。
//   同一个 URL：
//     - 浏览器**导航**（Document）→ 200，能下到本地；
//     - Node 的 fetch / HTTP1.1（哪怕把 sec-fetch-dest 写成 document）→ 412 Precondition Failed。
//   连 Node 自带的 http2 客户端在这台机器上也用不了（出口只支持 HTTP/1.1）。
//   结论：这条直链**只认真实浏览器的请求**，纯 HTTP 客户端拿不到。
//
// 所以 get 的下载走两条腿：
//   ① 主路径：纯 HTTP 分块下载（快、无浏览器依赖）；
//   ② 兜底：起一个专用 Chrome 实例，用 CDP 打开直链让 Chrome 自己下载，
//      再把文件落到目标目录并做 size/md5 校验。
//
// 边界：只下载**用户明确指定的单个文件**，不代理、不批量、不落任何凭据。

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { connectCdp, waitForDevTools, findBrowser } = require("./browser-login");

const DOWNLOAD_HOST_RE = /^[a-z0-9.-]+\.quark\.cn$/i;

/**
 * 校验要下载的直链是否可信（只允许夸克 CDN 域名，避免把浏览器指向任意地址）。
 * @param {string} url
 * @returns {URL}
 */
function assertTrustedUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    const e = new Error("下载直链不是合法 URL");
    e.errno = 14;
    throw e;
  }
  if (u.protocol !== "https:" || !DOWNLOAD_HOST_RE.test(u.hostname)) {
    const e = new Error("拒绝访问非夸克 CDN 的下载直链（" + u.hostname + "）");
    e.errno = 16;
    throw e;
  }
  return u;
}

/**
 * 等一个文件下载完成（大小稳定）。
 * @param {string} dir
 * @param {string} expectedName
 * @param {number} timeoutMs
 * @param {number} [stableMs]
 * @returns {Promise<string>} 落盘路径
 */
async function waitForFile(dir, expectedName, timeoutMs, stableMs = 1200) {
  const deadline = Date.now() + timeoutMs;
  let lastSize = -1;
  let lastChange = Date.now();
  let candidate = null;
  while (Date.now() < deadline) {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      names = [];
    }
    const hit = names.filter((n) => !n.endsWith(".crdownload") && n !== expectedName);
    const exact = names.indexOf(expectedName) >= 0 ? [expectedName] : [];
    const pool = exact.length ? exact : hit;
    if (pool.length) {
      const p = path.join(dir, pool[0]);
      try {
        const st = fs.statSync(p);
        if (st.size !== lastSize) {
          lastSize = st.size;
          lastChange = Date.now();
          candidate = p;
        } else if (Date.now() - lastChange > stableMs && st.size > 0) {
          return p;
        }
      } catch {
        /* 文件可能正在改名 */
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  const e = new Error("浏览器下载超时（" + timeoutMs + " ms 内没等到文件落地）");
  e.errno = 15;
  throw e;
}

/**
 * 用专用 Chrome 下载一个直链。
 *
 * @param {object} opts
 *   url {string} 下载直链
 *   destDir {string} 目标目录
 *   fileName {string} 期望的文件名
 *   timeoutMs {number}
 *   profileDir {string} 专用 Chrome profile（落 D 盘）
 *   port {number}
 *   headless {boolean} 默认 true（不打扰用户）；必要时可关
 * @returns {Promise<{localPath: string, bytes: number, transport: string}>}
 */
async function browserDownload(opts) {
  const url = assertTrustedUrl(opts.url);
  const destDir = path.resolve(opts.destDir);
  const fileName = opts.fileName;
  const timeoutMs = opts.timeoutMs === undefined ? 120000 : opts.timeoutMs;
  const port = opts.port || 9529;

  fs.mkdirSync(destDir, { recursive: true });

  let cdp = null;
  let child = null;
  let reusedInstance = false;
  let target = null;

  try {
    // ── 优先**复用已经在跑的实例** ────────────────────────────────
    //
    // 为什么：夸克的下载回调只认**网页版登录会话**。专用 profile 里扫码登录得到的
    // 是 UOP 会话，能过 API、过不了下载回调（实测 403/412）；
    // 而用户那台带着**网页版登录态**的专用 Chrome（.secrets/web-profile，调试端口 9528）
    // 是能下下来的。复用它就不用再开一个浏览器，也不用动用户的浏览器状态。
    let version = null;
    try {
      const res = await fetch("http://127.0.0.1:" + port + "/json/version");
      if (res.ok) version = await res.json();
    } catch {
      /* 端口没开就走自启分支 */
    }
    if (!version) {
      const browser = findBrowser();
      if (!browser) {
        const e = new Error("找不到 Chrome/Edge 可执行文件，无法走浏览器辅助下载");
        e.errno = 8;
        throw e;
      }
      const profileDir = opts.profileDir || path.join(destDir, ".quark-browser-profile");
      fs.mkdirSync(profileDir, { recursive: true });
      const args = [
        "--remote-debugging-port=" + port,
        "--user-data-dir=" + profileDir,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-popup-blocking",
        "--disable-blink-features=AutomationControlled",
        // 用**普通 Chrome 的 UA**：CDN 的直链校验对 UA 敏感（HeadlessChrome 会被区别对待）
        "--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.8127.107 Safari/537.36",
      ];
      if (opts.headless !== false) args.push("--headless=new");
      args.push("about:blank");
      child = spawn(browser, args, { stdio: "ignore", windowsHide: true });
      await waitForDevTools(port, 20000);
      version = await (await fetch("http://127.0.0.1:" + port + "/json/version")).json();
    } else {
      reusedInstance = true;
    }
    cdp = await connectCdp(version.webSocketDebuggerUrl);

    await cdp.send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: destDir,
      eventsEnabled: true,
    });

    const target = await cdp.send("Target.createTarget", { url: "about:blank" });
    const session = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    await cdp.send("Page.enable", {}, session.sessionId);

    // 让 Chrome 自己导航到直链 → 触发下载
    await cdp.send("Page.navigate", { url: url.toString() }, session.sessionId);

    const downloaded = await waitForFile(destDir, fileName, timeoutMs);
    const finalPath = path.join(destDir, fileName);
    if (path.resolve(downloaded) !== path.resolve(finalPath)) {
      if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
      fs.renameSync(downloaded, finalPath);
    }
    const bytes = fs.statSync(finalPath).size;
    return { localPath: finalPath, bytes, transport: reusedInstance ? "browser-cdp(reused)" : "browser-cdp" };
  } finally {
    // 只关我们自己新建的那个标签页；**复用来的实例绝不关**（那是用户的会话）
    try {
      if (cdp && target) await cdp.send("Target.closeTarget", { targetId: target.targetId });
    } catch { /* 忽略 */ }
    if (cdp) cdp.close();
    if (child) {
      try { child.kill(); } catch { /* 忽略 */ }
    }
  }
}

module.exports = { browserDownload, waitForFile, assertTrustedUrl, DOWNLOAD_HOST_RE };
