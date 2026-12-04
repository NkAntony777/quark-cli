// test/batch4-fixes.test.js — 第 3 批核验收尾的 5 个必修项的回归测试。
//
//   P2-1  scoped index build 不得刷新全局新鲜度时钟（原为假绿灯）
//   P3-1  index 系列的信封里不得出现盘符实路径
//   P3-2  MCP 工具描述必须与实现一致（文件名级，不是全文索引）
//   P3-3  证据文档引用的脚本必须**可复现**（已入库）
//   P3-4  文档命令计数必须与现算脚本一致（README 与 gap 文档同口径）
//
// 全部**离线**：HTTP 层用 test/helpers/fake-server.js。

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { runCli, REPO } = require("./helpers/run-cli.js");
const { startFakeServer, ok } = require("./helpers/fake-server.js");

const store = require("../lib/index-store.js");
const builder = require("../lib/index-builder.js");
const mcp = require("../lib/mcp.js");
const commandsLib = require("../lib/commands.js");

// ── 假网盘：按 pdir_fid 返回条目 ──────────────────────────────────────────
//
// 结构：/root.txt（根目录）、/music/a.mp3、/music/b.mp3（子目录）
// 用它构造「scoped build 只扫子目录」的��景。
function makeFakeDrive() {
  const TREE = {
    "0": [
      { fid: "f-root", file_name: "root.txt", dir: false, size: 10 },
      { fid: "f-music", file_name: "music", dir: true, size: 0 },
    ],
    "f-music": [
      { fid: "f-a", file_name: "a.mp3", dir: false, size: 100 },
      { fid: "f-b", file_name: "b.mp3", dir: false, size: 100 },
    ],
  };
  const client = {
    state: { cookie: "" },
    fileSort: async ({ pdirFid }) => {
      const list = TREE[String(pdirFid)] || [];
      return { list: list.slice(), metadata: { total: list.length } };
    },
  };
  return client;
}

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-b4-"));
  return { dir, db: path.join(dir, "index.db") };
}

/**
 * 读一次索引健康状态。
 *
 * ⚠️ 必须**关掉句柄**再返回 —— Windows 上 .db 的句柄不关，
 *    后面 rmSync 临时目录会 EPERM（这个坑踩过）。
 * @param {string} db
 * @returns {object}
 */
function healthOf(db) {
  const h = store.openIndex(db);
  try {
    return store.indexHealth(h);
  } finally {
    h.close();
  }
}

// ── P2-1：scoped build 不得刷新全局新鲜度时钟 ───────────────────────────

