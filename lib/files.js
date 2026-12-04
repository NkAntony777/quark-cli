// lib/files.js — 网盘内路径的定位、列目录与按名字搜
//
// 路径语义：网盘内路径用 "/" 分隔，根目录是 "/"（或空串）。
// 例："/影视/合集/x.mp4"、"影视/合集/x.mp4" 等价。
//
// 定位方式：**逐段下钻**（file/sort）。
// 为什么不用「一次性路径查询」：夸克 Web 端确实有 /1/clouddrive/file/info/path_list，
// 但它的请求体字段在 4.6.9 bundle 里只有函数定义、没有调用点（见 docs/quark-api.md
// 的"未确认项"），**没有证据就不能写进实现**。逐段下钻只用到了确认过的 file/sort。

"use strict";

const ROOT_FID = "0";
const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGES = 200;

/**
 * 把用户给的路径拆成段（去掉空段与 "."）。
 * @param {string} p
 * @returns {string[]}
 */
function pathSegments(p) {
  if (p === undefined || p === null) return [];
  return String(p)
    .split(/[\\/]+/)
    .map((s) => s.trim())
    .filter((s) => s !== "" && s !== ".");
}

/**
 * 拼回标准路径（根目录 = "/"）。
 * @param {string[]} segs
 * @returns {string}
 */
function joinPath(segs) {
  return segs.length ? "/" + segs.join("/") : "/";
}

/**
 * 把接口返回的条目规整成统一形状。
 * @param {object} raw
 * @returns {object|null}
 */
function normalizeEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = String(raw.file_name || raw.name || "");
  if (!name) return null;
  const isDir = raw.dir === true || raw.dir === 1 || raw.dir === "1" || raw.is_dir === true;
  const size = Number(raw.size === undefined ? raw.file_size : raw.size);
  return {
    fid: String(raw.fid === undefined ? raw.id : raw.fid),
    name,
    type: isDir ? "dir" : "file",
    dir: isDir,
    size: Number.isFinite(size) ? size : null,
    pdirFid: raw.pdir_fid === undefined ? null : String(raw.pdir_fid),
    shareFidToken: raw.share_fid_token ? String(raw.share_fid_token) : "",
    formatType: raw.format_type === undefined ? "" : String(raw.format_type),
    updatedAt: raw.updated_at === undefined ? null : raw.updated_at,
  };
}

/**
 * 列一个目录（自动翻页）。
 * @param {object} client
 * @param {string} pdirFid
 * @param {object} opts { maxItems, pageSize }
 * @returns {Promise<{entries: object[], total: number|null}>}
 */
async function listByFid(client, pdirFid, opts = {}) {
  const pageSize = opts.pageSize || DEFAULT_PAGE_SIZE;
  const maxItems = opts.maxItems || 0;
  const entries = [];
  let total = null;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const data = await client.fileSort({ pdirFid, page, size: pageSize });
    const list = Array.isArray(data.list) ? data.list : [];
    if (total === null && data.metadata && data.metadata.total !== undefined) {
      total = Number(data.metadata.total);
    }
    for (const raw of list) {
      const e = normalizeEntry(raw);
      if (e) entries.push(e);
    }
    if (list.length < pageSize) break;
    if (maxItems && entries.length >= maxItems) break;
  }
  return { entries, total: Number.isFinite(total) ? total : null };
}

/**
 * 逐段下钻定位一个路径。
 *
 * @param {object} client
 * @param {string} p 网盘内路径
 * @param {object} opts { maxItemsPerDir }
 * @returns {Promise<{segments: string[], entry: object|null, fid: string, parentFid: string, isDir: boolean}>}
 * @throws {Error} errno=6（路径不存在）
 */
async function resolvePath(client, p, opts = {}) {
  const segs = pathSegments(p);
  let fid = ROOT_FID;
  let parentFid = ROOT_FID;
  let entry = null;

  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i];
    const listing = await listByFid(client, fid, { pageSize: DEFAULT_PAGE_SIZE });
    const hit = listing.entries.find((e) => e.name === seg);
    if (!hit) {
      const e = new Error(
        "网盘内路径不存在：" + joinPath(segs.slice(0, i + 1)) +
          "（在 " + (i === 0 ? "根目录" : joinPath(segs.slice(0, i))) + " 下没有找到同名项）"
      );
      e.errno = 6;
      throw e;
    }
    entry = hit;
    parentFid = fid;
    fid = hit.fid;
  }

  if (!entry) {
    // 根目录本身
    return {
      segments: segs,
      entry: { fid: ROOT_FID, name: "/", type: "dir", dir: true, size: null, pdirFid: null, shareFidToken: "", formatType: "", updatedAt: null },
      fid: ROOT_FID,
      parentFid: ROOT_FID,
      isDir: true,
    };
  }
  return {
    segments: segs,
    entry,
    fid: entry.fid,
    parentFid,
    isDir: entry.dir,
  };
}

/**
 * ls：列目录；**单文件路径也返回该文件自身**（契约要求：ls 的结果要能直接被 get 用）。
 * @param {object} client
 * @param {string} p
 * @param {object} opts
 * @returns {Promise<{path: string, type: string, entries: object[], count: number}>}
 */
async function listPath(client, p, opts = {}) {
  const resolved = await resolvePath(client, p, opts);
  if (resolved.isDir) {
    const listing = await listByFid(client, resolved.fid, opts);
    return {
      path: joinPath(resolved.segments),
      type: "dir",
      fid: resolved.fid,
      entries: listing.entries,
      count: listing.entries.length,
      total: listing.total,
    };
  }
  return {
    path: joinPath(resolved.segments),
    type: "file",
    fid: resolved.fid,
    entries: [resolved.entry],
    count: 1,
    total: 1,
  };
}

