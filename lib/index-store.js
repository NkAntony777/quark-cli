// lib/index-store.js — 网盘**文件名级**索引（SQLite + FTS5）
//
// 是什么：把网盘的文件名/路径/元数据落进一个本地 SQLite 库，供检索复用。
//   表里只有 path / name / size / mtime / ext / fid —— **没有"内容"列**。
//
// 为什么是"文件名级"索引：本批明确拍板"索引做文件名级"。
//   构建索引的流量只有 file/sort 列表接口（零正文流量），索引库里也就没有正文，
//   更不会有提取码、分享 token 这类**凭据级**的东西落盘。
//
// 为什么落 <configDir>/index/<profile>.db：
//   - 索引里是**用户数据**（网盘文件名），绝不能进仓库；
//   - 配置目录已被本项目指到 D 盘（QUARK_CONFIG_DIR），索引跟着走，不往 C 盘写；
//   - profile 隔离：多账号各有一份库，互不污染。
//
// 为什么 7 天算过期（INDEX_FRESH_MS）：网盘内容天天在变，索引只是快照。
//   7 天没重建就说明检索结果可能已经不新鲜，必须在结果里**显式降级说明**
//   （healthNote），而不是假装"结果是准的"。
//   ⚠️ 新鲜度的**唯一判定入口**是 indexHealth()：
//     CLI 的 ask / index status / doctor 三处都调它，谁也不许自己再写一个 7。
//
// 中文分词口径（与 bdp 对齐，用户明确要求）：
//   SQLite 的 unicode61 分词器**不切分中文**（"风水"搜不到"倪海厦讲的风水古籍"），
//   trigram 又要求查询词 ≥3 字。两字查询非常常见，所以索引侧用**二元组**：
//   CJK 连续段切成 bigram（元气/气充/充足）**并补入单字**（元/气/充/足）。
//   补单字是因为二元组有固有盲区："元气充足"里没有"气"这个单字 token，
//   而中文单字查询（药/气/风/水）太常见了，不补就永远搜不到。
//
// FTS5 运行时闸门：node:sqlite **从 22.16.0 起才带 FTS5**
//   （实测 22.13/22.14/22.15 无；22.16.0~22.20.0 有；23.x 整条线都没有；
//     24.x/25.x 有）。缺 FTS5 时抛 FTS5_UNSUPPORTED 并说明该升 Node，
//   而不是甩一句没人看得懂的 "no such module: fts5"。

"use strict";

const fs = require("fs");
const path = require("path");
const config = require("./config");
const paths = require("./paths");

/** 索引多久算过期：7 天。 */
const INDEX_FRESH_MS = 7 * 24 * 60 * 60 * 1000;

/** 索引**策略版本**：分词口径/表结构变了就清空重建（老 token 口径留着会命中错）。 */
const INDEX_FORMAT_VERSION = 1;

/** node:sqlite 带 FTS5 的最低 Node 版本。 */
const FTS5_MIN_NODE = "22.16.0";

/** 实测整条线都没有 FTS5 的 Node 主版本。 */
const FTS5_MISSING_MAJORS = [23];

/** meta 表里的键：最近一次**完整**构建的时刻（毫秒）。 */
const META_INDEXED_AT = "indexed_at";
/** meta 表里的键：构建状态（complete / partial）。 */
const META_INDEX_STATE = "index_state";
/** meta 表里的键：最近一次**不完整**构建的时刻（毫秒）。 */
const META_INDEX_PARTIAL_AT = "index_partial_at";
/** 内部键：索引**策略版本**（对外契约外，但要有名字）。 */
const META_FORMAT_VERSION = "index_format_version";
/** 内部键：索引库**首次**建成的时间（毫秒）。 */
const META_BUILT_AT = "built_at";
/**
 * 内部键：**最近一次 scoped 构建**（只扫了子目录）的范围（网盘路径前缀）。
 *
 * 为什么需要它（2026-12-04 第 3 批核验 P2-1）：
 *   `index build /音乐` 只更新了 /音乐 之下**的**条目 —— 整库的其余条目仍是
 *   上次**全量**构建时的状态。此时若把整库标成 complete+fresh，
 *   就是**假绿灯**（未重扫的条目被当成刚更新）。
 *   记录这个范围，才能在降级说明里如实说"哪些是新的、哪些是旧的"。
 */
const META_SCOPED_ROOT = "scoped_root";
/** 内部键：最近一次 scoped 构建的时刻（毫秒）。 */
const META_SCOPED_AT = "scoped_at";

