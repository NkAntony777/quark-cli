// lib/organize.js — 网盘内容整理（先出计划，确认后再执行）
//
// 这是什么：
//   按「类型 / 年份 / 来源」三个轴，把网盘里散落的文件归到分类目录。
//   **计划与执行分离**：buildPlan 只算不动；applyPlan 默认 dry-run，
//   必须显式确认（opts.confirm === true）才真的移动。
//
// 为什么这么设计：
//   ① **默认不动手**：批量移动是写操作且不可逆。计划与执行分离，
//      让用户先看清单再决定；确认闸必须在**任何网络请求之前**。
//   ② **目标名去重**：多份同名文件不能互相覆盖。
//      分配顺序按「自然目标名排序」做 ⇒ 结果与输入顺序无关（可复现）。
//      生成名（" (2)"）不许占用别人的自然名 ⇒ 不会出现 "report (2) (2).pdf"。
//   ③ **一条失败不影响其它**：按目标目录分组批量移动（file/move 的 filelist
//      支持多 fid，实测生效）；一批失败再退回逐条重试，坏条目不牵连好条目。
//   ④ **不因为「列不到」就判失败**：夸克的新建/移动有约 4~6 秒索引延迟，
//      移动是否成功**以接口返回为准**，不拿列表当判据。
//
// 端点依据（2026-12-04 真实账号实测）：
//   POST /1/clouddrive/file       建目录 {pdir_fid, file_name, dir_path:"",
//                                  dir_init_lock:false}
//                                  ⚠️ dir_init_lock 必须 false —— true 建出来的是
//                                  上传暂存用的锁定占位目录，不出现在列表里。
//   POST /1/clouddrive/file/move  移动 {action_type:1, to_pdir_fid,
//                                  filelist:[fid...], exclude_fids:[]}
//                                  ⚠️ filelist 传多个 fid 实测生效（批量移动生效，
//                                  两个文件都出现在目标目录、源目录不再残留）。
//   POST /1/clouddrive/file/rename 改名 {fid, file_name} → 响应是空对象。

"use strict";

const filesLib = require("./files");
const writeOps = require("./write-ops");

/** 支持的归档布局（两个轴的先后顺序）。 */
const LAYOUTS = [
  "type-year",
  "year-type",
  "type-source",
  "source-type",
  "year-source",
  "source-year",
];

/** 布局 → 两个轴。type=类型分类，year=年份，source=来源目录。 */
const LAYOUT_AXES = {
  "type-year": ["type", "year"],
  "year-type": ["year", "type"],
  "type-source": ["type", "source"],
  "source-type": ["source", "type"],
  "year-source": ["year", "source"],
  "source-year": ["source", "year"],
};

/**
// 扩展名 → 中文类别的规则表。
// 为什么要显式列出来：按后缀猜类别（"看扩展名像不像文档"）没有稳定口径，
// 猜错的代价是文件被归到错误目录。显式表可审计、可改。
 */
const TYPE_RULES = {
  文档: [
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "markdown",
    "rtf", "odt", "ods", "odp", "epub", "mobi", "azw3", "wps", "pages", "numbers",
    "key", "tex", "chm", "djvu",
  ],
  图片: [
    "jpg", "jpeg", "png", "gif", "bmp", "webp", "svg", "ico", "tif", "tiff",
    "heic", "heif", "raw", "psd", "ai", "cr2", "nef", "arw",
  ],
  视频: [
    "mp4", "mkv", "avi", "mov", "wmv", "flv", "webm", "m4v", "mpg", "mpeg",
    "ts", "rmvb", "rm", "3gp", "vob", "ogv", "m2ts", "asf",
  ],
  音频: [
    "mp3", "flac", "wav", "aac", "m4a", "ogg", "opus", "wma", "ape", "alac",
    "amr", "mid", "midi", "aiff", "m4r", "au",
  ],
  压缩包: [
    "zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "zst", "iso", "cab",
    "lz", "lzma", "z", "txz",
  ],
  代码: [
    "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rb", "go", "rs", "java",
    "kt", "kts", "c", "h", "cpp", "hpp", "cc", "cxx", "cs", "php", "swift", "m",
    "mm", "scala", "sh", "bash", "zsh", "ps1", "bat", "cmd", "vue", "svelte",
    "html", "htm", "css", "scss", "less", "sql", "pl", "lua", "r", "jl",
  ],
  数据: [
    "csv", "tsv", "json", "jsonl", "ndjson", "xml", "yaml", "yml", "toml", "ini",
    "conf", "cfg", "properties", "log", "parquet", "avro", "orc", "db", "sqlite",
    "sqlite3", "mdb", "dat", "npy", "npz", "mat", "pkl",
  ],
  安装包: [
    "exe", "msi", "apk", "dmg", "pkg", "deb", "rpm", "appimage", "app", "msix",
    "appx", "ipa", "jar", "war", "snap", "flatpak", "run",
  ],
  其他: [],
};

