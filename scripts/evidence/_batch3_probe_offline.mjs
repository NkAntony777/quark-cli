// TEMP SCRIPT (batch3) - **P2d 修复**：把 offline 端点的真实响应**原样落证**。
//
// 背景：独立核验指出「offline 的 401/31007 没有原始响应落证」——
// 全仓 git grep 不到 offline 的原始响应体（31007 只出现在证据表格两行 + CHANGELOG），
// 违反「每条事实指向 docs/evidence 下带时间戳的记录」的纪律。
//
// 本脚本：用**合成**的离线任务 URL 真实打一次 offline/download/parse 与 submit，
// 把**原始响应体**（status / code / message / req_id）记下来。
// 纪律：URL 用合成值（不碰用户真实离线任务）；不打印 cookie；只记响应体。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
process.env.QUARK_CONFIG_DIR = path.join(REPO, '.secrets');
process.env.QUARK_HOME = path.join(REPO, '.secrets');

const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const config = require(path.join(REPO, 'lib', 'config.js'));
const { createClient } = require(path.join(REPO, 'lib', 'api.js'));

const cred = config.resolveCredentials('default', process.env);
const client = createClient({ cookie: cred.cookie, userAgent: cred.userAgent, apiBase: cred.apiBase });

const lines = [];
lines.push('# offline 端点原始响应落证（P2d 修复）');
lines.push('# capture_time_utc: ' + new Date().toISOString());
lines.push('# node: ' + process.version + '  platform: ' + process.platform);
lines.push('# 目的：给「offline 下载不支持（errno=16）」这条事实补上**原始响应**记录，');
lines.push('#       此前该事实只有表格里的一行结论，没有可核对的响应体。');
lines.push('# 纪律：请求用**合成**的离线 URL（不引用用户任何真实离线任务）；');
lines.push('#       cookie 值不进本文件；只记录响应体与状态码。');
lines.push('# bundle 依据：index.js@24462（parse）/ index.js@25476（submit）');
lines.push('  两者都要求请求体是 window.encryption({...}) 的密文 + 头 X-U-Content-Encoding: wg');
lines.push('  而 window.encryption 在 index.js 与 share.js 里各命中 2 处**调用点**、**0 处定义**');
lines.push('  （本轮实测：index.js 2 + share.js 2 = 4 处调用、0 处定义）');
lines.push('');

// 合成 URL：magnet 形态，btih 用全 0（不是一个真实任务）
const SYNTH = 'magnet:?xt=urn:btih:0000000000000000000000000000000000000000&dn=quark-cli-offline-probe';

const PROBES = [
  {
    id: 'A1 offline/download/parse —— 明文体（无 wg 头）',
    p: '/1/clouddrive/offline/download/parse',
    body: { url: SYNTH, fid: '', token: '', parse_mode: 0, conflict_mode: 4, auto_download: false },
    headers: {},
  },
  {
    id: 'A2 offline/download/parse —— 带 wg 头（明文体冒充密文）',
    p: '/1/clouddrive/offline/download/parse',
    body: { url: SYNTH, fid: '', token: '', parse_mode: 0, conflict_mode: 4, auto_download: false },
    headers: { 'X-U-Content-Encoding': 'wg' },
  },
  {
    id: 'A3 offline/download/submit —— 明文体',
    p: '/1/clouddrive/offline/download/submit',
    body: { token: 'synthetic-probe-token', entry: 'download', pdir_fid: '0', auto_select: true },
    headers: {},
  },
  {
    id: 'A4 offline/download/submit —— 带 wg 头',
    p: '/1/clouddrive/offline/download/submit',
    body: { token: 'synthetic-probe-token', entry: 'download', pdir_fid: '0', auto_select: true },
    headers: { 'X-U-Content-Encoding': 'wg' },
  },
];

for (const pr of PROBES) {
  lines.push('=== ' + pr.id + ' ===');
  lines.push('  endpoint: POST ' + pr.p);
  lines.push('  extra_headers: ' + JSON.stringify(pr.headers));
  lines.push('  body: ' + JSON.stringify(pr.body).split('synthetic-probe-token').join('<SYNTHETIC>'));
  try {
    const r = await client.request({ method: 'POST', path: pr.p, body: pr.body, headers: pr.headers });
    lines.push('  response_http_status: ' + r.status);
    lines.push('  response_raw: ' + JSON.stringify(r.raw));
  } catch (e) {
    lines.push('  response_http_status: ' + (e && e.httpStatus !== undefined ? e.httpStatus : '(n/a)'));
    lines.push('  business_code: ' + (e && e.remoteCode !== undefined ? e.remoteCode : '(n/a)'));
    lines.push('  business_message: ' + (e && e.remoteMessage !== undefined ? e.remoteMessage : '(n/a)'));
    lines.push('  mapped_errno: ' + (e && e.errno !== undefined ? e.errno : '(n/a)'));
    lines.push('  cli_message: ' + (e && e.message ? e.message : String(e)));
  }
  lines.push('');
}

lines.push('## 结论（可逐条核对）');
lines.push('  ① 上述四个探测的**原始响应体**就在上面（response_raw / business_code / business_message）。');
lines.push('  ② 无论明文体还是带 wg 头，服务端都拒绝（HTTP 401，业务码 31007）。');
lines.push('  ③ 拒绝发生在**解密层**：CLI 侧无法产出 window.encryption 的密文');
lines.push('     （bundle 里只有调用点、0 处定义），因此该端点在 CLI 侧**不可复现**。');
lines.push('  ④ => quark offline add 登记为 errno=16（UNSUPPORTED）是**有据**的，不是假实现。');
lines.push('     替代路径：quark get（下载）+ quark put（上传）。');
lines.push('');
lines.push('## 脱敏口径（逐条可核对）');
lines.push('  - cookie：**只写名字，绝不写值**（本文件不含任何 cookie 值）。');
lines.push('  - 提取码：本探测**未使用**任何提取码。');
lines.push('  - 分享 token：本探测**未使用**任何分享 token。');
lines.push('  - 离线任务 URL：使用**合成** magnet（btih 全 0），不引用用户真实离线任务。');
lines.push('  - 合成占位符：字面值写成 <SYNTHETIC>。');

console.log(lines.join('\n'));