/** 构建状态：完整。 */
const INDEX_STATE_COMPLETE = "complete";
/** 构建状态：不完整（只覆盖了网盘的一部分）。 */
const INDEX_STATE_PARTIAL = "partial";

const DEFAULT_SEARCH_LIMIT = 50;
const DEFAULT_LIST_LIMIT = 1000;

/** CJK 判定：汉字 + 扩展 A + 日文假名 + 谚文。 */
const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/;
/** 分词单元：连续的 CJK 段，或连续的拉丁字母/数字。 */
const SEGMENT_RE = /[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]+|[a-z0-9]+/g;

/**
 * 分词：CJK 段切二元组 + 补单字；拉丁字母/数字整词小写；其余丢弃。
 *
 * @param {string} text
 * @param {object} [options] { bigrams: boolean, singles: boolean }（默认都要）
 * @returns {string[]} 去重后的 token 列表（保持出现顺序）
 */
function tokenize(text, options) {
  const o = options || {};
  const useBigrams = o.bigrams !== false;
  const useSingles = o.singles !== false;
  const s = String(text === undefined || text === null ? "" : text).toLowerCase();
  const out = [];
  const seen = new Set();
  const push = (t) => {
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  };
  SEGMENT_RE.lastIndex = 0;
  let m;
  while ((m = SEGMENT_RE.exec(s)) !== null) {
    const seg = m[0];
    if (CJK_RE.test(seg)) {
      const chars = Array.from(seg);
      if (useBigrams) {
        for (let i = 0; i + 1 < chars.length; i += 1) push(chars[i] + chars[i + 1]);
      }
      if (useSingles) {
        for (const ch of chars) push(ch);
      }
    } else {
      push(seg);
    }
  }
  return out;
}

/**
 * 把用户查询编译成 FTS5 的 MATCH 表达式。
 *
 * - CJK 词：单字 → 单字 token；多字 → 二元组（与索引侧同一口径）；
 * - 拉丁词：小写整词；
 * - 每个 token 用双引号包起来：用户输入里的 FTS5 语法字符（* - : ^ " ...）才不会报错；
 * - token 之间用 " OR " 连接：任一 token 命中即可（中文检索要的是"沾边"）。
 *
 * @param {string} query
 * @returns {string|null} 没有可用 token 时返回 null
 */
function buildMatchQuery(query) {
  const s = String(query === undefined || query === null ? "" : query).toLowerCase();
  const parts = [];
  const seen = new Set();
  const push = (t) => {
    if (t && !seen.has(t)) {
      seen.add(t);
      parts.push('"' + t + '"');
    }
  };
  SEGMENT_RE.lastIndex = 0;
  let m;
  while ((m = SEGMENT_RE.exec(s)) !== null) {
    const seg = m[0];
    if (CJK_RE.test(seg)) {
      const chars = Array.from(seg);
      if (chars.length === 1) {
        push(chars[0]);
      } else {
        for (let i = 0; i + 1 < chars.length; i += 1) push(chars[i] + chars[i + 1]);
      }
    } else {
      push(seg);
    }
  }
  return parts.length ? parts.join(" OR ") : null;
}

/**
 * 转义 LIKE 的通配符（转义符用 "~"，与 SQL 里的 ESCAPE '~' 配对）。
 * @param {string} s
 * @returns {string}
 */
function escapeLike(s) {
  return String(s === undefined || s === null ? "" : s).replace(/[~%_]/g, (ch) => "~" + ch);
}

/**
 * FTS5 缺失时给用户看的说明。
 * @param {string} nodeVersion
 * @returns {string}
 */
function fts5UnsupportedMessage(nodeVersion) {
  const v = String(nodeVersion || process.versions.node || "");
  return (
    "当前 Node.js " + v + " 内置的 node:sqlite 不支持 FTS5（no such module: fts5）。" +
    "索引检索需要 Node.js ≥ " + FTS5_MIN_NODE +
    "（实测 22.16.0~22.20.0 / 24.x / 25.x 带 FTS5，23.x 整条线都没有 FTS5）。" +
    "请升级 Node.js 后重试。"
  );
}

/**
 * 造一个"缺 FTS5"的错误。
 * @param {Error} cause 原始错误
 * @param {string} nodeVersion
 * @returns {Error} code=FTS5_UNSUPPORTED, fts5Unsupported=true, errno=16
 */
function fts5UnsupportedError(cause, nodeVersion) {
  const e = new Error(
    fts5UnsupportedMessage(nodeVersion) +
      " 原始错误：" + ((cause && cause.message) || cause || "未知")
  );
  e.code = "FTS5_UNSUPPORTED";
  e.fts5Unsupported = true;
  e.errno = 16; // 不支持的能力
  e.cause = cause;
  return e;
}