/** 扩展名 → 类别（由 TYPE_RULES 派生）。用无原型对象，避免 ext="constructor" 命中原型。 */
const TYPE_MAP = (() => {
  const m = Object.create(null);
  for (const cat of Object.keys(TYPE_RULES)) {
    for (const ext of TYPE_RULES[cat]) {
      if (!Object.prototype.hasOwnProperty.call(m, ext)) m[ext] = cat;
    }
  }
  return m;
})();

/** 未分类时用的占位类别名。 */
const UNCLASSIFIED = "未分类";

/**
// 构造带 errno 的错误。
// @param {number} errno
// @param {string} message
// @returns {Error}
 */
function err(errno, message) {
  const e = new Error(message);
  e.errno = errno;
  return e;
}

/**
// 路径归一：统一成 "/" 开头、无尾斜杠；根目录是 "/"。
// @param {string} p
// @returns {string}
 */
function normPath(p) {
  const segs = String(p == null ? "" : p)
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s !== "" && s !== ".");
  return segs.length ? "/" + segs.join("/") : "/";
}

/**
// 取路径的最后一段（文件名）。
// @param {string} p
// @returns {string}
 */
function baseName(p) {
  const s = normPath(p);
  if (s === "/") return "";
  const i = s.lastIndexOf("/");
  return i < 0 ? s : s.slice(i + 1);
}

/**
// 取目录（路径的父目录）。
// @param {string} p
// @returns {string}
 */
function dirOf(p) {
  const s = normPath(p);
  if (s === "/") return "/";
  const i = s.lastIndexOf("/");
  return i <= 0 ? "/" : s.slice(0, i);
}

/**
// 拼「目录 + 名字」。
// @param {string} dir
// @param {string} name
// @returns {string}
 */
function joinTarget(dir, name) {
  const d = normPath(dir);
  return d === "/" ? "/" + name : d + "/" + name;
}

/**
// 路径 p 是否在 dir 之下（含 dir 本身）。
// @param {string} dir
// @param {string} p
// @returns {boolean}
 */
function isUnderPath(dir, p) {
  const d = normPath(dir);
  const t = normPath(p);
  if (d === "/") return true;
  return t === d || t.startsWith(d + "/");
}

/**
// 取小写扩展名。
// ⚠️ 网盘文件名**允许尾部空格** ⇒ 必须先 trim，否则 "a.txt " 会被判成无扩展名。
// @param {string} name
// @returns {string} 小写扩展名（不含点）；没有则 ""
 */
function extOfName(name) {
  const s = String(name == null ? "" : name).trim();
  if (!s) return "";
  const i = s.lastIndexOf(".");
  if (i <= 0) return ""; // 无点，或以点开头（隐藏文件）
  const ext = s.slice(i + 1).trim().toLowerCase();
  return /^[a-z0-9][a-z0-9+_-]{0,15}$/.test(ext) ? ext : "";
}

/**
// 取年份（unix 秒；也接受毫秒）。
// ⚠️ 无效时间戳必须返回 null —— 绝不能落进 1970，
// 否则一堆文件会被归到「1970」目录里，看起来像"归档成功"。
// @param {number|string} mtime
// @returns {string|null} 年份字符串（如 "2024"）或 null
 */
function yearOf(mtime) {
  if (mtime === undefined || mtime === null || mtime === "") return null;
  const n = Number(mtime);
  if (!Number.isFinite(n)) return null;
  if (n <= 0) return null;
  const ms = n < 1e11 ? n * 1000 : n; // 秒 → 毫秒（兼容两种时间戳）
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear(); // 用本地时区：与用户看到的日期一致
  if (!Number.isFinite(y) || y < 1970 || y > 9999) return null;
  return String(y);
}

/**
// 归一化规则。
// @param {object} rules
// @returns {object}
 */
function normalizeRules(rules) {
  const r = rules && typeof rules === "object" ? rules : {};
  return {
    layout: LAYOUTS.indexOf(r.layout) >= 0 ? r.layout : "type-year",
    byType: r.byType !== false,
    byYear: r.byYear !== false,
    bySource: r.bySource === true,
    sourceRoot: normPath(r.sourceRoot || "/"),
    targetRoot: normPath(r.targetRoot || "/归档"),
  };
}

