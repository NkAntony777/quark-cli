// test/index.test.js — 文件名级索引：中文分词、中文检索、新鲜度、FTS5 闸门、构建/清理状态语义
//
// 全离线：不连真实账号、不用真实凭据；网盘用假 client（只实现 file/sort 列表接口）模拟。

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const store = require("../lib/index-store");
const builder = require("../lib/index-builder");
const scan = require("../lib/scan");

/**
 * 造一个临时索引库路径（测试结束自动删）。
 * @param {object} t node:test 的上下文
 * @returns {string}
 */
function tmpIndex(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-index-"));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      // 删不掉就算了（临时目录而已）
    }
  });
  return path.join(dir, "index.db");
}

/**
 * 假网盘客户端：只实现 file/sort 列表接口。
 *
 * @param {object} tree { fid: [raw entry] }
 * @param {object} [failFids] 需要列举失败的 fid
 * @returns {object} 假 client
 */
function fakeClient(tree, failFids) {
  const fails = failFids || {};
  return {
    async fileSort(args) {
      const fid = String((args && args.pdirFid) || "0");
      if (fails[fid]) {
        const e = new Error("目录列举失败：" + fid);
        e.errno = 10;
        throw e;
      }
      const list = tree[fid] || [];
      return { list: list, metadata: { total: list.length } };
    },
  };
}

/** 一棵小树：根下有 影视/ 与 root.txt；影视/ 下有 a.pdf。 */
function sampleTree() {
  return {
    "0": [
      { fid: "d1", file_name: "影视", dir: true, size: 0, pdir_fid: "0" },
      { fid: "f0", file_name: "root.txt", dir: false, size: 10, pdir_fid: "0", updated_at: "2026-12-04T01:33:29Z" },
    ],
    "d1": [
      { fid: "f1", file_name: "a.pdf", dir: false, size: 20, pdir_fid: "d1", updated_at: "2026-12-04T01:33:29Z" },
    ],
  };
}

// ── 1. 分词：二元组 + 单字补入 ──────────────────────────────────────────────

test("tokenize：中文切成二元组并补入单字；拉丁整词小写", () => {
  const t = store.tokenize("元气充足");
  assert.ok(t.includes("元气"), "应有二元组 元气");
  assert.ok(t.includes("气充"), "应有二元组 气充");
  assert.ok(t.includes("充足"), "应有二元组 充足");
  assert.ok(t.includes("元"), "应补入单字 元");
  assert.ok(t.includes("气"), "应补入单字 气");
  assert.ok(t.includes("充"), "应补入单字 充");
  assert.ok(t.includes("足"), "应补入单字 足");

  const latin = store.tokenize("Report PDF 2026");
  assert.ok(latin.includes("report"));
  assert.ok(latin.includes("pdf"));
  assert.ok(latin.includes("2026"));
  // 其余字符（标点）丢弃
  assert.ok(!latin.includes(" "));
});

// ── 2. 查询表达式：两字词只出二元组、单字只出单字 ───────────────────────────

test("buildMatchQuery：两字中文词只出二元组、单字只出单字、拉丁小写、双引号包裹、OR 连接", () => {
  assert.strictEqual(store.buildMatchQuery("风水"), '"风水"');
  assert.strictEqual(store.buildMatchQuery("气"), '"气"');
  assert.strictEqual(store.buildMatchQuery("PDF"), '"pdf"');
  assert.strictEqual(store.buildMatchQuery("风水 pdf"), '"风水" OR "pdf"');
  assert.strictEqual(store.buildMatchQuery("元气充足"), '"元气" OR "气充" OR "充足"');
  // 没有可用 token ⇒ null（调用方据此"不检索"而不是"检索全部"）
  assert.strictEqual(store.buildMatchQuery("!!!"), null);
  assert.strictEqual(store.buildMatchQuery(""), null);
});

// ── 3. 中文检索能命中（本批完成标准之一）───────────────────────────────────