/**
 * 判断一个错误是不是"这台机器的 node:sqlite 没有 FTS5"。
 * @param {Error} err
 * @returns {boolean}
 */
function isFts5MissingError(err) {
  if (!err) return false;
  if (err.code === "FTS5_UNSUPPORTED" || err.fts5Unsupported === true) return true;
  const msg = String((err && err.message) || err || "");
  if (!/fts5/i.test(msg)) return false;
  return /no such module|not found|unavailable|unsupported|not enabled|missing|缺少|不支持/i.test(msg);
}

/**
 * 索引库默认路径：<configDir>/index/<profile>.db
 *
 * profile 隔离：没指定就用当前激活的 profile，没有激活的就用 "default"。
 * @param {string} [profile]
 * @returns {string}
 */
function defaultIndexPath(profile) {
  let name = profile === undefined || profile === null ? "" : String(profile).trim();
  if (!name) {
    let active = null;
    try {
      active = config.getProfile();
    } catch (err) {
      active = null;
    }
    name = active && String(active).trim() ? String(active).trim() : "default";
  }
  const safe = name.replace(/[^A-Za-z0-9._-]/g, "_");
  return path.join(paths.indexDir(), safe + ".db");
}

/**
 * 规范化目录前缀：补上前导 "/"、去掉尾部 "/"（根 "/" 表示不限）。
 * @param {string} p
 * @returns {string} 空串 = 不限
 */
function normalizePrefix(p) {
  if (p === undefined || p === null) return "";
  const s = String(p).trim();
  if (!s || s === "/") return "";
  const segs = String(s)
    .split(/[\\/]+/)
    .map((x) => x.trim())
    .filter((x) => x !== "" && x !== ".");
  if (!segs.length) return "";
  return "/" + segs.join("/");
}

/**
 * 建表。FTS 表的正文列直接存在它自己的 body 里：
 * 不用 content='files' 外部内容表 —— 外部内容表下 snippet() 会报 "SQL logic error"。
 */
function ensureSchema(db) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS files(" +
      "id INTEGER PRIMARY KEY AUTOINCREMENT," +
      "path TEXT UNIQUE NOT NULL," +
      "name TEXT," +
      "dir INTEGER NOT NULL DEFAULT 0," +
      "size INTEGER," +
      "mtime INTEGER," +
      "ext TEXT," +
      "fid TEXT," +
      "indexed_at INTEGER," +
      "indexable TEXT" +
      ");"
  );
  db.exec("CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT)");
  db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(tokens, body, tokenize='unicode61')");
}

/**
 * 索引策略版本对不上就清空重建。
 *
 * 为什么"版本为 null 不清空"：存量库（老版本建的）没有版本号，
 * 直接清空等于把用户的索引无声抹掉；只有"有版本号且版本不同"才说明
 * 口径真的变了（分词口径/表结构），那时重建才对。
 */
function applyFormatVersion(db) {
  const cur = readMetaRaw(db, META_FORMAT_VERSION);
  if (cur !== null && cur !== "" && Number(cur) !== INDEX_FORMAT_VERSION) {
    db.exec("DELETE FROM files");
    db.exec("DELETE FROM fts");
    db.exec("DELETE FROM meta");
  }
  writeMetaRaw(db, META_FORMAT_VERSION, String(INDEX_FORMAT_VERSION));
}

function readMetaRaw(db, key) {
  const row = db.prepare("SELECT v FROM meta WHERE k = ?").get(String(key));
  return row && row.v !== undefined && row.v !== null ? String(row.v) : null;
}

function writeMetaRaw(db, key, value) {
  db.prepare("INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(
    String(key),
    String(value)
  );
}

/**
 * 打开（或新建）索引库。
 *
 * @param {string} dbPath
 * @param {object} [options] { sqlite } —— sqlite 可注入 node:sqlite 替身（测试用，
 *   用来模拟"这台机器没有 FTS5"）
 * @returns {{db: object, path: string, close: function}}
 * @throws {Error} errno=16（缺 FTS5，code=FTS5_UNSUPPORTED）
 */
