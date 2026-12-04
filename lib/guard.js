// lib/guard.js — 安全护栏（写操作 / 上传 / 危险路径 / 用户正则）
//
// 为什么需要（**后续一切写操作的地基**）：
//   (1) 用户提供的**正则**直接交给 RegExp —— 灾难性回溯（ReDoS）能把 CLI 卡死；
//       可达路径真实存在：`quark search --regex` 的输入是**远端文件名**（远端可控）。
//   (2) 把**凭证文件**上传到网盘（可被分享/他人下载）＝ 凭证外泄；
//       把下载内容**写入**凭证文件 ＝ 凭证被覆盖。
//   (3) 删除**网盘根目录** —— 一条命令抹掉整个网盘的文件视图。
//
// 护栏口径：**宁可拒绝并说清原因**，不做「猜测用户意图」。
//
// 与 bdp 的关系：形态对齐（同名函数、同款判定口径），但**独立实现** ——
// 按约定不抽跨项目共享库，只对齐形状。

"use strict";

const path = require("node:path");
const { Worker } = require("node:worker_threads");
const paths = require("./paths");

// ── 本地敏感文件名 ─────────────────────────────────────────────────
//
// 这些文件里装的是**凭证或身份**：cookie 配置、npm token、SSH 私钥、云凭据。
// 一旦被上传到网盘（可被分享）或被下载覆盖到本地，等于凭证外泄。
const SENSITIVE_BASENAMES = new Set([
  "config.json",        // quark-cli 自己的配置（cookie）
  ".env",
  ".env.local",
  ".npmrc",
  ".netrc",
  ".git-credentials",
  "credentials",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  ".bash_history",
  ".zsh_history",
  ".pem",
  ".key",
]);

/**
 * 绝对化一个本地路径（不要求它存在）。
 * @param {string} p
 * @returns {string}
 */
function absLocal(p) {
  try {
    return path.resolve(String(p == null ? "" : p));
  } catch {
    return String(p == null ? "" : p);
  }
}

/**
 * 路径是否位于 base 之下（含 base 本身）—— Windows 下大小写不敏感。
 * @param {string} base
 * @param {string} target
 * @returns {boolean}
 */
function isUnder(base, target) {
  if (!base || !target) return false;
  const norm = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
  const b = norm(path.resolve(base));
  const t = norm(path.resolve(target));
  if (t === b) return true;
  return t.startsWith(b + path.sep);
}

/**
 * 这个本地路径是不是「敏感文件」？
 *
 * 判定（2026-12-04 P1-2 修复后细化到**文件/子目录级**）：
 *   (1) 文件名在敏感名单里（config.json / .env / id_rsa …）—— 任何位置都敏感；
 *   (2) 落在**浏览器会话目录**里（web-profile / browser-profile）；
 *   (3) 落在**配置目录**里 —— 但**中转区（staging/）除外**：
 *       它是 CLI 自己的临时工作区（cp 的下载中转），不是用户放的凭据。
 *       ⚠️ 之前这里判的是「整个 configDir 一律敏感」，而**默认安装下
 *          configDir 与 homeDir 就是同一个目录** ⇒ cp 的中转文件落在配置目录里
 *          ⇒ 被自己的护栏拒（errno=2）⇒ cp 形同不可用。
 *       现在：中转区**按路径精确豁免**（只豁免 staging/ 这一棵子树），
 *       配置目录里的 **config.json、cookie、浏览器会话、用户自己放的文件**
 *       仍然一律被拒。
 *
 * @param {string} p 本地路径
 * @param {object} [env] 环境变量（供测试注入）
 * @param {object} [opts] { allowStaging: boolean } 是否放行 CLI 自己的中转区
 * @returns {{sensitive:boolean, reason:string}}
 */
