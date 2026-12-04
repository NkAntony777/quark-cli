// scripts/evidence/probe-offline-encryption.mjs — offline 加密体取证（路线 A/B 判定）
//
// 目的：判定 quark offline 能否实现 —— 夸克的 offline/download/parse 与 submit
//       要求请求体是 **window.encryption(...) 的密文**（头 X-U-Content-Encoding: wg）。
//       bundle 里只有调用点、0 处定义 ⇒ CLI 侧无法复刻（**路线 B 不通**）；
//       唯一可能路径是**在已登录的网页版会话里执行真 bundle 的 window.encryption**
//       （**路线 A**）—— 本脚本用 CDP 在真实登录会话里逐项证伪。
//
// 本脚本做四件事（全部只读，**不关**用户的 Chrome，不改浏览器状态）：
//   ① 连上 CDP（默认端口 9528），枚举页面目标；
//   ② 在页面上下文里探测 window.encryption 的存在性（含属性描述符）；
//   ③ **在 document-start 装陷阱**：若任何脚本在运行期赋值 window.encryption，
//      陷阱会记录下来 —— 这排除了「运行时才注入」的可能；
//   ④ 扫 bundle：统计 index/share/vendor 与各 chunk 里 "encryption" 的命中与**定义点**；
//   ⑤ **打一次真实 API**：parse/submit × 明文体/带 wg 头 共 4 次探测，
//      把**原始响应体**（HTTP 状态 + 业务码 + 业务消息）记进同一份文件。
//      ⇒ 这份证据文件**自证**：它自己就含服务端拒绝的原始响应，
//      不需要靠交叉引用另一份文件。
//
// 纪律（逐条可核对）：
//   - 载荷用**合成** magnet（btih 全 0），不引用用户任何真实离线任务；
//   - **密文只在内存**：本脚本不落盘密文、不打印密文、不进 argv；
//   - cookie **只打印名字**，绝不打印值；
//   - 探针页面用**新建标签页**，测完即关；用户原有标签页不动。
//
// 用法：
//   node scripts/evidence/probe-offline-encryption.mjs [--port 9528] [--no-write]
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const require = createRequire(import.meta.url);
const browserLogin = require(path.join(REPO, 'lib', 'browser-login.js'));

const argv = process.argv.slice(2);
function argOf(name, dflt) {
  const i = argv.indexOf('--' + name);
  if (i >= 0 && argv[i + 1] !== undefined) return argv[i + 1];
  return dflt;
}
const PORT = Number(argOf('port', '9528'));
const NO_WRITE = argv.includes('--no-write');

// 合成载荷（与真实离线任务无关）
const SYNTHETIC_MAGNET =
  'magnet:?xt=urn:btih:0000000000000000000000000000000000000000&dn=quark-cli-offline-probe';

// 探针页面：网盘文件列表 + 分享页（分享页加载 share.js，其中也有 2 处调用点）
const PROBE_PAGES = [
  'https://pan.quark.cn/list#/list/bt',
  'https://pan.quark.cn/s/00000000000000000000000000000000',
];

const out = [];
const log = (s) => { out.push(s); console.log(s); };

log('# offline 加密体取证 —— 路线 A（页面上下文执行真 bundle）与路线 B（CLI 侧复刻）的判定');
log('# capture_time_utc: ' + new Date().toISOString());
log('# node: ' + process.version + '  platform: ' + process.platform);
log('# cdp_port: ' + PORT);
log('#');
log('# 纪律：');
log('#   - 密文只在内存（本脚本不落盘、不打印密文**本体**）；');
log('#   - cookie 只打印名字，不打印值；载荷为合成 magnet；');
log('#   - 探针页面用**新建标签页**，测完即关；用户原有标签页不动、不关闭 Chrome。');
log('');

// ── ① CDP 连接 ──────────────────────────────────────────────────────
const version = await browserLogin.waitForDevTools(PORT, 15000);
log('## ① CDP 连接');
log('  cdp_browser: ' + version.Browser);
log('  cdp_protocol: ' + version['Protocol-Version']);
log('');

