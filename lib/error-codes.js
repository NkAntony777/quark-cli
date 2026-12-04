// lib/error-codes.js — 结构化错误码表（CLI 唯一事实来源）
//
// 为什么要结构化：Agent 拿到一句中文散文，没法程序化判断「能不能重试」「下一步该做什么」。
// 抽成表之后，`quark error <code> --json`（离线）与失败信封里的 errorCode
// 返回**同一份结构**，Agent 用同一套判断逻辑即可。
//
// severity 四态（与 bdp 同口径）：
//   "retryable"  瞬时故障，退避重试可能成功（限流、网络抖动、下载中断…）
//   "fatal"      重试无意义，必须用户介入（未登录、分享失效、需要扫码…）
//   "user-error" 请求本身有问题（路径不存在、提取码非法、参数非法…）
//   "unknown"    未登记的错误码
//
// 分层：description（结论，默认下发） vs internalDetail（内部细节，仅 --verbose 下发）。
// 条数口径在 REGISTERED_COUNT 里维护，文案里不要写死数字。

"use strict";

const { scrubText } = require("./sanitize");

const ERRORS = {
  "1": {
    name: "GENERIC_FAILURE",
    severity: "unknown",
    description: "命令失败，但没有更具体的错误码可用。",
    internalDetail: "兜底码：调用方只抛了 Error、没有带 errno 时使用。",
    action: "查看 error 字段的具体描述；若是稳定复现，请附上命令与输出来定位。",
  },
  "2": {
    name: "USAGE_ERROR",
    severity: "user-error",
    description: "命令用法错误（缺少必填参数、未知选项、未知命令）。",
    internalDetail: "参数类错误在进入网络层之前就被拦下 —— 不会产生任何远端副作用。",
    action: "按 --help 的用法修正参数后重试；不要原样重试。",
  },
  "3": {
    name: "NOT_LOGGED_IN",
    severity: "fatal",
    description: "没有登录态（缺少 cookie / cookie 已失效）。夸克接口要求网盘登录 Cookie。",
    internalDetail:
      "登录态来自浏览器登录 pan.quark.cn 后的 Cookie（至少含 __puus 等会话字段），" +
      "存于配置目录 config.json 或环境变量 QUARK_COOKIE。" +
      "本 CLI 不做扫码登录自动化，也不会绕过任何人机校验。",
    action: "用浏览器登录 https://pan.quark.cn/ ，复制 Cookie 后设置 QUARK_COOKIE 或写入配置，再重试。",
  },
  "4": {
    name: "REMOTE_REJECTED",
    severity: "unknown",
    description: "夸克接口返回了业务错误（HTTP 200 但信封里的 code 非 0）。",
    internalDetail: "原始 code / message 会在 error 字段里带出（已脱敏）。",
    action: "按 error 字段里的夸克侧提示处理；若是接口变更，请提交 Issue 附上抓包记录。",
  },
  "5": {
    name: "VERIFY_FAILED",
    severity: "fatal",
    description: "下载校验失败：落盘文件的字节数与网盘元数据声明的大小不一致。",
    internalDetail: "size 校验是硬闸 —— 宁可失败也不要交一个残缺文件。",
    action: "重试下载（可加 --force 丢弃残留分片）；持续失败说明链路不稳定，检查代理与磁盘空间。",
  },
  "6": {
    name: "NOT_FOUND",
    severity: "user-error",
    description: "网盘内路径不存在，或分享已失效 / 已被取消。",
    internalDetail: "网盘路径区分大小写；根目录用 \"/\" 或空串表示。",
    action: "用 quark ls <父目录> 确认路径拼写；分享侧则确认链接是否还有效。",
  },
  "7": {
    name: "EXTRACTION_CODE_ERROR",
    severity: "user-error",
    description: "提取码缺失或格式不合法。",
    internalDetail:
      "本 CLI 的**自加限制**：提取码必须是 **4 位字母或数字**（[A-Za-z0-9]{4}）。" +
      "限制字符集是为了避免空白/控制字符进入 HTTP 请求体。",
    action: "用 --pwd <4位字母数字> 提供提取码；无提取码的分享本 CLI 不支持，请换分享或直接下载。",
  },
  "8": {
    name: "HUMAN_INTERACTION_REQUIRED",
    severity: "fatal",
    description: "需要人工介入：扫码、验证码或人机校验。",
    internalDetail: "本 CLI **不绕过**任何验证码/人机校验；遇到就停下并如实报错。",
    action: "请在浏览器里手工完成登录/验证，把结果（Cookie）交给 CLI 再继续。",
  },
  "9": {
    name: "PARTIAL_FAILURE",
    severity: "unknown",
    description: "批量操作部分失败（有的成功、有的失败）。",
    internalDetail: "批量部分失败同样返回非 0 退出码 —— 不能让调用方把残缺结果当成功。",
    action: "查看逐条结果里 ok=false 的条目，按各自的 errorCode 处理后重试失败项。",
  },
  "10": {
    name: "NETWORK_ERROR",
    severity: "retryable",
    description: "网络请求失败（连接被拒、DNS 失败、超时、TLS 失败）。",
    internalDetail: "已内置有限次退避重试（默认 2 次），仍失败才报这个码。",
    action: "退避几秒后重试；持续失败则检查本机网络、代理与夸克域名可达性。",
  },
  "11": {
    name: "RATE_LIMITED",
    severity: "retryable",
    description: "被夸克限流（HTTP 429 或信封里明确的限流 code）。",
    internalDetail: "短时间内高频请求分享/文件接口会触发。",
    action: "拉长请求间隔（默认退避 1s/2s/4s）后重试；不要并发压接口。",
  },
  "12": {
    name: "DOWNLOAD_URL_EXPIRED",
    severity: "retryable",
    description: "下载直链已过期或被拒绝。",
    internalDetail: "夸克的下载直链是短时效的签名 URL；转存/下载链接需重新获取。",
    action: "重新执行 quark get（会重新取直链）；分片续传时用 --resume。",
  },
  "13": {
    name: "SHARE_EXPIRED",
    severity: "fatal",
    description: "分享链接失效（过期、已被取消、或分享不存在）。",
    internalDetail: "与「提取码错误」区分开：码错是可重试的（换码），分享失效只能换链接。",
    action: "向分享者索取新的链接；不要对同一个失效链接反复重试。",
  },
  "14": {
    name: "API_ENVELOPE_ERROR",
    severity: "unknown",
    description: "夸克接口的返回体不是预期结构（字段缺失 / 类型不对）。",
    internalDetail: "通常意味着接口结构变了，或返回了 HTML 登录页而不是 JSON。",
    action: "用 curl 复现一次同请求并核对返回体；若接口确已变更，请提交 Issue 附上抓包。",
  },
  "15": {
    name: "DOWNLOAD_INTERRUPTED",
    severity: "retryable",
    description: "下载中断（连接断开、写入失败）。",
    internalDetail: "已落盘的分片保留在 .part 文件里，可用 --resume 续传。",
    action: "用 --resume 重试；磁盘满则清理空间后重试。",
  },
  "16": {
    name: "UNSUPPORTED",
    severity: "user-error",
    description: "该能力本 CLI 未实现或被显式禁用。",
    internalDetail: "例如：不代理下载、不镜像正文、不建索引、不做批量内容抓取。",
    action: "换用网盘官方客户端或本 CLI 的其它命令；不要绕过本 CLI 的边界。",
  },
  "17": {
    name: "CANNOT_SAVE_OWN_SHARE",
    severity: "user-error",
    description: "夸克不允许转存**自己创建的分享**（远端 code=41017，文案：无法转存自己分享的文件）。",
    internalDetail:
      "实测（2026-12-04，真实账号）：用本账号创建的分享调用 sharepage/save，鉴权通过后被业务规则拒绝，" +
      "code=41017。夸克前端对同一场景**直接隐藏转存按钮**（前端 bundle 的错误分支 41017 → setShowSaveButton(false)）。" +
      "这不是本 CLI 的限制，是夸克的账号规则。",
    action: "用一个**别的账号**创建的分享来转存；或用夸克客户端直接下载该文件。",
  },
  // ── 远端业务码（2026-12-04 匿名探测实测，见 docs/evidence/）──────────
  "31004": {
    name: "REMOTE_REQUIRE_LOGIN_ALT",
    severity: "fatal",
    description: "夸克要求登录（远端 code=31004，登录态失效的另一个码）。",
    internalDetail:
      "来源：夸克 Web 端 4.6.9 bundle 的请求层静态事实（401 且 code∈[31001,31004] 视为登出），" +
      "**未在真实账号上单独观测到这一码**（实测到的是 31001）。",
    action: "重新登录 https://pan.quark.cn/ 并更新 cookie（QUARK_COOKIE 或 quark login）。",
  },
  "31001": {
    name: "REMOTE_REQUIRE_LOGIN",
    severity: "fatal",
    description: "夸克接口返回 require login（远端 code=31001）—— 登录态缺失或已失效。",
    internalDetail:
      "实测：未带 cookie 请求 /1/clouddrive/file/sort、/member、/config、/share/sharepage/save，" +
      "一律返回 {status:401, code:31001, message:\"require login [guest]\"}。",
    action: "重新登录 https://pan.quark.cn/ 并更新 cookie（QUARK_COOKIE 或 quark login）。",
  },
  "41006": {
    name: "REMOTE_SHARE_NOT_FOUND",
    severity: "fatal",
    description: "夸克接口返回「分享不存在」（远端 code=41006）—— 分享已失效或不存在。",
    internalDetail:
      "实测：POST /1/clouddrive/share/sharepage/token 用不存在的 pwd_id 返回 " +
      "{status:404, code:41006, message:\"分享不存在\"}。",
    action: "向分享者索取新的链接；不要对同一个失效链接反复重试。",
  },
  "14001": {
    name: "REMOTE_BAD_PARAMETER",
    severity: "user-error",
    description: "夸克接口判定参数不合法（远端 code=14001，Bad Parameter）。",
    internalDetail:
      "实测：GET /1/clouddrive/share/sharepage/detail 带不存在的 pwd_id 返回 " +
      "{status:400, code:14001, message:\"Bad Parameter: [分享链接不存在]\"}。",
    action: "核对分享链接与提取码；若接口参数结构变更，请提交 Issue 附上抓包。",
  },
  "41008": {
    name: "REMOTE_NEED_PASSCODE",
    severity: "user-error",
    description: "夸克要求提供访问码（远端 code=41008）—— 提取码缺失或不对。",
    internalDetail: "code=41008 表示该分享需要提取码；提取码错误与分享失效是两回事。",
    action: "用 --pwd <4位字母数字> 提供正确的提取码后重试。",
  },
  "41016": {
    name: "REMOTE_STOKEN_EXPIRED",
    severity: "fatal",
    description: "分享的 stoken 已过期（远端 code=41016）—— 分享侧会话失效。",
    internalDetail: "stoken 由 sharepage/token 换取，有时效；失效后要重新取。",
    action: "重新执行 quark transfer（会重新取 token）；若仍失败，说明分享本身已失效。",
  },
};