test("中文检索能命中：索引侧二元组让「风水」「古籍」都搜得到", (t) => {
  const file = tmpIndex(t);
  const h = store.openIndex(file);
  try {
    store.upsertFile(h, {
      path: "/影视/倪海厦讲的风水古籍.pdf",
      name: "倪海厦讲的风水古籍.pdf",
      dir: false,
      size: 1234,
      mtime: 1764800000,
      ext: "pdf",
      fid: "f1",
    });

    const byFengshui = store.search(h, "风水");
    assert.strictEqual(byFengshui.length, 1, "「风水」应命中");
    assert.strictEqual(byFengshui[0].path, "/影视/倪海厦讲的风水古籍.pdf");

    const byGuji = store.search(h, "古籍");
    assert.strictEqual(byGuji.length, 1, "「古籍」应命中");
    assert.strictEqual(byGuji[0].name, "倪海厦讲的风水古籍.pdf");

    // 单字也能命中（索引侧补了单字，否则中文单字查询永远搜不到）
    const byShui = store.search(h, "水");
    assert.strictEqual(byShui.length, 1, "单字「水」应命中");
  } finally {
    h.close();
  }
});

// ── 4. indexHealth 五态 ───────────────────────────────────────────────────

test("indexHealth：missing → complete → stale → partial → empty 五态", (t) => {
  const file = tmpIndex(t);
  const h = store.openIndex(file);
  try {
    // 刚建空库：从没建过 ⇒ missing
    let health = store.indexHealth(h);
    assert.strictEqual(health.state, "missing");
    assert.strictEqual(health.files, 0);
    assert.strictEqual(health.fresh, false);

    // 写入 + 写 meta ⇒ complete
    store.upsertFile(h, {
      path: "/a.txt", name: "a.txt", dir: false, size: 1, mtime: 1, ext: "txt", fid: "f1",
    });
    store.writeMeta(h, store.META_INDEXED_AT, String(Date.now()));
    store.writeMeta(h, store.META_INDEX_STATE, store.INDEX_STATE_COMPLETE);
    health = store.indexHealth(h);
    assert.strictEqual(health.state, "complete");
    assert.strictEqual(health.fresh, true);
    assert.strictEqual(health.stale, false);
    assert.strictEqual(health.partial, false);

    // indexed_at 改成 8 天前 ⇒ stale
    store.writeMeta(h, store.META_INDEXED_AT, String(Date.now() - 8 * 24 * 3600 * 1000));
    health = store.indexHealth(h);
    assert.strictEqual(health.state, "stale");
    assert.strictEqual(health.stale, true);
    assert.ok(health.ageHours > 24 * 7, "ageHours 应大于 168");
    const staleNote = store.healthNote(health);
    assert.ok(typeof staleNote === "string" && staleNote.length > 0, "stale 要有降级说明");
    assert.ok(/过期索引/.test(staleNote), "stale 说明要提到过期索引");
    assert.ok(/未包含在内/.test(staleNote), "stale 说明要说明网盘此后的变动未包含在内");

    // index_state=partial ⇒ partial
    store.writeMeta(h, store.META_INDEX_STATE, store.INDEX_STATE_PARTIAL);
    health = store.indexHealth(h);
    assert.strictEqual(health.state, "partial");
    assert.strictEqual(health.partial, true);
    const partialNote = store.healthNote(health);
    assert.ok(typeof partialNote === "string" && partialNote.length > 0, "partial 要有降级说明");
    assert.ok(/一部分/.test(partialNote), "partial 说明要说明只覆盖了一部分");

    // 文件清空但 meta 标记还在 ⇒ empty（建过但一条没有）
    store.removeFile(h, "/a.txt");
    health = store.indexHealth(h);
    assert.strictEqual(health.state, "empty");
    assert.strictEqual(health.files, 0);
    assert.strictEqual(store.healthNote(health), undefined, "empty 不需要降级说明");
  } finally {
    h.close();
  }
});