/**
// 来源分类：文件相对 sourceRoot 的**第一层**目录名。
// 为什么只取第一层：来源目录往往有嵌套，全路径会让目标目录深到没法看。
// @param {object} file
// @param {object} rules（已归一）
// @returns {string}
 */
function sourceCategory(file, rules) {
  if (!rules.bySource) return UNCLASSIFIED;
  const p = normPath(file && file.path);
  const root = rules.sourceRoot;
  let rel = "";
  if (root === "/") {
    rel = p.slice(1);
  } else if (p === root) {
    rel = "";
  } else if (p.startsWith(root + "/")) {
    rel = p.slice(root.length + 1);
  } else {
    return UNCLASSIFIED; // 不在 sourceRoot 之下
  }
  const segs = rel.split("/").filter(Boolean);
  if (segs.length < 2) return UNCLASSIFIED; // 直接躺在 sourceRoot 里，没有来源目录
  return segs[0];
}

/**
// 给一个文件分类，算出它该去哪个目录。
// @param {object} file {name, path, size, mtime}
// @param {object} rules {byType, byYear, bySource, sourceRoot, targetRoot, layout}
// @returns {{target: string, categories: string[]}|null} 无法判定时 null
 */
function classifyFile(file, rules = {}) {
  const r = normalizeRules(rules);
  if (!file) return null;
  const name = String(file.name || baseName(file.path) || "").trim();
  if (!name) return null;
  const axes = LAYOUT_AXES[r.layout];
  const categories = axes.map((axis) => {
    if (axis === "type") {
      if (!r.byType) return UNCLASSIFIED;
      const ext = extOfName(name);
      const hit = ext ? TYPE_MAP[ext] : undefined;
      return hit || "其他";
    }
    if (axis === "year") {
      if (!r.byYear) return UNCLASSIFIED;
      const mtime =
        file.mtime !== undefined && file.mtime !== null ? file.mtime : file.updatedAt;
      return yearOf(mtime) || UNCLASSIFIED;
    }
    return sourceCategory(file, r);
  });
  return { target: joinTarget(r.targetRoot, categories.join("/")), categories };
}

/**
// 拆出「主干 + 扩展名」（保留扩展名原样的大小写与符号）。
// @param {string} name
// @returns {{base: string, ext: string}}
 */
function splitName(name) {
  const s = String(name || "");
  const i = s.lastIndexOf(".");
  if (i <= 0) return { base: s, ext: "" };
  return { base: s.slice(0, i), ext: s.slice(i) };
}

/**
// 生成一个不与任何自然名/已用名冲突的名字。
// 关键点：先剥掉主干上已有的 " (n)" 计数器 ⇒ 不会出现 "report (2) (2).pdf"；
// 再跳过**别人占着的自然名** ⇒ 生成名不会抢别人的位置。
// @param {string} name 自然目标名
// @param {Set<string>} reserved 全部自然名
// @param {Set<string>} used 已分配的名字
// @returns {string}
 */
function uniqueName(name, reserved, used) {
  const { base, ext } = splitName(name);
  const stem = base.replace(/\s*\(\d+\)\s*$/, "").trim() || base.trim() || "file";
  for (let k = 2; k < 1000; k++) {
    const cand = stem + " (" + k + ")" + ext;
    if (!reserved.has(cand) && !used.has(cand)) return cand;
  }
  return stem + " (" + Date.now().toString(36) + ")" + ext;
}

/**
// 规划归档计划（**只算不动**）。
//
// rules:
//   byType {boolean}   是否按扩展名分类型（默认 true）
//   byYear {boolean}   是否按修改年份分（默认 true）
//   bySource {boolean} 是否按来源目录分（默认 false）
//   sourceRoot {string} 来源根目录（默认 "/"）
//   targetRoot {string} 目标根目录（默认 "/归档"）
//   layout {string}    LAYOUTS 之一（默认 "type-year"）
//
// @param {object[]} files 每个 {path, name, size, mtime, fid}
// @param {object} rules
// @returns {{plan: object[], skipped: object[], warnings: string[], summary: object}}
 */
