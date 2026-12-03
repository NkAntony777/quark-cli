// lib/http.js — 夸克 Web API 的 HTTP 客户端
//
// 职责边界：
//   - 统一超时、重试与退避；
//   - 把网络层故障翻译成**结构化 errno**（10 网络 / 11 限流 / 4 远端拒绝）；
//   - **绝不打印请求体**（请求体里可能有提取码）——日志只记方法、路径、状态码；
//   - 解析夸克的统一信封（status/code/message/data/metadata）。
//
// 离线可测：baseUrl 可用 QUARK_API_BASE 覆盖，测试用本地假服务器接管。

"use strict";

const { scrubText } = require("./sanitize");

const DEFAULT_BASE_URL = "https://drive-pc.quark.cn";
const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_RETRIES = 2;

/** 值得退避重试的 HTTP 状态码。 */
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

/** 夸克 Web 端固定 query 参数（前端 bundle 里每个请求都带）。 */
const COMMON_QUERY = { pr: "ucpro", fr: "pc" };

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * 构造完整 URL。
 * @param {string} baseUrl
 * @param {string} path 以 / 开头的 API 路径
 * @param {object} [query]
 * @returns {string}
 */
function buildUrl(baseUrl, path, query) {
  const base = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const url = new URL(base + (String(path).startsWith("/") ? path : "/" + path));
  for (const [k, v] of Object.entries(query || {})) {
    if (v === undefined || v === null || v === "") continue;
    url.searchParams.set(k, String(v));
  }
  return url.toString();
}

/**
 * 带退避的 fetch。失败时抛带 errno 的 Error。
 * @param {object} opts
 * @returns {Promise<{status:number, headers:Headers, text:string, elapsedMs:number}>}
 */
async function fetchWithRetry(opts) {
  const {
    url, method, headers, body, timeoutMs = DEFAULT_TIMEOUT_MS,
    retries = DEFAULT_RETRIES, sleep = defaultSleep, fetchImpl = globalThis.fetch,
  } = opts;

  let attempt = 0;
  let lastErr = null;
  while (attempt <= retries) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    try {
      const res = await fetchImpl(url, {
        method,
        headers,
        body,
        signal: controller.signal,
        redirect: "follow",
      });
      const text = await res.text();
      clearTimeout(timer);
      if (RETRYABLE_STATUS.has(res.status) && attempt < retries) {
        lastErr = makeError(
          res.status === 429 ? 11 : 10,
          res.status === 429
            ? "请求被限流（HTTP 429）"
            : "夸克接口暂时不可用（HTTP " + res.status + "）"
        );
        lastErr.httpStatus = res.status;
        attempt += 1;
        await sleep(backoffMs(attempt));
        continue;
      }
      return { status: res.status, headers: res.headers, text, elapsedMs: Date.now() - startedAt };
    } catch (e) {
      clearTimeout(timer);
      const aborted = e && (e.name === "AbortError" || e.name === "TimeoutError");
      lastErr = makeError(
        10,
        aborted
          ? "请求超时（超过 " + timeoutMs + " ms）"
          : "网络请求失败：" + scrubText((e && e.message) || String(e))
      );
      lastErr.cause = e;
      if (attempt < retries) {
        attempt += 1;
        await sleep(backoffMs(attempt));
        continue;
      }
      throw lastErr;
    }
  }
  throw lastErr || makeError(10, "网络请求失败");
}