function openIndex(dbPath, options) {
  const o = options || {};
  const sqlite = o.sqlite || require("node:sqlite");
  // ⚠️ **缺省路径要回落**（2026-12-04 接线时实测发现）：
  //   `openIndex()` 不给路径时必须用默认路径（<配置目录>/index/<profile>.db），
  //   否则 `quark index status` / `quark ask` / `quark doctor` 全都报「索引库路径不能为空」——
  //   而 `index build` 正常（它自己算路径），于是出现"能建不能查"的诡异不一致。
  const given = dbPath === undefined || dbPath === null ? "" : String(dbPath).trim();
  const file = given || defaultIndexPath(o.profile);
  if (!file) {
    const e = new Error("索引库路径不能为空");
    e.errno = 2;
    throw e;
  }
  if (file !== ":memory:") {
    // 目录可能还没建过（索引目录跟着配置目录走）；建不出来就原样抛（路径不可写/磁盘满）。
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }

  let db = null;
  try {
    db = new sqlite.DatabaseSync(file);
    db.exec("PRAGMA journal_mode=WAL");
    db.exec("PRAGMA synchronous=NORMAL");
    db.exec("PRAGMA busy_timeout=10000");
    ensureSchema(db);
    applyFormatVersion(db);
  } catch (e) {
    // 失败必须**先关句柄**再抛：Windows 上留着打开的句柄，之后删这个 .db 必然 EBUSY/EPERM。
    if (db) {
      try {
        db.close();
      } catch (closeErr) {
        // 关不掉也得继续抛原始错误（否则用户看到的不是真因）。
      }
    }
    if (isFts5MissingError(e)) throw fts5UnsupportedError(e, process.versions.node);
    // 建库失败（路径不可写、磁盘满…）**原样抛**，不要误导成"升级 Node"。
    throw e;
  }

  const handle = {
    db: db,
    path: file,
    _stmts: new Map(),
    close() {
      try {
        db.close();
      } catch (e) {
        // 已经关了就算了
      }
    },
  };
  prepareStatements(handle);
  return handle;
}

/**
 * 预编译常用语句。
 *
 * ⚠️ 尤其 upsert：每行重新 prepare 会明显变慢（万级文件时能差出一个数量级），
 *   所以固定语句只编译一次，挂在句柄上复用。
 */
function prepareStatements(handle) {
  const db = handle.db;
  handle.st = {
    upsert: db.prepare(
      "INSERT INTO files(path, name, dir, size, mtime, ext, fid, indexed_at, indexable) " +
        "VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(path) DO UPDATE SET name = excluded.name, dir = excluded.dir, " +
        "size = excluded.size, mtime = excluded.mtime, ext = excluded.ext, fid = excluded.fid, " +
        "indexed_at = excluded.indexed_at, indexable = excluded.indexable"
    ),
    idByPath: db.prepare("SELECT id FROM files WHERE path = ?"),
    rowByPath: db.prepare("SELECT name, dir, size, mtime, ext, fid FROM files WHERE path = ?"),
    delByPath: db.prepare("DELETE FROM files WHERE path = ?"),
    delFts: db.prepare("DELETE FROM fts WHERE rowid = ?"),
    insFts: db.prepare("INSERT INTO fts(rowid, tokens, body) VALUES(?, ?, ?)"),
    countFiles: db.prepare("SELECT COUNT(*) AS c FROM files"),
    sumSize: db.prepare("SELECT COALESCE(SUM(size), 0) AS s FROM files WHERE dir = 0"),
    maxIndexedAt: db.prepare("SELECT MAX(indexed_at) AS m FROM files"),
    readMeta: db.prepare("SELECT v FROM meta WHERE k = ?"),
    writeMeta: db.prepare(
      "INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v"
    ),
  };
}

/**
 * 拿一条预编译语句（按 SQL 文本缓存，避免同一形状反复 prepare）。
 * @param {object} handle
 * @param {string} key
 * @param {string} sql
 * @returns {object}
 */
function stmtFor(handle, key, sql) {
  if (!handle._stmts) handle._stmts = new Map();
  let s = handle._stmts.get(key);
  if (!s) {
    s = handle.db.prepare(sql);
    handle._stmts.set(key, s);
  }
  return s;
}

/**
 * 索引正文：**只由 path / name / ext 拼成**，永远不含文件内容。
 * @param {object} item
 * @returns {string}
 */
function indexableText(item) {
  const it = item || {};
  const parts = [];
  if (it.path) parts.push(String(it.path));
  if (it.name) parts.push(String(it.name));
  if (it.ext) parts.push(String(it.ext));
  return parts.join(" ").trim();
}

/**
 * 写入/更新一条文件索引。
 * @param {object} handle
 * @param {object} item { path, name, dir, size, mtime, ext, fid }
 * @returns {{id: number|null, path: string}}
 */