function classifyLocalPath(p, env, opts) {
  const target = absLocal(p);
  if (!target) return { sensitive: false, reason: "" };
  const base = path.basename(target).toLowerCase();
  if (SENSITIVE_BASENAMES.has(base)) {
    return { sensitive: true, reason: "文件名属于凭证/身份类敏感文件（" + path.basename(target) + "）" };
  }
  // 浏览器会话目录（web-profile / browser-profile）：里头是登录态，不许覆盖/上传。
  const home = paths.homeDir(env);
  for (const sub of ["web-profile", "browser-profile"]) {
    const dir = path.join(home, sub);
    if (isUnder(dir, target)) {
      return { sensitive: true, reason: "位于浏览器会话目录内（" + dir + "）" };
    }
  }
  // ⚠️ 中转区豁免：只在**调用方明确说这是 CLI 内部中转**时才放行
  //    （cp 的下载腿）。用户可见的下载目标（-o 指定的路径）**不走这条路**，
  //    仍按下面的配置目录规则被拦。
  if (opts && opts.allowStaging === true) {
    const staging = paths.stagingDir(env);
    if (isUnder(staging, target)) {
      return { sensitive: false, reason: "" };
    }
  }
  // 配置目录本体（含 config.json）：都不许被覆盖/上传。
  const cfgDir = paths.configDir(env);
  if (isUnder(cfgDir, target)) {
    return { sensitive: true, reason: "位于 quark-cli 的配置目录内（" + cfgDir + "）" };
  }
  return { sensitive: false, reason: "" };
}

/**
 * 护栏(1)：拒绝把本地敏感文件**上传**（凭证外泄）。
 * @param {string} p
 * @param {object} [env] 环境变量（供测试注入）
 * @param {object} [opts] { allowStaging: boolean } 是否放行 CLI 自己的中转区
 * @throws {Error} 带 reason="sensitive-local-upload"
 */
function assertSafeLocalUpload(p, env, opts) {
  const c = classifyLocalPath(p, env, opts);
  if (!c.sensitive) return true;
  const e = new Error(
    "拒绝上传敏感本地文件：" + c.reason + "（" + p + "）。" +
      "上传会把它复制到网盘（可被分享/他人下载），等于凭证外泄。"
  );
  e.errno = 2;
  e.reason = "sensitive-local-upload";
  e.path = String(p);
  throw e;
}

/**
 * 护栏(2)：拒绝把下载内容**写入**本地敏感文件（覆盖凭证）。
 * @param {string} p
 * @param {object} [env] 环境变量（供测试注入）
 * @param {object} [opts] { allowStaging: boolean } 是否放行 CLI 自己的中转区
 * @throws {Error} 带 reason="sensitive-local-write"
 */
function assertSafeLocalWrite(p, env, opts) {
  const c = classifyLocalPath(p, env, opts);
  if (!c.sensitive) return true;
  const e = new Error(
    "拒绝写入敏感本地路径：" + c.reason + "（" + p + "）。" +
      "下载会覆盖它，导致凭证/身份文件被网盘内容替换。"
  );
  e.errno = 2;
  e.reason = "sensitive-local-write";
  e.path = String(p);
  throw e;
}

/**
 * 护栏(3)：拒绝删除网盘根目录。
 * @param {string} remotePath
 * @throws {Error} 带 reason="root-path"
 */
function assertNotRootRemotePath(remotePath) {
  const raw = String(remotePath == null ? "" : remotePath).trim();
  const normalized = raw.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normalized === "") {
    const e = new Error(
      "拒绝删除网盘根目录（/）。删根会清空整个网盘的文件视图，无法撤销。" +
        "请指定具体的文件或子目录路径。"
    );
    e.errno = 2;
    e.reason = "root-path";
    e.path = raw;
    throw e;
  }
  return true;
}

// ── 正则护栏（ReDoS）─────────────────────────────────────────────────

/** 用户正则的长度上限 —— 超过基本不是「搜索」，而是攻击。 */
const MAX_USER_REGEX_LENGTH = 1000;

/**
 * 检测「灾难性回溯」特征 —— **两类**：
 *
 * A. 嵌套量词：被量词修饰的分组里**又含量词**（(.+)+ / (a*)* / (a+)+）。
 * B. 同层重叠交替 + 外层量词：分组里有 |，且**至少两个分支能匹配同一个串**，
 *    分组又被量词修饰（(a|a)*b / (a|ab)*b / (a|)*b）。
 *
 * 为什么 B 必须单独查：只查 A 会放行 `(a|a)*b` —— 它对 'a'*50+'c' 的匹配
 * 实测耗时 87 秒（进程卡死）。可达路径真实存在：search --regex 的输入是远端文件名。
 *
 * @param {string} pattern
 * @returns {boolean} true = 有回溯风险
 */