/** 已登记的错误码条数（文案里不要写死数字）。 */
const REGISTERED_COUNT = Object.keys(ERRORS).length;

/** errno → 退出码（语义可判定：调用方可以只看退出码就知道该重试还是该让人介入）。 */
const EXIT_CODES = {
  1: 1,
  2: 2,
  3: 3,
  4: 1,
  5: 5,
  6: 6,
  7: 7,
  8: 8,
  9: 9,
  10: 10,
  11: 11,
  12: 12,
  13: 13,
  14: 1,
  15: 15,
  16: 16,
  17: 17,
};

/**
 * 查一条错误码。
 * @param {string|number} code
 * @returns {object|null} 登记记录（不含 errno）
 */
function lookupError(code) {
  if (code === undefined || code === null || code === "") return null;
  const key = String(code).trim();
  if (Object.prototype.hasOwnProperty.call(ERRORS, key)) return ERRORS[key];
  // 负数（兼容 bdp 的负 errno 写法）按绝对值查
  if (/^-\d+$/.test(key)) {
    const abs = key.slice(1);
    if (Object.prototype.hasOwnProperty.call(ERRORS, abs)) return ERRORS[abs];
  }
  return null;
}

/**
 * 把错误码展开成结构化描述（信封里的 errorCode）。
 * @param {string|number} code
 * @param {object} [opts] { verbose: boolean }
 * @returns {object} { errno, name, description, severity, retryable, action, internalDetail? }
 */