function upsertFile(handle, item) {
  const it = item || {};
  const p = String(it.path === undefined || it.path === null ? "" : it.path);
  if (!p) {
    const e = new Error("索引条目必须有 path");
    e.errno = 2;
    throw e;
  }
  const name = String(it.name === undefined || it.name === null ? "" : it.name);
  const dir = it.dir ? 1 : 0;
  const size = toNumberOrNull(it.size);
  const mtime = toNumberOrNull(it.mtime);
  const ext = String(it.ext === undefined || it.ext === null ? "" : it.ext).toLowerCase();
  const fid = it.fid === undefined || it.fid === null ? "" : String(it.fid);
  const indexable = indexableText({ path: p, name: name, ext: ext });
  const tokens = tokenize(indexable).join(" ");

  handle.st.upsert.run(p, name, dir, size, mtime, ext, fid, Date.now(), indexable);
  const row = handle.st.idByPath.get(p);
  const id = row && row.id !== undefined ? Number(row.id) : null;
  if (id !== null) {
    // FTS5 表没有 UNIQUE 约束 ⇒ 先删旧的再插新的，保证一条路径只对应一行。
    handle.st.delFts.run(id);
    handle.st.insFts.run(id, tokens, indexable);
  }
  return { id: id, path: p };
}

/**
 * 从索引里删掉一条（网盘上已不存在）。
 * @param {object} handle
 * @param {string} filePath
 * @returns {boolean} 是否真的删掉了
 */
function removeFile(handle, filePath) {
  const p = String(filePath === undefined || filePath === null ? "" : filePath);
  if (!p) return false;
  const row = handle.st.idByPath.get(p);
  const info = handle.st.delByPath.run(p);
  const changed = Boolean(info && Number(info.changes) > 0);
  if (row && row.id !== undefined) handle.st.delFts.run(Number(row.id));
  return changed;
}

/**
 * 检索。
 *
 * @param {object} handle
 * @param {string} query
 * @param {object} [options] { limit, dirPrefix, ext }
 * @returns {Array<{id: number, path: string, name: string, dir: boolean, size: number|null,
 *   mtime: number|null, ext: string, snippet: string, score: number}>}
 */
function search(handle, query, options) {
  const o = options || {};
  const limit = normalizeLimit(o.limit, DEFAULT_SEARCH_LIMIT);
  const dirPrefix = normalizePrefix(o.dirPrefix);
  const ext = normalizeExt(o.ext);
  const match = buildMatchQuery(query);
  if (!match) return [];

  let rows = null;
  try {
    rows = runMatch(handle, match, dirPrefix, ext, limit);
  } catch (e) {
    if (!isMatchSyntaxError(e)) throw e;
    // MATCH 语法出错（用户输入里有 FTS5 语法字符）⇒ 降级成 LIKE 兜底。
    rows = runLike(handle, query, dirPrefix, ext, limit);
  }
  return rows;
}

/**
 * MATCH 表达式语法错误？
 * @param {Error} err
 * @returns {boolean}
 */
function isMatchSyntaxError(err) {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || "");
  if (code && code !== "ERR_SQLITE_ERROR") return false;
  return /fts5|syntax error|unterminated|unknown special query|malformed/i.test(msg);
}

/**
 * 跑 FTS5 MATCH。
 * @returns {Array<object>}
 */
function runMatch(handle, match, dirPrefix, ext, limit) {
  const cols =
    "f.id AS id, f.path AS path, f.name AS name, f.dir AS dir, f.size AS size, " +
    "f.mtime AS mtime, f.ext AS ext, snippet(fts, 1, '【', '】', '…', 24) AS snippet, " +
    "bm25(fts) AS score ";
  const where = ["fts MATCH ?"];
  const params = [match];
  if (dirPrefix) {
    where.push("(f.path = ? OR f.path LIKE ? ESCAPE '~')");
    params.push(dirPrefix, escapeLike(dirPrefix) + "/%");
  }
  if (ext) {
    where.push("f.ext = ?");
    params.push(ext);
  }
  params.push(limit);
  const sql =
    "SELECT " + cols + "FROM fts JOIN files f ON f.id = fts.rowid " +
    "WHERE " + where.join(" AND ") + " ORDER BY score LIMIT ?";
  const stmt = stmtFor(handle, "match:" + dirPrefix + "|" + ext, sql);
  return stmt.all.apply(stmt, params).map(mapRow);
}

/**
 * LIKE 兜底（在 MATCH 用不了时用）。
 * @returns {Array<object>}
 */