/** 退避序列：1s / 2s / 4s …（封顶 8s）。 */
function backoffMs(attempt) {
  return Math.min(8000, 1000 * Math.pow(2, attempt - 1));
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 构造带 errno 的错误。
 * @param {number} errno
 * @param {string} message
 * @returns {Error}
 */
function makeError(errno, message) {
  const e = new Error(scrubText(message));
  e.errno = errno;
  return e;
}

/**
 * 请求夸克 API 并返回**已解包**的信封数据。
 *
 * @param {object} opts
 *   method {string} GET/POST
 *   path {string} /1/clouddrive/...
 *   query {object}
 *   body {object}（POST 时序列化为 JSON）
 *   cookie {string}
 *   userAgent {string}
 *   baseUrl {string}
 *   timeoutMs {number}
 *   retries {number}
 *   fetchImpl {function}（测试注入）
 *   sleep {function}（测试注入）
 * @returns {Promise<{data:object, raw:object, status:number, elapsedMs:number}>}
 */
async function apiRequest(opts) {
  const {
    method = "GET", path, query = {}, body = null, headers: extraHeaders = null,
    cookie = "", userAgent = "", baseUrl = "", timeoutMs = DEFAULT_TIMEOUT_MS,
    retries = DEFAULT_RETRIES, fetchImpl, sleep, allowCode = null,
  } = opts;

  const mergedQuery = Object.assign({}, COMMON_QUERY, query);
  const url = buildUrl(baseUrl || DEFAULT_BASE_URL, path, mergedQuery);
  const headers = {
    accept: "application/json, text/plain, */*",
    "accept-language": "zh-CN,zh;q=0.9",
    origin: "https://pan.quark.cn",
    referer: "https://pan.quark.cn/",
    "user-agent": userAgent || DEFAULT_UA,
  };
  if (cookie) headers.cookie = cookie;
  // 调用方自定义头（如转存用的 x-clouddrive-st）必须**覆盖**默认值
  if (extraHeaders && typeof extraHeaders === "object") {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v === undefined || v === null) continue;
      headers[String(k).toLowerCase()] = String(v);
    }
  }
  let payload = null;
  if (body !== null && body !== undefined) {
    payload = JSON.stringify(body);
    headers["content-type"] = "application/json";
  }

  const res = await fetchWithRetry({
    url, method, headers, body: payload, timeoutMs, retries, fetchImpl, sleep,
  });

  // 先尝试解析 JSON —— **即使 HTTP 是错误码，也要读出信封里的业务 code**：
  // 夸克用「HTTP 404 + code 41006」表达「分享不存在」，只看 HTTP 状态会误判。
  let parsed = null;
  let parseFailed = false;
  try {
    parsed = JSON.parse(res.text);
  } catch {
    parseFailed = true;
  }
  const businessCode =
    parsed && typeof parsed === "object"
      ? (parsed.code !== undefined ? parsed.code : parsed.status)
      : undefined;
  const businessMessage =
    parsed && typeof parsed === "object" && parsed.message ? String(parsed.message) : "";

  if (res.status === 401 || res.status === 403) {
    const e = makeError(3, "登录态失效或缺失（HTTP " + res.status + "）：夸克接口拒绝了本次请求");
    e.httpStatus = res.status;
    e.remoteCode = businessCode;
    e.remoteMessage = businessMessage;
    throw e;
  }
  if (res.status === 429) {
    const e = makeError(11, "请求被限流（HTTP 429）");
    e.httpStatus = res.status;
    e.remoteCode = businessCode;
    e.remoteMessage = businessMessage;
    throw e;
  }
  if (res.status < 200 || res.status >= 300) {
    const e = makeError(
      res.status === 404 ? 6 : 4,
      "夸克接口返回 HTTP " + res.status + (businessMessage ? "（" + scrubText(businessMessage) + "）" : "")
    );
    e.httpStatus = res.status;
    e.remoteCode = businessCode;
    e.remoteMessage = businessMessage;
    throw e;
  }

  if (parseFailed) {
    const e = makeError(14, "夸克接口返回的不是 JSON（可能是登录页或风控页）");
    e.httpStatus = res.status;
    e.bodyPreview = scrubText(res.text.slice(0, 200));
    throw e;
  }
  if (!parsed || typeof parsed !== "object") {
    const e = makeError(14, "夸克接口返回体不是对象");
    e.httpStatus = res.status;
    throw e;
  }

  // 统一信封：code === 0（或 status === 200 且无 code）视为成功。
  const code = parsed.code !== undefined ? parsed.code : parsed.status;
  const ok = code === 0 || code === 200 || code === undefined;
  if (!ok && !(allowCode && allowCode.includes(code))) {
    const e = makeError(
      4,
      "夸克接口返回错误：code=" + String(code) +
        (parsed.message ? " message=" + scrubText(String(parsed.message)) : "")
    );
    e.remoteCode = code;
    e.remoteMessage = parsed.message ? scrubText(String(parsed.message)) : "";
    throw e;
  }

  return {
    data: parsed.data !== undefined ? parsed.data : parsed,
    raw: parsed,
    status: res.status,
    elapsedMs: res.elapsedMs,
  };
}

module.exports = {
  DEFAULT_BASE_URL,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_RETRIES,
  COMMON_QUERY,
  DEFAULT_UA,
  RETRYABLE_STATUS,
  buildUrl,
  apiRequest,
  fetchWithRetry,
  backoffMs,
  makeError,
};