// ── 5. 新鲜度单一来源 ───────────────────────────────────────────────────

test("新鲜度单一来源：indexHealth 与 status 口径一致，upsert 不会把索引「刷新」成新的", (t) => {
  const file = tmpIndex(t);
  const h = store.openIndex(file);
  try {
    const item = {
      path: "/a.txt", name: "a.txt", dir: false, size: 1, mtime: 1, ext: "txt", fid: "f1",
    };
    store.upsertFile(h, item);
    store.writeMeta(h, store.META_INDEXED_AT, String(Date.now() - 8 * 24 * 3600 * 1000));
    store.writeMeta(h, store.META_INDEX_STATE, store.INDEX_STATE_COMPLETE);

    let health = store.indexHealth(h);
    let st = store.status(h);
    assert.strictEqual(health.state, "stale");
    assert.strictEqual(st.lastIndexedAt, health.lastIndexedAt, "status 与 indexHealth 必须同源");
    assert.strictEqual(health.ageMs, Date.now() - health.lastIndexedAt >= 0 ? health.ageMs : health.ageMs);

    // 刚补录一个文件 ⇒ 行级 indexed_at 变成"现在"，但 meta 没变 ⇒ 仍然是 stale
    store.upsertFile(h, {
      path: "/b.txt", name: "b.txt", dir: false, size: 2, mtime: 2, ext: "txt", fid: "f2",
    });
    health = store.indexHealth(h);
    st = store.status(h);
    assert.strictEqual(health.state, "stale", "行级 upsert 不能把索引刷新成新鲜");
    assert.strictEqual(health.fresh, false);
    assert.strictEqual(st.lastIndexedAt, health.lastIndexedAt);

    // 改 meta ⇒ 两个口径同时变
    store.writeMeta(h, store.META_INDEXED_AT, String(Date.now()));
    health = store.indexHealth(h);
    st = store.status(h);
    assert.strictEqual(health.state, "complete");
    assert.strictEqual(st.lastIndexedAt, health.lastIndexedAt);
    assert.ok(health.ageHours < 1);
  } finally {
    h.close();
  }
});

// ── 6. FTS5 运行时闸门 ───────────────────────────────────────────────────

test("openIndex：缺 FTS5 ⇒ 抛 FTS5_UNSUPPORTED，消息里带 FTS5 与当前 Node 版本", () => {
  const fake = {
    DatabaseSync: function () {
      throw new Error("no such module: fts5");
    },
  };
  assert.throws(
    () => store.openIndex(":memory:", { sqlite: fake }),
    (e) => {
      assert.strictEqual(e.code, "FTS5_UNSUPPORTED");
      assert.strictEqual(e.fts5Unsupported, true);
      assert.ok(/FTS5/.test(e.message), "消息要提到 FTS5");
      assert.ok(e.message.indexOf(process.versions.node) >= 0, "消息要带上当前 Node 版本");
      assert.ok(/22\.16\.0/.test(e.message), "消息要说明需要的最低版本");
      assert.ok(/23\.x/.test(e.message), "消息要说明 23.x 整条线都没有 FTS5");
      return true;
    }
  );
});

test("openIndex：建表阶段缺 FTS5 ⇒ 先关句柄再抛（否则 Windows 上 .db 删不掉）", () => {
  const state = { closed: 0 };
  const fake = {
    DatabaseSync: class {
      exec(sql) {
        if (/fts5/i.test(String(sql))) throw new Error("no such module: fts5");
      }
      close() {
        state.closed += 1;
      }
      prepare() {
        return { run() {}, get() { return null; }, all() { return []; } };
      }
    },
  };
  assert.throws(
    () => store.openIndex(":memory:", { sqlite: fake }),
    (e) => e.code === "FTS5_UNSUPPORTED"
  );
  assert.strictEqual(state.closed, 1, "失败前必须先 db.close()");
});

// ── 7. 增删查改的基本行为 ───────────────────────────────────────────────