function buildPlan(files, rules = {}) {
  const r = normalizeRules(rules);
  const list = Array.isArray(files) ? files : [];
  const plan = [];
  const skipped = [];
  const warnings = [];
  const groups = new Map();

  for (const file of list) {
    if (!file) continue;
    const from = normPath(file.path);
    const name = String(file.name || baseName(from) || "").trim();
    if (!name) {
      skipped.push({ from, reason: "缺少文件名，无法分类" });
      continue;
    }
    const c = classifyFile({ name, path: from, mtime: file.mtime, updatedAt: file.updatedAt }, r);
    if (!c) {
      skipped.push({ from, reason: "缺少文件名，无法分类" });
      continue;
    }
    const dir = c.target;
    let g = groups.get(dir);
    if (!g) {
      g = { dir, items: [], existing: [] };
      groups.set(dir, g);
    }
    const rec = {
      from,
      to: joinTarget(dir, name),
      name,
      origName: name,
      size: Number.isFinite(Number(file.size)) ? Number(file.size) : null,
      categories: c.categories,
      renamed: false,
      targetExists: false,
      fid: file.fid ? String(file.fid) : "",
    };
    if (isUnderPath(dir, from)) {
      skipped.push({ from: rec.to, reason: "已在目标目录内" });
      g.existing.push(rec); // 已在那儿 ⇒ 它的名字在目标目录里已被占用
      continue;
    }
    if (rec.to === from) {
      skipped.push({ from, reason: "目标与原路径相同" });
      g.existing.push(rec);
      continue;
    }
    if (r.byType && !TYPE_MAP[extOfName(name)]) {
      warnings.push("「" + name + "」的扩展名未知，按「其他」归档");
    }
    if (r.byYear) {
      const mtime = file.mtime !== undefined && file.mtime !== null ? file.mtime : file.updatedAt;
      if (!yearOf(mtime)) {
        warnings.push("「" + name + "」没有有效的时间戳，按「" + UNCLASSIFIED + "」归档");
      }
    }
    g.items.push(rec);
  }

  // 目标名分配：按自然目标名排序 ⇒ 结果与输入顺序无关。
  let conflicts = 0;
  for (const g of groups.values()) {
    const existingNames = new Set(g.existing.map((x) => x.origName));
    const reserved = new Set(existingNames);
    for (const it of g.items) reserved.add(it.origName);
    const used = new Set(existingNames);
    const sorted = g.items.slice().sort((a, b) => {
      if (a.origName !== b.origName) return a.origName < b.origName ? -1 : 1;
      return a.from < b.from ? -1 : (a.from > b.from ? 1 : 0);
    });
    for (const it of sorted) {
      let assigned = it.origName;
      if (used.has(assigned)) {
        assigned = uniqueName(it.origName, reserved, used);
        conflicts += 1;
      }
      used.add(assigned);
      it.name = assigned;
      it.to = joinTarget(g.dir, assigned);
      it.renamed = assigned !== it.origName;
      // 自然目标名已被目标目录里的文件占用（所以才要改名）
      it.targetExists = existingNames.has(it.origName);
      plan.push(it);
    }
  }

  return {
    plan,
    skipped,
    warnings,
    summary: {
      total: list.length,
      planned: plan.length,
      skipped: skipped.length,
      renamed: plan.filter((x) => x.renamed).length,
      conflicts,
      targetDirs: groups.size,
    },
  };
}

/**
// 确保目录链存在，返回最末级目录的 fid。
//
// ⚠️ 为什么更深的层不直接用 writeOps.makeDir：
//   夸克新建目录有约 4~6 秒的**索引延迟** —— 刚建出来的父目录
//   在 file/sort 列表里还看不到，此时 makeDir 按路径 resolve 父目录会读不到（errno=6），
//   但目录其实**已经建好**了。所以更深的层直接用上一级创建响应里的 fid 建，
//   不走路径定位。第一层仍然交给 writeOps.makeDir（它的父目录是网盘根，一定存在）。
//
// @param {object} client
// @param {string} dirPath
// @returns {Promise<{path: string, fid: string}>}
 */
async function ensureDir(client, dirPath) {
  const segs = filesLib.pathSegments(dirPath);
  if (!segs.length) return { path: "/", fid: filesLib.ROOT_FID };
  let fid = null;
  let prefix = "";
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const path = prefix ? prefix + "/" + seg : "/" + seg;
    if (fid === null) {
      const made = await writeOps.makeDir(client, { path, confirm: true, waitVisible: false });
      fid = String(made.fid || "");
      if (!fid) throw err(14, "夸克建目录接口没有返回 fid（接口结构可能已变更）");
      prefix = path;
      continue;
    }
    const listing = await filesLib.listByFid(client, fid, {});
    const hit = listing.entries.find((e) => e.name === seg);
    if (hit) {
      fid = String(hit.fid);
      prefix = path;
      continue;
    }
    const r = await client.request({
      method: "POST",
      path: "/1/clouddrive/file",
      body: {
        pdir_fid: fid,
        file_name: seg,
        dir_path: "",
        // ⚠️ 必须 false：true 建出来的是上传暂存用的锁定占位目录（不出现在列表里）。
        dir_init_lock: false,
      },
    });
    const data = r.data || {};
    if (!data.fid) throw err(14, "夸克建目录接口没有返回 fid（接口结构可能已变更）");
    fid = String(data.fid);
    prefix = path;
  }
  return { path: prefix, fid };
}