function describeError(code, opts = {}) {
  const rec = lookupError(code);
  const errno = Number(code);
  if (!rec) {
    return {
      errno: Number.isFinite(errno) ? errno : null,
      name: "UNREGISTERED_ERROR",
      description: "未登记的错误码（该码不在本 CLI 的错误码表里）。",
      severity: "unknown",
      retryable: false,
      action: "查看 error 字段的具体描述判断；必要时抓包复现后提交 Issue。",
    };
  }
  const out = {
    errno: Number.isFinite(errno) ? errno : null,
    name: rec.name,
    description: scrubText(rec.description),
    severity: rec.severity,
    retryable: rec.severity === "retryable",
    action: scrubText(rec.action),
  };
  if (opts && opts.verbose === true) {
    out.internalDetail = scrubText(rec.internalDetail || "");
  }
  return out;
}

/**
 * 退出码：errno → 进程退出码。未登记的 errno 归到 1。
 * @param {number|string} errno
 * @returns {number}
 */
function exitCodeFor(errno) {
  const n = Number(errno);
  if (!Number.isFinite(n)) return 1;
  return Object.prototype.hasOwnProperty.call(EXIT_CODES, n) ? EXIT_CODES[n] : 1;
}

/**
 * 列出全部已登记的错误码（离线）。
 *
 * 口径与 describeError 一致：默认只给「结论」（name/description/severity/retryable/action），
 * --verbose 才附带 internalDetail —— 内部细节是给排查的人看的，不该默认流进 Agent 上下文。
 *
 * @param {object} [opts] { verbose }
 * @returns {object[]} 每条 { code, errno, name, description, severity, retryable, action, internalDetail? }
 */
function listErrors(opts = {}) {
  const verbose = opts && opts.verbose === true;
  const out = [];
  for (const key of Object.keys(ERRORS)) {
    const rec = ERRORS[key];
    const item = {
      code: key,
      errno: Number(key),
      name: rec.name,
      description: scrubText(rec.description),
      severity: rec.severity,
      retryable: rec.severity === "retryable",
      action: scrubText(rec.action),
    };
    if (verbose) item.internalDetail = scrubText(rec.internalDetail || "");
    out.push(item);
  }
  return out;
}

module.exports = { ERRORS, REGISTERED_COUNT, EXIT_CODES, lookupError, describeError, exitCodeFor, listErrors };