test("upsertFile / search / removeFile / listFiles / needsReindex 的基本行为", (t) => {
  const file = tmpIndex(t);
  const h = store.openIndex(file);
  try {
    const item = {
      path: "/影视/a.pdf", name: "a.pdf", dir: false, size: 100, mtime: 1700000000, ext: "pdf", fid: "f1",
    };
    store.upsertFile(h, item);

    // 增量判断：内容没变就不需要重建；变了就要
    assert.strictEqual(store.needsReindex(h, item), false);
    assert.strictEqual(store.needsReindex(h, Object.assign({}, item, { size: 200 })), true);
    assert.strictEqual(store.needsReindex(h, Object.assign({}, item, { name: "b.pdf" })), true);
    assert.strictEqual(store.needsReindex(h, Object.assign({}, item, { mtime: 5 })), true);
    assert.strictEqual(store.needsReindex(h, Object.assign({}, item, { path: "/影视/新.pdf" })), true);

    // 检索
    const hits = store.search(h, "a");
    assert.strictEqual(hits.length, 1);
    assert.strictEqual(hits[0].path, "/影视/a.pdf");
    assert.strictEqual(hits[0].dir, false);
    assert.strictEqual(hits[0].size, 100);
    assert.strictEqual(hits[0].ext, "pdf");
    assert.ok(typeof hits[0].snippet === "string");
    assert.ok(typeof hits[0].score === "number");

    // 目录前缀过滤必须落在路径分段边界上：/影视 命中，/影 不命中
    assert.strictEqual(store.search(h, "a", { dirPrefix: "/影视" }).length, 1);
    assert.strictEqual(store.search(h, "a", { dirPrefix: "/影" }).length, 0);

    // 扩展名过滤
    assert.strictEqual(store.search(h, "a", { ext: "pdf" }).length, 1);
    assert.strictEqual(store.search(h, "a", { ext: "txt" }).length, 0);

    // listFiles：noLimit 全量遍历
    assert.strictEqual(store.listFiles(h, { noLimit: true }).length, 1);
    assert.strictEqual(store.listFiles(h, { noLimit: true })[0].path, "/影视/a.pdf");

    // 删除
    assert.strictEqual(store.removeFile(h, "/影视/a.pdf"), true);
    assert.strictEqual(store.removeFile(h, "/影视/a.pdf"), false);
    assert.strictEqual(store.listFiles(h, { noLimit: true }).length, 0);
    assert.strictEqual(store.search(h, "a").length, 0);
  } finally {
    h.close();
  }
});

// ── 8. buildIndex 的三种状态 ───────────────────────────────────────────