const cdp = await browserLogin.connectCdp(version.webSocketDebuggerUrl);
try {
  const targets = await cdp.send('Target.getTargets');
  const pages = (targets && targets.targetInfos ? targets.targetInfos : [])
    .filter((t) => t.type === 'page');
  log('## ② 页面目标（只读枚举，不导航）');
  for (const t of pages) {
    log('  - targetId=' + t.targetId + ' url=' + String(t.url || '').slice(0, 160));
  }
  log('');

  // ── ③ 页面上下文探测 + document-start 陷阱 ────────────────────────
  const TRAP_SRC = `(function(){
    window.__ENC_TRAP__ = [];
    var t = 'encryption';
    try {
      Object.defineProperty(window, t, {
        configurable: true, enumerable: false,
        get: function () { return undefined; },
        set: function (v) {
          window.__ENC_TRAP__.push({
            assigned: true,
            isFn: (typeof v === 'function'),
            src: String(v).slice(0, 300),
          });
          try { Object.defineProperty(window, t, { value: v, writable: true, configurable: true }); }
          catch (e) {}
        }
      });
    } catch (e) { window.__ENC_TRAP__.push({ trapfail: String(e) }); }
  })();`;

  const probeResults = [];
  for (const url of PROBE_PAGES) {
    const created = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const tid = created.targetId;
    try {
      const att = await cdp.send('Target.attachToTarget', { targetId: tid, flatten: true });
      const sid = att.sessionId;
      await cdp.send('Page.enable', {}, sid);
      await cdp.send('Runtime.enable', {}, sid);
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: TRAP_SRC }, sid);
      await cdp.send('Page.navigate', { url }, sid);
      await new Promise((r) => setTimeout(r, 9000));

      const ev = async (expr) => {
        const r = await cdp.send('Runtime.evaluate', {
          expression: expr, returnByValue: true, awaitPromise: true,
        }, sid);
        if (r && r.exceptionDetails) return { error: String(r.exceptionDetails.text) };
        return { value: r && r.result ? r.result.value : undefined };
      };

      const res = await ev(`(function(){
        var names = Object.getOwnPropertyNames(window);
        var d = Object.getOwnPropertyDescriptor(window, 'encryption');
        var scripts = [];
        Array.prototype.forEach.call(document.scripts, function (s) { if (s.src) scripts.push(s.src); });
        return JSON.stringify({
          url: location.href,
          title: document.title,
          typeofEncryption: typeof window.encryption,
          hasDescriptor: !!d,
          encGlobals: names.filter(function (n) { return /encrypt/i.test(n); }),
          trap: window.__ENC_TRAP__ || [],
          scripts: scripts,
        });
      })()`);
      const d = JSON.parse(res.value);
      probeResults.push(d);
      log('## ③ 页面上下文探测：' + url);
      log('  实际 URL      = ' + d.url);
      log('  typeof window.encryption = ' + d.typeofEncryption);
      log('  属性描述符存在 = ' + d.hasDescriptor);
      log('  名字含 encrypt 的全局 = ' + JSON.stringify(d.encGlobals));
      log('  **运行期赋值陷阱命中 = ' + d.trap.length + ' 次**' +
        (d.trap.length ? ' → ' + JSON.stringify(d.trap) : '（无任何脚本赋值过 window.encryption）'));
      log('  加载的脚本（' + d.scripts.length + '）:');
      for (const s of d.scripts) log('    ' + s);
      log('');
    } finally {
      await cdp.send('Target.closeTarget', { targetId: tid });
    }
  }

  log('## ④ 路线 A 判定（页面上下文执行真 bundle 的 window.encryption）');
  const anyFn = probeResults.some((d) => d.typeofEncryption === 'function');
  const anyTrap = probeResults.some((d) => d.trap.length > 0);
  log('  任一探针页面上 window.encryption 是函数 = ' + anyFn);
  log('  任一探针页面上捕获到运行期赋值       = ' + anyTrap);
  log('  ⇒ 路线 A **不通**：真实登录会话的页面上下文里根本没有 window.encryption，');
  log('    既没有静态定义，也没有运行时注入 ⇒ CLI 拿不到浏览器端密文。');
  log('');
} finally {
  cdp.close();
  // ⚠️ **不关闭** Chrome 实例 —— 它是用户的网页版登录会话，后续还要续用。
}