function runLike(handle, rawQuery, dirPrefix, ext, limit) {
  const cols =
    "f.id AS id, f.path AS path, f.name AS name, f.dir AS dir, f.size AS size, " +
    "f.mtime AS mtime, f.ext AS ext, snippet(fts, 1, '【', '】', '…', 24) AS snippet, " +
    "0 AS score ";
  const where = ["f.indexable LIKE ? ESCAPE '~'"];
  const params = ["%" + escapeLike(String(rawQuery === undefined || rawQuery === null ? "" : rawQuery)) + "%"];
  if (dirPrefix) {
    where.push("(f.path = ? OR f.path LIKE ? ESCAPE '~')");
    params.push(dirPrefix, escapeLike(dirPrefix) + "/%");
  }
  if (ext) {
    where.push("f.ext = ?");
    params.push(ext);
  }
  params.push(limit);
  const sql =
    "SELECT " + cols + "FROM fts JOIN files f ON f.id = fts.rowid " +
    "WHERE " + where.join(" AND ") + " ORDER BY f.path LIMIT ?";
  const stmt = stmtFor(handle, "like:" + dirPrefix + "|" + ext, sql);
  return stmt.all.apply(stmt, params).map(mapRow);
}

/**
 * 数据库行 → 对外形状。
 * @param {object} row
 * @returns {object}
 */
function mapRow(row) {
  return {
    id: Number(row.id),
    path: String(row.path === undefined || row.path === null ? "" : row.path),
    name: String(row.name === undefined || row.name === null ? "" : row.name),
    dir: Number(row.dir) === 1,
    size: row.size === null || row.size === undefined ? null : Number(row.size),
    mtime: row.mtime === null || row.mtime === undefined ? null : Number(row.mtime),
    ext: String(row.ext === undefined || row.ext === null ? "" : row.ext),
    snippet: row.snippet === null || row.snippet === undefined ? "" : String(row.snippet),
    score: typeof row.score === "number" ? row.score : 0,
  };
}

/**
 * 索引库概况。
 * @param {object} handle
 * @returns {{path: string, files: number, indexedBytes: number, dbBytes: number, lastIndexedAt: number|null}}
 */
function status(handle) {
  const files = Number(handle.st.countFiles.get().c || 0);
  const indexedBytes = Number(handle.st.sumSize.get().s || 0);
  const metaAt = readMetaNumber(handle, META_INDEXED_AT);
  const rowMax = handle.st.maxIndexedAt.get().m;
  // 新鲜度以 meta 为准（最近一次**完整**构建）；
  // 老库没有 meta 标记时退回行级时间戳。
  const lastIndexedAt = metaAt !== null ? metaAt : toNumberOrNull(rowMax);
  let dbBytes = 0;
  try {
    dbBytes = fs.statSync(handle.path).size;
  } catch (e) {
    dbBytes = 0;
  }
  return {
    path: handle.path,
    files: files,
    indexedBytes: indexedBytes,
    dbBytes: dbBytes,
    lastIndexedAt: lastIndexedAt,
  };
}

/**
 * 列出索引里的文件（prune 用 noLimit 全量遍历）。
 * @param {object} handle
 * @param {object} [options] { limit, dirPrefix, noLimit }
 * @returns {Array<{path: string, name: string, size: number|null, mtime: number|null, ext: string}>}
 */
function listFiles(handle, options) {
  const o = options || {};
  const dirPrefix = normalizePrefix(o.dirPrefix);
  const noLimit = o.noLimit === true;
  const limit = normalizeLimit(o.limit, DEFAULT_LIST_LIMIT);
  const where = [];
  const params = [];
  if (dirPrefix) {
    where.push("(path = ? OR path LIKE ? ESCAPE '~')");
    params.push(dirPrefix, escapeLike(dirPrefix) + "/%");
  }
  let sql = "SELECT path, name, size, mtime, ext FROM files";
  if (where.length) sql += " WHERE " + where.join(" AND ");
  sql += " ORDER BY path";
  if (!noLimit) {
    sql += " LIMIT ?";
    params.push(limit);
  }
  const stmt = stmtFor(handle, "list:" + dirPrefix + "|" + (noLimit ? "all" : limit), sql);
  return stmt.all.apply(stmt, params).map((row) => ({
    path: String(row.path === undefined || row.path === null ? "" : row.path),
    name: String(row.name === undefined || row.name === null ? "" : row.name),
    size: row.size === null || row.size === undefined ? null : Number(row.size),
    mtime: row.mtime === null || row.mtime === undefined ? null : Number(row.mtime),
    ext: String(row.ext === undefined || row.ext === null ? "" : row.ext),
  }));
}