test("buildIndex：complete / partial / failed 三态，indexed_at 只在 complete 时刷新", async (t) => {
  const file = tmpIndex(t);
  const tree = sampleTree();

  // complete：全扫通了
  const ok1 = await builder.buildIndex(fakeClient(tree), { dbPath: file });
  assert.strictEqual(ok1.status, "complete");
  assert.strictEqual(ok1.partial, false);
  assert.strictEqual(ok1.allFailed, false);
  assert.strictEqual(ok1.scannedFiles, 2);
  assert.strictEqual(ok1.scannedDirs, 1);
  assert.strictEqual(ok1.indexed, 2);
  assert.strictEqual(ok1.failedDirs, 0);
  assert.strictEqual(ok1.indexPath, file);

  const h = store.openIndex(file);
  const indexedAt = store.readMetaNumber(h, store.META_INDEXED_AT);
  assert.ok(indexedAt && Date.now() - indexedAt < 60000, "complete 必须刷新 indexed_at");
  assert.strictEqual(store.readMeta(h, store.META_INDEX_STATE), store.INDEX_STATE_COMPLETE);
  h.close();

  // partial：子目录列举失败
  const partial = await builder.buildIndex(fakeClient(tree, { d1: true }), { dbPath: file });
  assert.strictEqual(partial.status, "partial");
  assert.strictEqual(partial.partial, true);
  assert.strictEqual(partial.allFailed, false);
  assert.strictEqual(partial.failedDirs, 1);
  assert.ok(partial.failedDirPaths.length === 1);

  const h2 = store.openIndex(file);
  assert.strictEqual(store.readMeta(h2, store.META_INDEX_STATE), store.INDEX_STATE_PARTIAL);
  const partialAt = store.readMetaNumber(h2, store.META_INDEX_PARTIAL_AT);
  assert.ok(partialAt !== null);
  assert.strictEqual(
    store.readMetaNumber(h2, store.META_INDEXED_AT),
    indexedAt,
    "partial 不得刷新 indexed_at"
  );
  h2.close();

  // failed：一个目录都没扫成 ⇒ 绝不刷新 indexed_at、也不写 meta 标记
  const failed = await builder.buildIndex(fakeClient(tree, { "0": true }), { dbPath: file });
  assert.strictEqual(failed.status, "failed");
  assert.strictEqual(failed.allFailed, true);
  assert.strictEqual(failed.indexed, 0);
  assert.strictEqual(failed.considered, 0);

  const h3 = store.openIndex(file);
  assert.strictEqual(
    store.readMetaNumber(h3, store.META_INDEXED_AT),
    indexedAt,
    "全部失败时绝不能把 indexed_at 刷新成现在"
  );
  // 全部失败 ⇒ **一个 meta 标记都不写**（partial_at 也不许被刷新）
  assert.strictEqual(store.readMetaNumber(h3, store.META_INDEX_PARTIAL_AT), partialAt);
  h3.close();
});

test("buildIndex：根目录列出来了、只是下面的目录失败 ⇒ partial（不是 failed）", async (t) => {
  const file = tmpIndex(t);
  const tree = {
    "0": [{ fid: "d1", file_name: "影视", dir: true, size: 0 }],
    "d1": [{ fid: "f1", file_name: "a.pdf", dir: false, size: 1 }],
  };
  const r = await builder.buildIndex(fakeClient(tree, { d1: true }), { dbPath: file });
  assert.strictEqual(r.status, "partial");
  assert.strictEqual(r.allFailed, false);
  assert.strictEqual(r.scannedDirs, 1);

  const h = store.openIndex(file);
  assert.strictEqual(store.readMeta(h, store.META_INDEX_STATE), store.INDEX_STATE_PARTIAL);
  assert.strictEqual(store.readMetaNumber(h, store.META_INDEXED_AT), null, "partial 不该有 indexed_at");
  h.close();
});

test("buildIndex：增量模式下没变的条目跳过不重写", async (t) => {
  const file = tmpIndex(t);
  const tree = sampleTree();
  const first = await builder.buildIndex(fakeClient(tree), { dbPath: file });
  assert.strictEqual(first.indexed, 2);
  assert.strictEqual(first.skipped, 0);

  const second = await builder.buildIndex(fakeClient(tree), { dbPath: file });
  assert.strictEqual(second.indexed, 0, "没变的条目不该重写");
  assert.strictEqual(second.skipped, 2);
  assert.strictEqual(second.status, "complete");

  const h = store.openIndex(file);
  assert.strictEqual(store.listFiles(h, { noLimit: true }).length, 2);
  h.close();
});

// ── 9. pruneIndex 的 partial 语义 ──────────────────────────────────────