function hasNestedQuantifier(pattern) {
  const src = String(pattern == null ? "" : pattern);
  const stack = [];
  let inClass = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") {
      i++; // 跳过被转义的字符
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      continue;
    }
    if (ch === "(") {
      stack.push({ start: i + 1, hasQuant: false, altPos: [] });
      continue;
    }
    if (ch === ")") {
      const g = stack.pop();
      if (!g) continue;
      const next = src[i + 1];
      const quantified = !!next && "*+{".indexOf(next) >= 0;
      if (g.hasQuant && quantified) return true;
      if (quantified && g.altPos.length > 0) {
        const body = src.slice(g.start, i);
        const branches = splitTopLevelAlternation(body, g.altPos);
        if (hasOverlappingBranches(branches.parts)) return true;
      }
      if (stack.length) {
        if (g.hasQuant) stack[stack.length - 1].hasQuant = true;
        if (g.altPos.length > 0) {
          const inner = splitTopLevelAlternation(src.slice(g.start, i), g.altPos);
          stack[stack.length - 1].altPos.push.apply(stack[stack.length - 1].altPos, inner.positions);
        }
      }
      continue;
    }
    if (ch === "|") {
      if (stack.length) {
        const g = stack[stack.length - 1];
        g.altPos.push(i - g.start);
      }
      continue;
    }
    if ("*+?".indexOf(ch) >= 0) {
      if (stack.length) stack[stack.length - 1].hasQuant = true;
      continue;
    }
    if (ch === "{") {
      const close = src.indexOf("}", i);
      if (close > 0 && /^\{\d+(,\d*)?\}$/.test(src.slice(i, close + 1))) {
        if (stack.length) stack[stack.length - 1].hasQuant = true;
        i = close;
      }
      continue;
    }
  }
  return false;
}

/**
 * 按已记录的顶层 `|` 位置切分分组体 ⇒ 各分支文本。
 * @param {string} body
 * @param {number[]} altPos
 * @returns {{parts:string[], positions:number[]}}
 */
function splitTopLevelAlternation(body, altPos) {
  const parts = [];
  const positions = [];
  let prev = 0;
  for (const pos of altPos) {
    parts.push(body.slice(prev, pos));
    positions.push(prev);
    prev = pos + 1;
  }
  parts.push(body.slice(prev));
  return { parts, positions };
}

/**
 * 判断一组分支里是否存在**可匹配同一个串**的分支（重叠）。
 *
 * 口径（保守但有界）：
 *   · 任一分支能匹配空串 ⇒ 与任何分支都重叠；
 *   · 两个分支的**字面前缀**相同（其中一个是另一个的前缀）⇒ 重叠；
 *   · 两个分支的**首字符集**有交集 ⇒ 视为重叠（无法静态排除歧义）。
 *
 * 宁可误杀也不放过：(a|a)*b 这类形态实测能把匹配拖到 87 秒。
 * @param {string[]} branches
 * @returns {boolean}
 */
function hasOverlappingBranches(branches) {
  const list = (branches || []).map((b) => String(b));
  if (list.length < 2) return false;
  if (list.some((b) => canMatchEmpty(b))) return true;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i];
      const b = list[j];
      const pa = literalPrefix(a);
      const pb = literalPrefix(b);
      if (pa && pb && (pa === pb || pa.startsWith(pb) || pb.startsWith(pa))) return true;
      const fa = firstCharSet(a);
      const fb = firstCharSet(b);
      if (fa === "*" || fb === "*") return true;
      if (fa && fb && intersects(fa, fb)) return true;
    }
  }
  return false;
}

/** 分支能否匹配空串？ */
function canMatchEmpty(branch) {
  const s = String(branch);
  if (s === "") return true;
  const rest = s.replace(/\*|\?|\{0(,\d*)?\}/g, "");
  return rest.trim() === "";
}

/** 分支的字面前缀（连续的普通字符），取不到返回 "" */
function literalPrefix(branch) {
  const m = String(branch).match(/^[A-Za-z0-9_]+/);
  return m ? m[0] : "";
}

/** 分支可能的首字符集合；无法判定时返回 "*"（任意） */
function firstCharSet(branch) {
  const s = String(branch);
  if (s === "") return "";
  const m = s.match(/^\[([^\]]*)\]/);
  if (m) return m[1];
  const lit = s.match(/^[A-Za-z0-9_]/);
  if (lit) return lit[0];
  return "*";
}

/** 两个字符集合是否有交集 */
function intersects(a, b) {
  for (const ch of a) {
    if (b.indexOf(ch) >= 0) return true;
  }
  return false;
}