/**
 * 这一条要不要重建？
 *
 * ⚠️ 判据只看"文件本身变了没"（名字/大小/修改时间/扩展名/fid），
 *   **不看** indexed_at —— 那列会被每次 upsert 刷成"现在"，
 *   拿它判新鲜度会把"30 天前建的索引 + 今天补录一个文件"误判成新鲜。
 * @param {object} handle
 * @param {object} item { path, name, dir, size, mtime, ext, fid }
 * @returns {boolean}
 */
function needsReindex(handle, item) {
  const it = item || {};
  const p = String(it.path === undefined || it.path === null ? "" : it.path);
  if (!p) return true;
  const row = handle.st.rowByPath.get(p);
  if (!row) return true;
  if (String(row.name === undefined || row.name === null ? "" : row.name) !== String(it.name === undefined || it.name === null ? "" : it.name)) {
    return true;
  }
  if (Number(row.dir || 0) !== (it.dir ? 1 : 0)) return true;
  if (!sameNumber(row.size, it.size)) return true;
  if (!sameNumber(row.mtime, it.mtime)) return true;
  if (String(row.ext === undefined || row.ext === null ? "" : row.ext) !== String(it.ext === undefined || it.ext === null ? "" : it.ext).toLowerCase()) {
    return true;
  }
  if (String(row.fid === undefined || row.fid === null ? "" : row.fid) !== String(it.fid === undefined || it.fid === null ? "" : it.fid)) {
    return true;
  }
  return false;
}

/**
 * 索引健康度 —— **新鲜度的唯一判定入口**。
 *
 * state 五态：
 *   complete 新鲜 / partial 上次构建不完整 / stale 超过 maxAgeMs 过期
 *   empty 建过但一条没有 / missing 从没建过
 *
 * ⚠️ 新鲜度以 meta 里的 indexed_at（最近一次**完整**构建的时刻）为准，
 *   不是行级 MAX(indexed_at)（行级会被 upsert 刷成"现在"）。
 * @param {object} handle
 * @param {object} [options] { maxAgeMs }
 * @returns {object}
 */
function indexHealth(handle, options) {
  const o = options || {};
  const maxAgeMs = o.maxAgeMs === undefined || o.maxAgeMs === null ? INDEX_FRESH_MS : Number(o.maxAgeMs);
  const files = Number(handle.st.countFiles.get().c || 0);
  const metaAt = readMetaNumber(handle, META_INDEXED_AT);
  const rowMax = handle.st.maxIndexedAt.get().m;
  const lastIndexedAt = metaAt !== null ? metaAt : toNumberOrNull(rowMax);
  const buildState = readMeta(handle, META_INDEX_STATE);
  const partialAt = readMetaNumber(handle, META_INDEX_PARTIAL_AT);
  const builtAt = readMetaNumber(handle, META_BUILT_AT);
  // scoped 构建痕迹（只扫了子目录 ⇒ 整库不是本次的完整产物）
  const scopedRoot = readMeta(handle, META_SCOPED_ROOT) || "";
  const scopedAt = readMetaNumber(handle, META_SCOPED_AT);
  const ageMs = lastIndexedAt === null ? null : Math.max(0, Date.now() - lastIndexedAt);
  const ageHours = ageMs === null ? null : Math.round((ageMs / 3600000) * 100) / 100;

  let state;
  if (files === 0) {
    state = hasBuildMarker(handle) ? "empty" : "missing";
  } else if (buildState === INDEX_STATE_PARTIAL) {
    state = "partial";
  } else if (ageMs !== null && ageMs > maxAgeMs) {
    state = "stale";
  } else {
    state = "complete";
  }

  return {
    state: state,
    files: files,
    lastIndexedAt: lastIndexedAt,
    builtAt: builtAt,
    ageMs: ageMs,
    ageHours: ageHours,
    fresh: state === "complete",
    stale: state === "stale",
    partial: state === "partial",
    buildState: buildState ? buildState : null,
    partialAt: partialAt,
    // scoped 构建痕迹（2026-12-04 第 3 批核验 P2-1）
    //   scopedRoot 非空 ⇒ 最近一次是**只扫了子目录**的构建，整库的新鲜度
    //   仍按上次**全量**构建算（indexed_at 没被刷新）—— 这是如实反映，不是 bug。
    scoped: Boolean(scopedRoot),
    scopedRoot: scopedRoot || null,
    scopedAt: scopedAt,
    maxAgeMs: maxAgeMs,
  };
}