test("pruneIndex：扫描不完整时不删任何条目，返回 partial:true 与中文 reason", async (t) => {
  const file = tmpIndex(t);
  await builder.buildIndex(fakeClient(sampleTree()), { dbPath: file });

  // 网盘上 影视/a.pdf 已经不在了，但列举 影视/ 时失败 ⇒ 扫描不完整
  const broken = {
    "0": [
      { fid: "d1", file_name: "影视", dir: true, size: 0, pdir_fid: "0" },
      { fid: "f0", file_name: "root.txt", dir: false, size: 10, pdir_fid: "0" },
    ],
    "d1": [],
  };
  const r = await builder.pruneIndex(fakeClient(broken, { d1: true }), { dbPath: file });
  assert.strictEqual(r.partial, true);
  assert.strictEqual(r.removed, 0, "扫描不完整时不得删任何条目");
  assert.deepStrictEqual(r.paths, []);
  assert.ok(typeof r.reason === "string" && r.reason.length > 0, "要给中文原因");
  assert.ok(/扫描不完整/.test(r.reason));
  assert.strictEqual(r.skipped, 1, "应报告「本应删除但无法判定」的条目数");
  assert.deepStrictEqual(r.skippedSample, ["/影视/a.pdf"]);

  // 索引里的条目一个都没少
  const h = store.openIndex(file);
  assert.strictEqual(store.listFiles(h, { noLimit: true }).length, 2);
  h.close();
});

test("pruneIndex：扫描完整 ⇒ 删掉网盘上已不存在的条目", async (t) => {
  const file = tmpIndex(t);
  await builder.buildIndex(fakeClient(sampleTree()), { dbPath: file });

  const shrunk = {
    "0": [{ fid: "f0", file_name: "root.txt", dir: false, size: 10, pdir_fid: "0" }],
    "d1": [],
  };
  const r = await builder.pruneIndex(fakeClient(shrunk), { dbPath: file });
  assert.strictEqual(r.partial, false);
  assert.strictEqual(r.removed, 1);
  assert.deepStrictEqual(r.paths, ["/影视/a.pdf"]);

  const h = store.openIndex(file);
  const left = store.listFiles(h, { noLimit: true }).map((x) => x.path);
  assert.deepStrictEqual(left, ["/root.txt"]);
  h.close();
});

// ── 10. 索引库里不含正文 ───────────────────────────────────────────────

test("索引库里只有文件名级信息：indexable 只由 path/name/ext 拼成", (t) => {
  const file = tmpIndex(t);
  const h = store.openIndex(file);
  try {
    store.upsertFile(h, {
      path: "/影视/报告.pdf", name: "报告.pdf", dir: false, size: 12, mtime: 1700000000, ext: "pdf", fid: "f9",
    });

    const row = h.db
      .prepare("SELECT path, name, ext, indexable FROM files WHERE path = ?")
      .get("/影视/报告.pdf");
    assert.strictEqual(row.indexable, "/影视/报告.pdf 报告.pdf pdf");
    assert.ok(row.indexable.indexOf("提取码") < 0);

    // 表里根本没有"内容"列
    const cols = h.db.prepare("PRAGMA table_info(files)").all().map((c) => c.name);
    assert.ok(cols.indexOf("content") < 0);
    assert.ok(cols.indexOf("body") < 0);
    assert.ok(cols.indexOf("text") < 0);

    // FTS 表里存的也是同一段文件名级文本
    const frow = h.db
      .prepare("SELECT body FROM fts WHERE rowid = (SELECT id FROM files WHERE path = ?)")
      .get("/影视/报告.pdf");
    assert.strictEqual(frow.body, "/影视/报告.pdf 报告.pdf pdf");
  } finally {
    h.close();
  }
});

test("escapeLike：转义 LIKE 通配符（~ % _）", () => {
  assert.strictEqual(store.escapeLike("100%"), "100~%");
  assert.strictEqual(store.escapeLike("a_b"), "a~_b");
  assert.strictEqual(store.escapeLike("~x"), "~~x");
  assert.strictEqual(store.escapeLike("普通名字"), "普通名字");
});

test("scanTree：接口给的总数比拿到的条目多 ⇒ pagedOut=true 且 partial=true", async () => {
  const client = {
    async fileSort() {
      // 假装分页没拿全：总数 5，只给了 2 条
      return {
        list: [
          { fid: "f0", file_name: "a.txt", dir: false, size: 1 },
          { fid: "f1", file_name: "b.txt", dir: false, size: 2 },
        ],
        metadata: { total: 5 },
      };
    },
  };
  const r = await scan.scanTree(client, {});
  assert.strictEqual(r.pagedOut, true);
  assert.strictEqual(r.partial, true, "翻页没拿全必须体现在 partial 上");
  assert.strictEqual(r.files.length, 2);
});