/**
 * 护栏(4)：编译用户正则前先做安全检查。
 * @param {string} pattern
 * @param {string} [flags]
 * @returns {RegExp}
 * @throws {Error} 危险正则 / 超长；语法错误继续以 SyntaxError 抛出
 */
function safeUserRegExp(pattern, flags) {
  const raw = String(pattern == null ? "" : pattern);
  if (raw.length > MAX_USER_REGEX_LENGTH) {
    const e = new Error(
      "正则过长（" + raw.length + " 字符，上限 " + MAX_USER_REGEX_LENGTH + "）。"
    );
    e.errno = 2;
    e.reason = "regex-too-long";
    throw e;
  }
  if (hasNestedQuantifier(raw)) {
    const e = new Error(
      "正则存在灾难性回溯风险（嵌套量词或重叠交替，如 (.+)+ / (a|a)*b）—— " +
        "会让匹配耗时指数级增长。请改写为无嵌套量词的等价形式。"
    );
    e.errno = 2;
    e.reason = "regex-redos";
    throw e;
  }
  try {
    return new RegExp(raw, flags || "");
  } catch (err) {
    // 语法错误必须继续以 **SyntaxError** 抛出 —— 调用方靠 instanceof 区分
    // 「正则写错了」与「别的问题」。换成普通 Error 会让那些断言失效。
    const e = new SyntaxError(
      "正则语法错误：" + (err && err.message ? err.message : String(err))
    );
    e.errno = 2;
    e.reason = "regex-syntax";
    throw e;
  }
}

// ── 正则执行的超时兜底 ───────────────────────────────────────────────
//
// 为什么静态启发式不够：真实的 ReDoS 形态千变万化，静态分析必然有漏网 ——
// 而漏网的代价是**进程被卡死**。所以再加一层**执行超时**：
// 把匹配放进 worker 线程，主线程设硬性截止时间，超时即 terminate worker。
//
// 只对**用户正则**启用：内部正则不受影响。

/** 用户正则的单次执行超时（毫秒）—— 可用 QUARK_REGEX_TIMEOUT_MS 调整。 */
const REGEX_TIMEOUT_MS = (() => {
  const n = parseInt(process.env.QUARK_REGEX_TIMEOUT_MS, 10);
  return Number.isFinite(n) && n > 0 ? n : 2000;
})();

const WORKER_SRC = [
  "const {parentPort,workerData}=require('node:worker_threads');",
  "try{const re=new RegExp(workerData.source,workerData.flags);",
  "parentPort.postMessage({ok:true,matched:re.test(workerData.input)});}",
  "catch(e){parentPort.postMessage({ok:false,error:String(e&&e.message||e)});}",
].join("");

/**
 * 批量版 worker 源码：一个 worker 测一批字符串，返回布尔数组。
 *
 * 为什么单独一份而不是给 WORKER_SRC 加分支：批量路径要传数组、
 * 单条路径传字符串 —— 分支会让两份逻辑互相污染，而批量路径是热路径
 * （扫 2000 个文件名），值得单独一份最简实现。
 */
const BATCH_WORKER_SRC = [
  "const {parentPort,workerData}=require('node:worker_threads');",
  "try{const re=new RegExp(workerData.source,workerData.flags);",
  "const out=[];for(const s of workerData.inputs) out.push(re.test(s));",
  "parentPort.postMessage({ok:true,matches:out});}",
  "catch(e){parentPort.postMessage({ok:false,error:String(e&&e.message||e)});}",
].join("");

/**
 * 在 worker 里跑一次用户正则匹配，带硬超时。
 *
 * @param {string} source 正则源码
 * @param {string} input 待测字符串
 * @param {object} [opts] { flags, timeoutMs }
 * @returns {Promise<boolean>}
 * @throws {Error} 超时（reason="regex-timeout"）或执行错误
 */