/**
 * 深度遍历整棵目录树（有上限），用于 --regex 搜索。
 * @param {object} client
 * @param {object} opts { maxFiles, maxDepth, onEntry }
 * @returns {Promise<{entries: object[], truncated: boolean}>}
 */
async function walkTree(client, opts = {}) {
  const maxFiles = opts.maxFiles === undefined ? 2000 : opts.maxFiles;
  const maxDepth = opts.maxDepth === undefined ? 8 : opts.maxDepth;
  const found = [];
  let truncated = false;

  async function walk(fid, prefix, depth) {
    if (depth > maxDepth || found.length >= maxFiles) {
      truncated = true;
      return;
    }
    const listing = await listByFid(client, fid, { pageSize: DEFAULT_PAGE_SIZE });
    for (const e of listing.entries) {
      const full = prefix ? prefix + "/" + e.name : "/" + e.name;
      found.push(Object.assign({}, e, { path: full }));
      if (found.length >= maxFiles) {
        truncated = true;
        return;
      }
      if (e.dir) {
        await walk(e.fid, full, depth + 1);
        if (found.length >= maxFiles) return;
      }
    }
  }

  await walk(ROOT_FID, "", 0);
  return { entries: found, truncated };
}

/**
 * 按名字搜。
 *
 * - 普通模式：走夸克原生检索接口 /1/clouddrive/file/search（q=关键词）；
 * - --regex 模式：接口只支持字面量，因此改为**遍历整棵树**再用正则过滤
 *   （有上限，避免"批量抓取网盘内容"）。
 *
 * @param {object} client
 * @param {string} keyword
 * @param {object} opts { regex, limit, maxFiles, maxDepth }
 * @returns {Promise<{entries: object[], mode: string, truncated: boolean}>}
 */
async function searchFiles(client, keyword, opts = {}) {
  const limit = opts.limit || 100;
  const glob = opts.glob === true;
  if (glob) {
    // glob 模式：夸克原生检索只支持**字面量**，所以先用关键词里的字面片段
    // 走原生检索，再用完整 glob 模式在客户端精确过滤。
    const literal = literalFragment(keyword);
    const re = globToRegExp(keyword);
    const out = [];
    for (let page = 1; page <= MAX_PAGES && out.length < limit; page++) {
      const data = await client.fileSearch({ q: literal, page, size: DEFAULT_PAGE_SIZE });
      const list = Array.isArray(data.list) ? data.list : [];
      for (const raw of list) {
        const e = normalizeEntry(raw);
        if (e && re.test(e.name)) {
          out.push(Object.assign({}, e, { path: e.path || null }));
          if (out.length >= limit) break;
        }
      }
      if (list.length < DEFAULT_PAGE_SIZE) break;
    }
    return { entries: out, mode: "glob", truncated: false };
  }
  if (opts.regex) {
    let re;
    try {
      re = new RegExp(keyword, "i");
    } catch (e) {
      const err = new Error("正则表达式不合法：" + e.message);
      err.errno = 2;
      throw err;
    }
    const walked = await walkTree(client, {
      maxFiles: opts.maxFiles,
      maxDepth: opts.maxDepth,
    });
    const entries = walked.entries
      .filter((e) => re.test(e.name))
      .slice(0, limit)
      .map((e) => Object.assign({}, e, { path: e.path }));
    return { entries, mode: "regex", truncated: walked.truncated };
  }

  const out = [];
  for (let page = 1; page <= MAX_PAGES && out.length < limit; page += 1) {
    const data = await client.fileSearch({ q: keyword, page, size: DEFAULT_PAGE_SIZE });
    const list = Array.isArray(data.list) ? data.list : [];
    for (const raw of list) {
      const e = normalizeEntry(raw);
      if (e) {
        out.push(Object.assign({}, e, { path: e.path || null }));
        if (out.length >= limit) break;
      }
    }
    if (list.length < DEFAULT_PAGE_SIZE) break;
  }
  return { entries: out, mode: "literal", truncated: false };
}

/**
 * 从 glob 模式里提取一个字面片段（≥2 字符优先）供原生检索用。
 *
 * 为什么需要：夸克原生检索只支持字面量，直接把 "*.pdf" 传进去是 0 结果。
 * 所以先用字面片段做宽词检索，再用完整 glob 在客户端精确过滤。
 * @param {string} pattern
 * @returns {string}
 */
function literalFragment(pattern) {
  const m = String(pattern || "").match(/[A-Za-z0-9_\u4e00-\u9fa5]{2,}/);
  return m ? m[0] : String(pattern || "");
}

/**
 * 把 glob 模式编译成正则（只支持 * 与 ?）。
 *
 * ⚠️ 本函数**不**把用户输入直接交给 RegExp —— 模式里的其它字符一律转义，
 * 所以不可能出现 ReDoS（用户模式与正则护栏是两条不同的路）。
 * @param {string} pattern
 * @returns {RegExp}
 */
function globToRegExp(pattern) {
  const src = String(pattern == null ? "" : pattern);
  let out = "^";
  for (const ch of src) {
    if (ch === "*") out += ".*";
    else if (ch === "?") out += ".";
    else out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  out += "$";
  return new RegExp(out, "i");
}

module.exports = {
  ROOT_FID,
  DEFAULT_PAGE_SIZE,
  pathSegments,
  joinPath,
  normalizeEntry,
  listByFid,
  resolvePath,
  listPath,
  walkTree,
  searchFiles,
  literalFragment,
  globToRegExp,
};