/**
 * "建过吗"：meta 里有构建痕迹（**不含**策略版本号 —— 打开一次库不等于建过索引）。
 * @param {object} handle
 * @returns {boolean}
 */
function hasBuildMarker(handle) {
  return (
    readMeta(handle, META_INDEXED_AT) !== null ||
    readMeta(handle, META_INDEX_STATE) !== null ||
    readMeta(handle, META_BUILT_AT) !== null
  );
}

/**
 * 降级说明（stale / partial 各一句中文）。CLI 与 MCP 两侧共用这一份文案。
 * @param {object} health
 * @returns {string|undefined}
 */
function healthNote(health) {
  const h = health || {};
  if (h.state === "stale") {
    const days = Math.round((Number(h.maxAgeMs) || INDEX_FRESH_MS) / 86400000);
    return (
      "索引已过期（超过 " + days + " 天没有完整重建）：" +
      "结果来自过期索引，网盘此后的变动未包含在内。建议先重建索引再据此行动。"
    );
  }
  if (h.state === "partial") {
    // ⚠️ **scoped 构建要单独说**（2026-12-04 第 3 批核验 P2-1）：
    //   "上次只扫了子目录" 与 "上次扫描不完整" 是**两回事** ——
    //   前者整库**内容完整**、只是**新鲜度不均匀**（子目录是新的，其余是旧的）；
    //   后者是**内容就不全**。混成一句话会让用户以为索引漏了文件。
    if (h.scoped) {
      return (
        "索引的新鲜度**不均匀**：最近一次构建只扫了 " + h.scopedRoot + "（子目录），" +
        "该范围外的条目仍是上次**全量**构建时的状态（整库新鲜度按那次算，未被刷新）。" +
        "要整库新鲜请运行 quark index build（不带路径 = 全量）。"
      );
    }
    return (
      "索引只覆盖了网盘的一部分（上次构建不完整：有目录列举失败、扫描被截断或条目异常）：" +
      "结果可能漏掉网盘里的部分文件。建议重建索引。"
    );
  }
  return undefined;
}

/**
 * 读 meta。
 * @param {object} handle
 * @param {string} key
 * @returns {string|null}
 */
function readMeta(handle, key) {
  const row = handle.st.readMeta.get(String(key));
  return row && row.v !== undefined && row.v !== null ? String(row.v) : null;
}

/**
 * 写 meta。
 * @param {object} handle
 * @param {string} key
 * @param {string|number} value
 */
function writeMeta(handle, key, value) {
  handle.st.writeMeta.run(String(key), String(value));
}

/**
 * 读 meta（数字）。
 * @param {object} handle
 * @param {string} key
 * @returns {number|null}
 */
function readMetaNumber(handle, key) {
  const raw = readMeta(handle, key);
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * 两个数字是否相等（null 只和 null 相等）。
 * @param {*} a
 * @param {*} b
 * @returns {boolean}
 */
function sameNumber(a, b) {
  const na = toNumberOrNull(a);
  const nb = toNumberOrNull(b);
  if (na === null && nb === null) return true;
  if (na === null || nb === null) return false;
  return na === nb;
}

/**
 * 转数字或 null。
 * @param {*} v
 * @returns {number|null}
 */
function toNumberOrNull(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * 规范化 limit。
 * @param {*} v
 * @param {number} def
 * @returns {number}
 */
function normalizeLimit(v, def) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.floor(n);
}

/**
 * 规范化扩展名（小写、去前导点）。
 * @param {*} v
 * @returns {string}
 */
function normalizeExt(v) {
  if (v === undefined || v === null) return "";
  let s = String(v).trim().toLowerCase();
  while (s.startsWith(".")) s = s.slice(1);
  return s;
}

module.exports = {
  openIndex,
  upsertFile,
  removeFile,
  search,
  status,
  listFiles,
  needsReindex,
  indexHealth,
  healthNote,
  readMeta,
  writeMeta,
  readMetaNumber,
  defaultIndexPath,
  tokenize,
  buildMatchQuery,
  escapeLike,
  fts5UnsupportedError,
  isFts5MissingError,
  fts5UnsupportedMessage,
  INDEX_FRESH_MS,
  INDEX_FORMAT_VERSION,
  FTS5_MIN_NODE,
  FTS5_MISSING_MAJORS,
  META_INDEXED_AT,
  META_INDEX_STATE,
  META_INDEX_PARTIAL_AT,
  META_BUILT_AT,
  META_SCOPED_ROOT,
  META_SCOPED_AT,
  META_FORMAT_VERSION,
  INDEX_STATE_COMPLETE,
  INDEX_STATE_PARTIAL,
};