function testUserRegExpSync(source, input, opts = {}) {
  const timeoutMs = opts.timeoutMs === undefined ? REGEX_TIMEOUT_MS : opts.timeoutMs;
  return new Promise((resolve, reject) => {
    let worker = null;
    let settled = false;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      if (worker) {
        try { worker.terminate(); } catch { /* 忽略 */ }
      }
      fn(arg);
    };
    try {
      // 参数走 **workerData**（不是 postMessage）：worker 脚本里读的是 workerData。
      worker = new Worker(WORKER_SRC, {
        eval: true,
        workerData: { source: String(source), flags: opts.flags || "", input: String(input) },
      });
    } catch (e) {
      // worker 不可用时退回主线程（宁可慢也不静默放弃检查）
      try {
        const re = safeUserRegExp(source, opts.flags);
        resolve(re.test(input));
      } catch (err) {
        reject(err);
      }
      return;
    }
    const timer = setTimeout(() => {
      const e = new Error(
        "正则匹配超时（超过 " + timeoutMs + " ms）：该正则可能存在灾难性回溯，已中止。"
      );
      e.errno = 2;
      e.reason = "regex-timeout";
      finish(reject, e);
    }, timeoutMs);
    worker.on("message", (msg) => {
      clearTimeout(timer);
      if (msg && msg.ok) finish(resolve, Boolean(msg.matched));
      else {
        const e = new Error("正则执行失败：" + ((msg && msg.error) || "未知错误"));
        e.errno = 2;
        e.reason = "regex-exec";
        finish(reject, e);
      }
    });
    worker.on("error", (err) => {
      clearTimeout(timer);
      const e = new Error("正则执行失败：" + (err && err.message ? err.message : String(err)));
      e.errno = 2;
      e.reason = "regex-exec";
      finish(reject, e);
    });
    // 参数已随 workerData 传入，无需再 postMessage。
  });
}

/**
 * 在 worker 里跑一次用户正则匹配**一批**输入，带硬超时。
 *
 * 为什么要批量版（而不是逐条调 testUserRegExpSync）：
 *   逐条版每次都要起一个新 worker —— 扫 2000 个文件名就是 2000 次
 *   worker 创建与消息往返，命令会慢到不可用。
 *   批量版**一个 worker 处理全部输入**，只付一次启动成本，
 *   且超时仍然是**整体硬截止**（一旦匹配卡住 ⇒ 整批中止）。
 *
 * @param {string} source 正则源码
 * @param {string[]} inputs 待测字符串数组
 * @param {object} [opts] { flags, timeoutMs }
 * @returns {Promise<boolean[]>} 与 inputs 等长的匹配结果数组
 * @throws {Error} 超时（reason="regex-timeout"）或执行错误
 */
function testUserRegExpBatchSync(source, inputs, opts = {}) {
  const timeoutMs = opts.timeoutMs === undefined ? REGEX_TIMEOUT_MS : opts.timeoutMs;
  const list = Array.isArray(inputs) ? inputs : [];
  if (!list.length) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    let worker = null;
    let settled = false;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      if (worker) {
        try { worker.terminate(); } catch { /* 忽略 */ }
      }
      fn(arg);
    };
    try {
      worker = new Worker(BATCH_WORKER_SRC, {
        eval: true,
        workerData: { source: String(source), flags: opts.flags || "", inputs: list.map(String) },
      });
    } catch (e) {
      // worker 不可用时退回主线程（宁可慢也不静默放弃检查）
      try {
        const re = safeUserRegExp(source, opts.flags);
        resolve(list.map((s) => re.test(s)));
      } catch (err) {
        reject(err);
      }
      return;
    }
    const timer = setTimeout(() => {
      const e = new Error(
        "正则匹配超时（超过 " + timeoutMs + " ms）：该正则可能存在灾难性回溯，已中止。"
      );
      e.errno = 2;
      e.reason = "regex-timeout";
      finish(reject, e);
    }, timeoutMs);
    worker.on("message", (msg) => {
      clearTimeout(timer);
      if (msg && msg.ok) finish(resolve, msg.matches);
      else {
        const e = new Error("正则执行失败：" + ((msg && msg.error) || "未知错误"));
        e.errno = 2;
        e.reason = "regex-exec";
        finish(reject, e);
      }
    });
    worker.on("error", (err) => {
      clearTimeout(timer);
      const e = new Error("正则执行失败：" + (err && err.message ? err.message : String(err)));
      e.errno = 2;
      e.reason = "regex-exec";
      finish(reject, e);
    });
  });
}

module.exports = {
  SENSITIVE_BASENAMES,
  MAX_USER_REGEX_LENGTH,
  REGEX_TIMEOUT_MS,
  testUserRegExpBatchSync,
  absLocal,
  isUnder,
  classifyLocalPath,
  assertSafeLocalUpload,
  assertSafeLocalWrite,
  assertNotRootRemotePath,
  hasNestedQuantifier,
  splitTopLevelAlternation,
  hasOverlappingBranches,
  safeUserRegExp,
  testUserRegExpSync,
};