// ── 附：扫描本身的行为 ─────────────────────────────────────────────────

test("scanTree：路径/fid/mtime/ext 都对，目录单独计数", async () => {
  const r = await scan.scanTree(fakeClient(sampleTree()), {});
  assert.strictEqual(r.files.length, 2);
  assert.deepStrictEqual(r.files.map((f) => f.path), ["/root.txt", "/影视/a.pdf"]);
  assert.strictEqual(r.dirs, 1);
  assert.strictEqual(r.failed, 0);
  assert.strictEqual(r.partial, false);
  assert.strictEqual(r.truncated, false);

  const pdf = r.files[1];
  assert.strictEqual(pdf.fid, "f1");
  assert.strictEqual(pdf.ext, "pdf");
  assert.strictEqual(pdf.dir, false);
  assert.strictEqual(pdf.size, 20);
  // updated_at 是字符串 ⇒ 必须自己解析成 unix 秒
  assert.strictEqual(pdf.mtime, Math.floor(Date.parse("2026-12-04T01:33:29Z") / 1000));
});

test("scanTree：目录列举失败 ⇒ 记入 failedDirs 且 partial=true（其余照常扫完）", async () => {
  const r = await scan.scanTree(fakeClient(sampleTree(), { d1: true }), {});
  assert.strictEqual(r.failed, 1);
  assert.deepStrictEqual(r.failedDirs, ["/影视"]);
  assert.strictEqual(r.partial, true, "扫不全必须体现在 partial 上");
  assert.strictEqual(r.files.length, 1, "其它目录仍应扫完");
});

test("scanTree：深度封顶 ⇒ depthCapped=true 且 partial=true", async () => {
  const tree = {
    "0": [{ fid: "d1", file_name: "影视", dir: true, size: 0 }],
    "d1": [{ fid: "f1", file_name: "a.pdf", dir: false, size: 1 }],
  };
  const r = await scan.scanTree(fakeClient(tree), { maxDepth: 0 });
  assert.strictEqual(r.files.length, 0);
  assert.strictEqual(r.depthCapped, true);
  assert.strictEqual(r.partial, true);
});

test("scanTree：可以只扫某个子目录", async () => {
  const r = await scan.scanTree(fakeClient(sampleTree()), { root: "/影视" });
  assert.deepStrictEqual(r.files.map((f) => f.path), ["/影视/a.pdf"]);
  assert.strictEqual(r.partial, false);
});

test("extOf：文件名尾部有空格也要正确取扩展名", () => {
  assert.strictEqual(scan.extOf("报告.pdf "), "pdf");
  assert.strictEqual(scan.extOf("报告"), "");
  assert.strictEqual(scan.extOf("a.TAR.GZ"), "gz");
  assert.strictEqual(scan.extOf(".gitignore"), "");
  assert.strictEqual(scan.extOf(""), "");
});

// ── 附：索引库路径与 profile 隔离 ───────────────────────────────────────

test("defaultIndexPath：落配置目录下的 index/ 且按 profile 隔离", () => {
  const a = store.defaultIndexPath("alpha");
  const b = store.defaultIndexPath("beta");
  assert.notStrictEqual(a, b);
  assert.ok(a.endsWith(path.join("index", "alpha.db")));
  assert.ok(b.endsWith(path.join("index", "beta.db")));
  // 没指定 profile ⇒ 用当前激活的 profile（没有就用 default），总之不进仓库
  const cur = store.defaultIndexPath();
  assert.ok(cur.endsWith(".db"));
  assert.ok(cur.indexOf(path.sep + "index" + path.sep) >= 0);
});