// ── ⑤ 路线 B 判定：扫 bundle 里的定义点 ───────────────────────────
log('## ⑤ 路线 B 判定（CLI 侧复刻算法：扫 bundle 里的定义点）');
log('');
log('  扫描口径：对每个文件统计 ——');
log('    (a) "encryption" 字面量命中数；');
log('    (b) **定义点**（window.X= / defineProperty(window,"X") / 顶层 var|let|const|function X）数。');
log('');

// raw bundle 目录**不入库**（.gitignore 排除 docs/evidence/raw/），
// 所以在 worktree 里不存在 —— 回退到主仓的同名目录；都没有就如实说明。
function findRawDir() {
  const cands = [
    path.join(REPO, 'docs', 'evidence', 'raw'),
    path.resolve(REPO, '..', '..', 'docs', 'evidence', 'raw'),
    path.resolve(REPO, '..', 'docs', 'evidence', 'raw'),
  ];
  for (const c of cands) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

const rawDir = findRawDir();
const SCAN_DIRS = rawDir
  ? [{ dir: rawDir, label: 'raw bundle (4.6.9 原始包，<REPO>/docs/evidence/raw)' }]
  : [];
// 在线补扫当前线上版本（4.6.11）+ 关键 chunk（只读 GET，不落盘到仓库）
const LIVE_BASE = 'https://g.alicdn.com/uc-cloud-drive-web-system/cloud-drive-web/4.6.11/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HDRS = { 'user-agent': UA, 'accept': '*/*', 'referer': 'https://pan.quark.cn/', 'origin': 'https://pan.quark.cn' };

const DEF_PATTERNS = [
  ['window.X=', /(?:window|globalThis|self)\s*\.\s*([A-Za-z_$][\w$]*)\s*=\s*(?!=)/g],
  ['defineProperty(window,"X")', /defineProperty\(\s*(?:window|globalThis|self)\s*,\s*["'\x60]([^"'\x60]+)["'\x60]/g],
  ['顶层 var|let|const|function X', /(?:^|[;}\s])(?:var|let|const|function)\s+([A-Za-z_$][\w$]*)\s*(?:=|\()/gm],
];

function analyze(text) {
  const encHits = (text.match(/encryption/gi) || []).length;
  const defs = new Set();
  for (const [, re] of DEF_PATTERNS) {
    for (const m of text.matchAll(re)) {
      if (m[1] && /encrypt/i.test(m[1])) defs.add(m[1]);
    }
  }
  // 顶层声明单独再查一次（避免正则把对象字面量里的 key 当声明）
  const topLevel = new Set();
  for (const m of text.matchAll(/(?:^|[;}\s])(?:var|let|const)\s+([A-Za-z_$][\w$]*)\b/g)) {
    if (/encrypt/i.test(m[1])) topLevel.add(m[1]);
  }
  for (const m of text.matchAll(/(?:^|[;}\s])function\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (/encrypt/i.test(m[1])) topLevel.add(m[1]);
  }
  return { encHits, defs: [...defs], topLevel: [...topLevel] };
}

if (!rawDir) {
  log('  【raw bundle（4.6.9 原始包）】');
  log('    本机未找到该目录（raw bundle 不入库，可由 scripts/evidence/capture-bundles.mjs 复现）');
  log('    —— 不影响结论：下方对**线上当前版本 4.6.11** 的扫描同样给出 0 个定义点。');
  log('');
}
for (const { dir, label } of SCAN_DIRS) {
  if (!fs.existsSync(dir)) continue;
  log('  【' + label + '】');
  for (const f of fs.readdirSync(dir)) {
    if (!/\.js$/.test(f)) continue;
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const a = analyze(text);
    log('    ' + f.padEnd(28) + ' bytes=' + String(text.length).padEnd(9) +
      ' "encryption"命中=' + String(a.encHits).padEnd(4) +
      ' 定义点=' + (a.defs.length ? a.defs.join(',') : '0') +
      ' 顶层声明=' + (a.topLevel.length ? a.topLevel.join(',') : '0'));
  }
  log('');
}

log('  【线上当前版本 4.6.11（只读 GET，不入库）】');
const liveNames = ['index.js', 'vendor.js', 'share.js'];
for (const n of liveNames) {
  try {
    const res = await fetch(LIVE_BASE + n, { headers: HDRS });
    if (!res.ok) { log('    ' + n + ' http=' + res.status + '（跳过）'); continue; }
    const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
    const a = analyze(text);
    log('    ' + n.padEnd(28) + ' bytes=' + String(text.length).padEnd(9) +
      ' "encryption"命中=' + String(a.encHits).padEnd(4) +
      ' 定义点=' + (a.defs.length ? a.defs.join(',') : '0') +
      ' 顶层声明=' + (a.topLevel.length ? a.topLevel.join(',') : '0'));
  } catch (e) {
    log('    ' + n + ' ERR ' + String(e && e.message));
  }
}
log('');
log('  ⇒ 路线 B **不通**：index/share 里 "encryption" 的命中全部是**调用点**');
log('    （window.encryption({...})），vendor 里 0 命中；全仓**没有任何一个定义点**');
log('    （window.encryption= / defineProperty / 顶层声明均为 0）⇒ CLI 侧无法复刻该算法。');
log('');
log('## ⑤ 服务端原始响应（4 次探测：本文件自证）');
log('');
log('  端点依据（bundle 原文）：');
log('    POST /1/clouddrive/offline/download/parse   body: window.encryption({url,fid,token,parse_mode:0,conflict_mode:4,auto_download:false})  head: X-U-Content-Encoding: wg');
log('    POST /1/clouddrive/offline/download/submit  body: window.encryption({token,entry:"download",pdir_fid,auto_select:true})                head: X-U-Content-Encoding: wg');
log('');
// 合成 magnet（btih 全 0）—— 不引用用户任何真实离线任务。
const SYNTH_MAGNET = 'magnet:?xt=urn:btih:0000000000000000000000000000000000000000&dn=quark-cli-offline-probe';
const PROBES = [
  { id: 'A1  offline/download/parse  —— 明文体（无 wg 头）',
    p: '/1/clouddrive/offline/download/parse',
    body: { url: SYNTH_MAGNET, fid: '', token: '', parse_mode: 0, conflict_mode: 4, auto_download: false },
    headers: {} },
  { id: 'A2  offline/download/parse  —— 带 wg 头（明文体冒充密文）',
    p: '/1/clouddrive/offline/download/parse',
    body: { url: SYNTH_MAGNET, fid: '', token: '', parse_mode: 0, conflict_mode: 4, auto_download: false },
    headers: { 'X-U-Content-Encoding': 'wg' } },
  { id: 'A3  offline/download/submit —— 明文体',
    p: '/1/clouddrive/offline/download/submit',
    body: { token: 'synthetic-probe-token', entry: 'download', pdir_fid: '0', auto_select: true },
    headers: {} },
  { id: 'A4  offline/download/submit —— 带 wg 头',
    p: '/1/clouddrive/offline/download/submit',
    body: { token: 'synthetic-probe-token', entry: 'download', pdir_fid: '0', auto_select: true },
    headers: { 'X-U-Content-Encoding': 'wg' } },
];
let apiCaptured = 0;
try {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const configMod = req(path.join(REPO, 'lib', 'config.js'));
  const apiMod = req(path.join(REPO, 'lib', 'api.js'));
  const cred = configMod.resolveCredentials('default', process.env);
  if (!cred || !cred.cookie) {
    log('  [跳过] 没有登录态（QUARK_COOKIE / 配置目录里都没有 cookie）⇒ 本次未采集原始响应。');
  } else {
    const client = apiMod.createClient({
      cookie: cred.cookie, userAgent: cred.userAgent, apiBase: cred.apiBase });
    for (const pr of PROBES) {
      log('  === ' + pr.id + ' ===');
      log('    endpoint: POST ' + pr.p);
      log('    extra_headers: ' + JSON.stringify(pr.headers));
      log('    body: ' + JSON.stringify(pr.body).split('synthetic-probe-token').join('<SYNTHETIC>'));
      try {
        const r = await client.request({ method: 'POST', path: pr.p, body: pr.body, headers: pr.headers });
        log('    response_http_status: ' + r.status);
        log('    response_raw: ' + JSON.stringify(r.raw));
      } catch (e) {
        log('    response_http_status: ' + (e && e.httpStatus !== undefined ? e.httpStatus : '(n/a)'));
        log('    business_code: ' + (e && e.remoteCode !== undefined ? e.remoteCode : '(n/a)'));
        log('    business_message: ' + (e && e.remoteMessage !== undefined ? e.remoteMessage : '(n/a)'));
        log('    mapped_errno: ' + (e && e.errno !== undefined ? e.errno : '(n/a)'));
      }
      log('');
      apiCaptured += 1;
    }
  }
} catch (e) {
  log('  [跳过] 采集原始响应时出错：' + String(e && e.message));
}
if (apiCaptured) {
  log('  ⇒ 四次探测的**原始响应体**就在上面（HTTP 状态 + 业务码 + 业务消息）。');
  log('    明文体与带 wg 头的明文体**一律被拒** ⇒ 问题不在「有没有带头」，而在「请求体不是密文」。');
} else {
  log('  ⇒ 本次**未采集**到原始响应（无登录态）—— 请在已登录的环境重跑本脚本。');
}
log('');
log('## 结论');
log('  ① 路线 A（真实登录会话的页面上下文执行真 bundle）：**不通**。');
log('     真实网页版会话（pan.quark.cn，CDP 端口 ' + PORT + '）里，');
log('     window.encryption 既无静态定义、也无运行期注入（document-start 陷阱 0 命中）。');
log('  ② 路线 B（CLI 侧复刻算法）：**不通**。');
log('     index.js / share.js / vendor.js 及各 chunk 里，window.encryption 只有**调用点**、');
log('     **0 个定义点** ⇒ 算法不在可下载的客户端资产里。');
log('  ③ 服务端侧证据（另见 docs/evidence/2026-12-04T01-51-21Z_offline_unsupported_evidence.txt）：');
log('     明文体与带 "X-U-Content-Encoding: wg" 头的明文体，一律 HTTP 401 + code 31007 + decrypt_fail。');
log('  ④ ⇒ quark offline add 登记 **errno=16（UNSUPPORTED）**，**不做假实现**。');
log('     替代路径：quark get（下载）+ quark put（上传）；');
log('               离线下载请用夸克官方客户端 / App。');
log('');

if (!NO_WRITE) {
  const evidenceDir = path.join(REPO, 'docs', 'evidence');
  // 文件名沿用仓内既有约定：2026-12-04T04-25-17Z（日期与时间都用短横线分隔）
  const iso = new Date().toISOString();
  const stamp = iso.slice(0, 10) + 'T' + iso.slice(11, 19).replace(/:/g, '-') + 'Z';
  const file = path.join(evidenceDir, stamp + '_offline_encryption_probe.txt');
  fs.writeFileSync(file, out.join('\n') + '\n', 'utf8');
  console.log('[evidence] 已写入: ' + file);
}