/**
// 执行计划。**默认只出计划（dry-run），必须显式 opts.confirm === true 才真做。**
//
// 确认闸在**任何网络请求之前** —— 没有确认就不发一个请求。
//
// @param {object} client
// @param {object[]} plan buildPlan().plan
// @param {object} opts {confirm}
// @returns {Promise<{moved: number, failed: number, results: object[], dryRun: boolean}>}
 */
async function applyPlan(client, plan, opts = {}) {
  const items = (Array.isArray(plan) ? plan : []).filter((x) => x && x.from && x.to);
  if (opts.confirm !== true) {
    return {
      moved: 0,
      failed: 0,
      dryRun: true,
      results: items.map((it) => ({ from: it.from, to: it.to, ok: true, dryRun: true })),
      note: "未确认（--yes）—— 本次没有发出任何网盘写请求。",
    };
  }

  const results = [];
  const groups = new Map();
  for (const it of items) {
    const dir = dirOf(it.to);
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir).push(it);
  }

  for (const [dir, list] of groups) {
    let targetFid = "";
    try {
      const ensured = await ensureDir(client, dir);
      targetFid = ensured.fid;
    } catch (e) {
      for (const it of list) {
        results.push({
          from: it.from,
          to: it.to,
          ok: false,
          error: e && e.message ? String(e.message) : String(e),
          errno: e && e.errno !== undefined ? Number(e.errno) : null,
        });
      }
      continue;
    }

    // 解析 fid（计划里没有 fid 时按路径定位）
    const prepared = [];
    for (const it of list) {
      let fid = it.fid ? String(it.fid) : "";
      if (!fid) {
        try {
          const resolved = await filesLib.resolvePath(client, it.from, {});
          fid = String(resolved.fid);
        } catch (e) {
          results.push({
            from: it.from,
            to: it.to,
            ok: false,
            error: e && e.message ? String(e.message) : String(e),
            errno: e && e.errno !== undefined ? Number(e.errno) : null,
          });
          continue;
        }
      }
      prepared.push({ it, fid });
    }
    if (!prepared.length) continue;

    // 批量移动：同一目标目录合成一批（filelist 传多个 fid 实测生效）
    try {
      const r = await client.request({
        method: "POST",
        path: "/1/clouddrive/file/move",
        body: {
          action_type: 1,
          to_pdir_fid: targetFid,
          filelist: prepared.map((p) => p.fid),
          exclude_fids: [],
        },
      });
      const data = r.data || {};
      for (const p of prepared) {
        results.push({
          from: p.it.from,
          to: p.it.to,
          ok: true,
          op: "move",
          batch: true,
          taskId: data.task_id ? String(data.task_id) : "",
          finish: data.finish === true,
        });
      }
    } catch (e) {
      // 一批失败不牵连其它：逐条再试一遍
      for (const p of prepared) {
        try {
          await client.request({
            method: "POST",
            path: "/1/clouddrive/file/move",
            body: {
              action_type: 1,
              to_pdir_fid: targetFid,
              filelist: [p.fid],
              exclude_fids: [],
            },
          });
          results.push({ from: p.it.from, to: p.it.to, ok: true, op: "move", batch: false });
        } catch (e2) {
          results.push({
            from: p.it.from,
            to: p.it.to,
            ok: false,
            error: e2 && e2.message ? String(e2.message) : String(e2),
            errno: e2 && e2.errno !== undefined ? Number(e2.errno) : null,
          });
        }
      }
    }
  }

  const moved = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  return {
    moved,
    failed,
    dryRun: false,
    results,
    note:
      "移动已提交（以接口返回为准）。夸克的目录列表有约 4~6 秒索引延迟，" +
      "刚移过去的文件短时间内在列表里看不到属正常现象。",
  };
}

module.exports = {
  LAYOUTS,
  LAYOUT_AXES,
  TYPE_RULES,
  TYPE_MAP,
  UNCLASSIFIED,
  extOfName,
  yearOf,
  classifyFile,
  buildPlan,
  applyPlan,
  // 下面是内部能力的公开出口，便于测试与复用
  normPath,
  joinTarget,
  dirOf,
  isUnderPath,
};