test("P2-1 scoped build 不刷新 indexed_at（整库 ageHours 保持不变）", async () => {
  const { dir, db } = tmpDb();
  try {
    const client = makeFakeDrive();

    // ① 先做一次**全量**构建 ⇒ indexed_at = T0
    const full = await builder.buildIndex(client, { root: "/", dbPath: db });
    assert.strictEqual(full.status, "complete", "全量构建应 complete");
    assert.strictEqual(full.scoped, false);

    const h1 = healthOf(db);
    const at0 = h1.lastIndexedAt;
    assert.ok(at0 > 0, "全量构建后应有 indexed_at");
    assert.strictEqual(h1.state, "complete");

    // ② 再做一次 **scoped** 构建（只扫 /music）
    const scoped = await builder.buildIndex(client, { root: "/music", dbPath: db });
    assert.strictEqual(scoped.scoped, true, "scoped 构建必须标 scoped");
    assert.strictEqual(scoped.scopedRoot, "/music");
    // 对外状态必须是 partial（整库不是本次的完整产物）—— 否则调用方会以为整库刷新过
    assert.strictEqual(scoped.status, "partial", "scoped 构建对外应报 partial");
    assert.strictEqual(scoped.scanIncomplete, false, "scoped 与扫描不完整是两回事");
    // scoped 构建后**不得**刷新全局新鲜度时钟
    const h2 = healthOf(db);
    assert.strictEqual(
      h2.lastIndexedAt,
      at0,
      "scoped build 不得刷新 indexed_at（这正是 P2-1 的假绿灯）"
    );
    // 状态必须如实反映"只更新了一部分"
    assert.strictEqual(h2.state, "partial", "scoped build 后整库状态应为 partial");
    assert.strictEqual(h2.fresh, false, "scoped build 不得声称整库新鲜");
    assert.strictEqual(h2.scoped, true);
    assert.strictEqual(h2.scopedRoot, "/music");
    // 降级说明要说清"新鲜度不均匀"，而不是"漏了文件"
    const note = store.healthNote(h2);
    assert.ok(note && note.indexOf("/music") >= 0, "降级说明应点名本次扫的范围: " + note);
    assert.ok(note && note.indexOf("不均匀") >= 0, "降级说明应说明是新鲜度不均匀: " + note);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P2-1 scoped build 不把未被重扫的条目算成刚更新（行级 vs meta 级）", async () => {
  const { dir, db } = tmpDb();
  try {
    const client = makeFakeDrive();
    await builder.buildIndex(client, { root: "/", dbPath: db });

    // 把 meta 的 indexed_at 拨到 3 天前，模拟"老索引"
    const h0 = store.openIndex(db);
    const threeDaysAgo = Date.now() - 3 * 24 * 3600 * 1000;
    store.writeMeta(h0, store.META_INDEXED_AT, String(threeDaysAgo));
    h0.close();

    const before = healthOf(db);
    assert.ok(before.ageHours > 70, "ageHours 应约等于 72");

    // scoped 构建：只重扫 /music
    await builder.buildIndex(client, { root: "/music", dbPath: db });

    const after = healthOf(db);
    assert.ok(
      after.ageHours > 70,
      "scoped build 后整库 ageHours 不得被刷新（实际 " + after.ageHours + "）"
    );
    assert.strictEqual(after.state, "partial");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P2-1 全量构建会清掉 scoped 痕迹并刷新新鲜度", async () => {
  const { dir, db } = tmpDb();
  try {
    const client = makeFakeDrive();
    await builder.buildIndex(client, { root: "/music", dbPath: db });
    let h = healthOf(db);
    assert.strictEqual(h.scoped, true, "先 scoped");

    await builder.buildIndex(client, { root: "/", dbPath: db });
    h = healthOf(db);
    assert.strictEqual(h.scoped, false, "全量构建后 scoped 痕迹应清掉");
    assert.strictEqual(h.state, "complete");
    assert.ok(h.ageHours < 1, "全量构建后 ageHours 应接近 0");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P2-1 CLI：scoped build 的退出码非 0 且输出标明 scoped", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "quark-b4-cli-"));
  try {
    // 用假服务器顶替网盘：/music 下两个文件
    // ⚠️ fake-server 的 handler 签名是 (req, body, url) —— **query 在第三个参数 url 上**，
    //    req 上没有 .query（踩过一次：拿到 undefined，服务器返回 500，测试误判为 CLI 失败）。
    const server = await startFakeServer((req, body, url) => {
      if (url.pathname.indexOf("/file/sort") >= 0) {
        const pdir = String(url.searchParams.get("pdir_fid") || "0");
        const list =
          pdir === "0"
            ? [{ fid: "f-music", file_name: "music", dir: true, size: 0 }]
            : [
                { fid: "f-a", file_name: "a.mp3", dir: false, size: 100 },
                { fid: "f-b", file_name: "b.mp3", dir: false, size: 100 },
              ];
        return ok({ list: list, metadata: { total: list.length } });
      }
      return ok({});
    });
    try {
      const r = await runCli(["index", "build", "/music", "--json"], {
        QUARK_CONFIG_DIR: tmp,
        QUARK_HOME: tmp,
        QUARK_API_BASE: server.url,
        QUARK_COOKIE: "synthetic-cookie",
      });
      const j = JSON.parse(r.stdout);
      assert.strictEqual(j.scoped, true, "CLI 应报 scoped=true");
      assert.strictEqual(j.scopedRoot, "/music");
      assert.strictEqual(j.status, "partial", "CLI 对外状态应为 partial");
      assert.notStrictEqual(r.status, 0, "scoped build 退出码应非 0（只更新了一部分）");
    } finally {
      await server.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── P3-1：index 系列的信封里不得出现本地实路径 ───────────────────────────

test("P3-1 indexPath 已进本地路径脱敏白名单", () => {
  const sanitize = require("../lib/sanitize.js");
  const out = sanitize.redactEnvelopePaths({
    // 合成盘符路径：验证「带盘符的绝对路径会被脱敏」——
    // 用合成值而非本机真实路径（发版前清理项：仓里不留本机绝对路径）。
    indexPath: "C:\\synthetic-test\\quark-cli\\.secrets\\index\\default.db",
    path: "/影视/x.mp4",
  });
  assert.ok(
    !/[A-Za-z]:\\/.test(out.indexPath),
    "indexPath 仍泄漏本地路径: " + out.indexPath
  );
  assert.strictEqual(out.path, "/影视/x.mp4", "网盘路径不受影响");
});

test("P3-1 index status --json 的信封里没有盘符实路径", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "quark-b4-p31-"));
  try {
    const r = await runCli(["index", "status", "--json"], {
      QUARK_CONFIG_DIR: tmp,
      QUARK_HOME: tmp,
    });
    const j = JSON.parse(r.stdout);
    const raw = JSON.stringify(j);
    assert.ok(
      !/[A-Za-z]:\\/.test(raw),
      "index status 信封里出现盘符实路径: " + raw.slice(0, 300)
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── P3-2：MCP 描述必须与实现一致 ─────────────────────────────────────────

test("P3-2 MCP 索引/ask 描述不得声称是全文索引或搜正文", () => {
  const defs = mcp.toolDefs();
  const byName = {};
  for (const d of defs) byName[d.name] = d;

  for (const name of ["quark_index_build", "quark_index_status", "quark_ask"]) {
    const d = byName[name];
    assert.ok(d, "缺少工具 " + name);
    assert.ok(
      d.description.indexOf("全文索引") < 0,
      name + " 的描述不该出现「全文索引」（实现是文件名级）: " + d.description
    );
    assert.ok(
      d.description.indexOf("正文片段") < 0,
      name + " 的描述不该出现「正文片段」（索引里没有正文）: " + d.description
    );
  }

  // 必须**明确**说清是文件名级、搜不到正文
  assert.ok(/文件名级/.test(byName.quark_index_build.description), "index_build 描述应写明文件名级");
  assert.ok(/文件名级/.test(byName.quark_index_status.description), "index_status 描述应写明文件名级");
  assert.ok(/文件名级/.test(byName.quark_ask.description), "ask 描述应写明文件名级");
  assert.ok(
    byName.quark_ask.description.indexOf("搜不到文件正文") >= 0 ||
      byName.quark_ask.description.indexOf("不检索正文") >= 0 ||
      byName.quark_ask.description.indexOf("搜不到正文") >= 0,
    "ask 描述应明说搜不到正文"
  );
});

test("P3-2 MCP 描述与命令目录口径不漂移（描述由命令目录派生）", () => {
  const mcpSrc = fs.readFileSync(path.join(REPO, "lib", "mcp.js"), "utf8");
  assert.ok(
    mcpSrc.indexOf('require("./commands")') >= 0,
    "mcp.js 应 require 命令目录（唯一事实来源）"
  );
  assert.ok(
    mcpSrc.indexOf("capabilityNote") >= 0,
    "mcp.js 应从命令目录派生能力口径，避免两处各写一份"
  );
  // 命令目录里的 index/ask note 必须自洽（不许说全文索引）
  const indexCmd = commandsLib.getCommand("index");
  const askCmd = commandsLib.getCommand("ask");
  assert.ok(indexCmd.note.indexOf("文件名级") >= 0, "命令目录的 index note 应写明文件名级");
  assert.ok(askCmd.note.indexOf("文件名级") >= 0, "命令目录的 ask note 应写明文件名级");
});

// ── P3-3：证据文档引用的脚本必须可复现（已入库） ─────────────────────────

test("P3-3 通用凭据扫描器已入库（可复现）", () => {
  const p = path.join(REPO, "scripts", "evidence", "scan-local-secrets.cjs");
  assert.ok(fs.existsSync(p), "scan-local-secrets.cjs 应入库（否则取证不可复现）");
  const src = fs.readFileSync(p, "utf8");
  assert.ok(src.indexOf("只打印") >= 0 || src.indexOf("绝不打印") >= 0, "扫描器应声明不打印凭据值");
});

test("P3-3 证据文档不得引用未入库的脚本", () => {
  const dir = path.join(REPO, "docs", "evidence");
  const files = fs.readdirSync(dir).filter((n) => n.endsWith(".txt"));
  const known = new Set(fs.readdirSync(path.join(REPO, "scripts", "evidence")));
  for (const f of files) {
    const content = fs.readFileSync(path.join(dir, f), "utf8");
    const refs = content.match(/_batch3_[A-Za-z0-9_]+\.(?:cjs|mjs|js|ps1)/g) || [];
    for (const ref of refs) {
      assert.ok(
        known.has(ref),
        f + " 引用了未入库的脚本 " + ref + "（取证不可复现）"
      );
    }
  }
});

// ── P3-4：文档计数与现算脚本一致 ─────────────────────────────────────────

test("P3-4 计数脚本的等式自洽（32 + 1 + 1 = 34）", () => {
  const p = path.join(REPO, "scripts", "count-commands.cjs");
  assert.ok(fs.existsSync(p), "count-commands.cjs 应入库（对外数字必须现算）");
  const { execFileSync } = require("node:child_process");
  const out = execFileSync(process.execPath, [p, "--json"], { encoding: "utf8" });
  const r = JSON.parse(out);
  assert.strictEqual(r.quarkTotal, 34, "quark 命令总数应为 34");
  assert.strictEqual(
    r.aligned + r.unsupportedSameName + r.quarkOnly,
    r.quarkTotal,
    "口径不自洽: " + r.aligned + "+" + r.unsupportedSameName + "+" + r.quarkOnly
  );
  assert.strictEqual(r.quarkOnly, 1, "quark 独有应只有 verify");
  assert.deepStrictEqual(r.lists.quarkOnly, ["verify"]);
  // ⚠️ 口径随实现变化（2026-12-04 第 5 批）：cp 已用 get+put 组合实现 ⇒ 不再算"不支持"；
  //     offline 仍是唯一"同名但夸克明确不支持"的命令（errno=16）。
  assert.deepStrictEqual(r.lists.unsupported, ["offline"]);
  assert.strictEqual(r.unsupportedSameName, 1, "同名但不支持应只有 offline（cp 已组合实现）");
});

test("P3-4 README 与 gap 文档引用同一个口径且不再互相矛盾", () => {
  const readme = fs.readFileSync(path.join(REPO, "README.md"), "utf8");
  const gap = fs.readFileSync(path.join(REPO, "docs", "gap-vs-bdp.md"), "utf8");
  // 两份都必须指向现算脚本
  assert.ok(readme.indexOf("count-commands.cjs") >= 0, "README 应引用现算脚本");
  assert.ok(gap.indexOf("count-commands.cjs") >= 0, "gap 文档应引用现算脚本");
  // 两份都必须出现同一组数字（口径随实现变化：2026-12-04 第 5 批 ⇒ 32 + 1 + 1 = 34）
  for (const n of ["34", "32", "1"]) {
    assert.ok(readme.indexOf("**" + n + "**") >= 0, "README 缺数字 " + n);
    assert.ok(gap.indexOf("**" + n + "**") >= 0, "gap 缺数字 " + n);
  }
  // 旧的矛盾口径不该再出现
  assert.ok(readme.indexOf("同名同义的 **18** 条") < 0, "README 的旧口径 18 仍在");
  assert.ok(gap.indexOf("| **21**") < 0, "gap 的旧口径 21 仍在");
});

// ── P3-5：专用 Chrome 口径要写清楚 ──────────────────────────────────────

test("P3-5 README 写清专用 Chrome（9528）口径与续会话方法", () => {
  const readme = fs.readFileSync(path.join(REPO, "README.md"), "utf8");
  assert.ok(readme.indexOf("9528") >= 0, "README 应提 9528");
  assert.ok(
    readme.indexOf("web-profile") >= 0,
    "README 应说明 profile 落在 web-profile"
  );
  assert.ok(
    readme.indexOf("login --cdp --port 9528") >= 0,
    "README 应给出续会话方法"
  );
  assert.ok(
    readme.indexOf("不关闭那个实例") >= 0 || readme.indexOf("不关闭**") >= 0 ||
      readme.indexOf("不关掉它") >= 0,
    "README 应说明 CLI 不关闭该实例"
  );
});
