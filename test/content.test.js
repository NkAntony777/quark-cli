// test/content.test.js — 内容级读取（cat/head/tail/grep/peek）、整理计划、重复检测
//
// 全离线：API 走假服务器（test/helpers/fake-server.js）；
// 直链字节走本文件里的「字节服务器」—— 假服务器只能写字符串（JSON/utf8），
// GBK 这类**原始字节**必须自己 res.end(buffer) 才能按字节落地。
//
// 假服务器会把请求形态（方法/路径/query/请求体/请求头）记录进 requests[]，
// 这里把它们钉成断言：接口形态变了，测试立刻红。

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const { createClient } = require("../lib/api");
const { startFakeServer, ok, failEnvelope } = require("./helpers/fake-server");
const content = require("../lib/content");
const organize = require("../lib/organize");
const dedup = require("../lib/dedup");

// ── 测试夹具（合成数据，无任何真实凭据）────────────────────────────────

const UTF8_TEXT = "alpha\nbravo\ncharlie\ndelta\n";
/** 「你好\n世界\n」的 GBK 字节（GBK: 你=C4E3 好=BAC3 世=CAC0 界=BDE7）。 */
const GBK_BYTES = Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a, 0xca, 0xc0, 0xbd, 0xe7, 0x0a]);
const GBK_TEXT = "你好\n世界\n";
/** PNG 魔数 + NUL 字节 —— 二进制。 */
const BIN_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03]);
const PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "utf8");
/** 12 行 —— 用来验证预览只出前 10 行。 */
const MANY_TEXT = Array.from({ length: 12 }, (_, i) => "line " + (i + 1)).join("\n") + "\n";
/** 300 行、约 12 KB —— 用来验证 tail 不从文件开头读。 */
const LONG_TEXT = Array.from({ length: 300 }, (_, i) => "第 " + (i + 1) + " 行 tail 填充内容填充内容填充").join("\n") + "\n";

/** 本地时区的 2024 年年中时间戳（秒）。 */
const TS = Math.floor(new Date(2024, 5, 15, 12, 0, 0).getTime() / 1000);

// ── 字节服务器（按 Range 返回原始字节）────────────────────────────────

/**
// 起一个能按 Range 返回原始字节的小服务器。
// @param {object} spec {files: {path: Buffer}, errors: {path: {status, body}}}
// @returns {Promise<{url: string, requests: object[], close: function}>}
 */
function startByteServer(spec) {
  const files = (spec && spec.files) || {};
  const errors = (spec && spec.errors) || {};
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url, "http://127.0.0.1");
      const rec = {
        method: req.method,
        path: url.pathname,
        headers: req.headers,
        range: null,
        start: null,
        end: null,
        total: null,
      };
      requests.push(rec);

      const errSpec = errors[url.pathname];
      if (errSpec) {
        res.writeHead(errSpec.status, { "content-type": "text/plain; charset=utf-8" });
        res.end(errSpec.body || "");
        return;
      }

      const buf = files[url.pathname];
      if (!buf) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("not found");
        return;
      }

      const rangeHeader = req.headers.range;
      if (!rangeHeader) {
        rec.range = null;
        rec.start = 0;
        rec.end = buf.length - 1;
        rec.total = buf.length;
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "accept-ranges": "bytes",
          "content-length": String(buf.length),
        });
        res.end(buf);
        return;
      }

      const m = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader));
      if (!m) {
        res.writeHead(416, { "content-range": "bytes */" + buf.length });
        res.end();
        return;
      }
      let start;
      let end;
      if (m[1] === "") {
        // 后缀形式 bytes=-N：取文件末尾 N 字节
        const n = Number(m[2]);
        start = Math.max(0, buf.length - n);
        end = buf.length - 1;
      } else {
        start = Number(m[1]);
        end = m[2] === "" ? buf.length - 1 : Math.min(Number(m[2]), buf.length - 1);
      }
      if (start >= buf.length || start > end) {
        rec.total = buf.length;
        res.writeHead(416, { "content-range": "bytes */" + buf.length });
        res.end();
        return;
      }
      rec.range = String(rangeHeader);
      rec.start = start;
      rec.end = end;
      rec.total = buf.length;
      res.writeHead(206, {
        "content-type": "application/octet-stream",
        "accept-ranges": "bytes",
        "content-range": "bytes " + start + "-" + end + "/" + buf.length,
        "content-length": String(end - start + 1),
      });
      res.end(buf.subarray(start, end + 1));
    });
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        url: "http://127.0.0.1:" + addr.port,
        requests,
        close: () =>
          new Promise((r) => {
            server.close(() => r());
            if (typeof server.closeAllConnections === "function") server.closeAllConnections();
          }),
      });
    });
  });
}

/**
// 内容级读取用的假网盘：API 用假服务器，直链字节用字节服务器。
// @param {object} spec {files: [{fid, name, buf}], md5s: {}, errors: {}}
// @returns {Promise<object>}
 */
async function contentDrive(spec) {
  const s = spec || {};
  const files = s.files || [];
  const md5s = s.md5s || {};
  const bytePaths = {};
  for (const f of files) bytePaths["/dl/" + f.fid] = f.buf;
  const bytes = await startByteServer({ files: bytePaths, errors: s.errors });
  const tree = {
    "0": files.map((f) => ({
      fid: f.fid,
      file_name: f.name,
      dir: false,
      size: f.buf.length,
      pdir_fid: "0",
    })),
  };
  const api = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      const fid = url.searchParams.get("pdir_fid") || "0";
      const list = tree[fid] || [];
      return ok({ list, metadata: { total: list.length } });
    }
    if (url.pathname === "/1/clouddrive/file/download") {
      const fids = (body && body.fids) || [];
      const data = fids.map((fid) => {
        const f = files.find((x) => x.fid === fid) || {};
        return {
          fid,
          file_name: f.name || fid,
          size: f.buf ? f.buf.length : 0,
          md5: md5s[fid] || "",
          download_url: bytes.url + "/dl/" + fid,
        };
      });
      return ok(data);
    }
    return { status: 404, body: { status: 404, code: 404, message: "not found" } };
  });
  const client = createClient({ apiBase: api.url, cookie: "synthetic=1", retries: 0 });
  return {
    bytes,
    api,
    client,
    close: async () => {
      await api.close();
      await bytes.close();
    },
  };
}

/**
// 整理用的假网盘：支持建目录与批量移动。
// @returns {Promise<object>}
 */
async function organizeDrive() {
  const tree = { "0": [] };
  let created = 0;
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      const fid = url.searchParams.get("pdir_fid") || "0";
      const list = tree[fid] || [];
      return ok({ list, metadata: { total: list.length } });
    }
    if (url.pathname === "/1/clouddrive/file" && req.method === "POST") {
      created += 1;
      const fid = "dir_" + created;
      const parent = String(body.pdir_fid || "0");
      if (!tree[parent]) tree[parent] = [];
      tree[parent].push({ fid, file_name: body.file_name, dir: true, size: 0, pdir_fid: parent });
      return ok({ fid, file_name: body.file_name });
    }
    if (url.pathname === "/1/clouddrive/file/move" && req.method === "POST") {
      return ok({ task_id: "task-1", finish: true });
    }
    return { status: 404, body: { status: 404, code: 404, message: "not found" } };
  });
  const client = createClient({ apiBase: server.url, cookie: "synthetic=1", retries: 0 });
  return { server, client };
}

/**
// 重复检测用的假网盘。
// @param {object} spec {tree, md5s, failDirs}
// @returns {Promise<object>}
 */
async function dedupDrive(spec) {
  const s = spec || {};
  const tree = s.tree || {};
  const md5s = s.md5s || {};
  const failDirs = s.failDirs || [];
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      const fid = url.searchParams.get("pdir_fid") || "0";
      if (failDirs.indexOf(fid) >= 0) {
        return failEnvelope(500, 500, "该目录暂时读不到");
      }
      const list = tree[fid] || [];
      return ok({ list, metadata: { total: list.length } });
    }
    if (url.pathname === "/1/clouddrive/file/download") {
      const fids = (body && body.fids) || [];
      const data = fids.map((fid) => ({ fid, file_name: fid, size: 0, md5: md5s[fid] || "" }));
      return ok(data);
    }
    return { status: 404, body: { status: 404, code: 404, message: "not found" } };
  });
  const client = createClient({ apiBase: server.url, cookie: "synthetic=1", retries: 0 });
  return { server, client };
}

// ── content：cat ────────────────────────────────────────────────────

test("cat：UTF-8 文本解码正确", async () => {
  const drive = await contentDrive({
    files: [{ fid: "f1", name: "utf8.txt", buf: Buffer.from(UTF8_TEXT, "utf8") }],
  });
  try {
    const r = await content.cat(drive.client, { path: "/utf8.txt" });
    assert.strictEqual(r.path, "/utf8.txt");
    assert.strictEqual(r.content, UTF8_TEXT);
    assert.strictEqual(r.encoding, "utf-8");
    assert.strictEqual(r.truncated, false);
    assert.strictEqual(r.marker, null);
    assert.strictEqual(r.readBytes, Buffer.byteLength(UTF8_TEXT));
    assert.strictEqual(r.totalBytes, Buffer.byteLength(UTF8_TEXT));
  } finally {
    await drive.close();
  }
});

test("cat：GBK 文本解码正确（不是乱码）", async () => {
  const drive = await contentDrive({
    files: [{ fid: "f1", name: "gbk.txt", buf: GBK_BYTES }],
  });
  try {
    const r = await content.cat(drive.client, { path: "/gbk.txt" });
    assert.strictEqual(r.content, GBK_TEXT);
    // GBK / GB18030 解码结果一致时按规则取替换字符更少者（这里并列，取 gbk）
    assert.ok(r.encoding === "gbk" || r.encoding === "gb18030");
    assert.strictEqual(r.encoding, "gbk");
    assert.strictEqual(r.truncated, false);
  } finally {
    await drive.close();
  }
});

test("cat：超过上限时截断并在末尾加标记行", async () => {
  const buf = Buffer.from(LONG_TEXT, "utf8");
  const drive = await contentDrive({ files: [{ fid: "f1", name: "long.txt", buf }] });
  try {
    const r = await content.cat(drive.client, { path: "/long.txt", maxBytes: 32 });
    assert.strictEqual(r.truncated, true);
    assert.strictEqual(r.readBytes, 32);
    assert.strictEqual(r.totalBytes, buf.length);
    assert.ok(r.marker.indexOf("共 " + buf.length + " 字节") >= 0);
    assert.ok(r.marker.indexOf("已读 32 字节") >= 0);
    assert.ok(r.content.endsWith(r.marker));
  } finally {
    await drive.close();
  }
});

test("cat：二进制文件报错，而不是返回乱码", async () => {
  const drive = await contentDrive({ files: [{ fid: "f1", name: "bin.png", buf: BIN_BYTES }] });
  try {
    await assert.rejects(
      () => content.cat(drive.client, { path: "/bin.png" }),
      (e) => {
        assert.strictEqual(e.errno, 2);
        assert.strictEqual(e.reason, "binary-file");
        assert.ok(/PNG/.test(e.message));
        return true;
      }
    );
  } finally {
    await drive.close();
  }
});

test("cat：目录不是文件，报 errno=2", async () => {
  const drive = await contentDrive({
    files: [{ fid: "f1", name: "a.txt", buf: Buffer.from(UTF8_TEXT, "utf8") }],
  });
  try {
    await assert.rejects(
      () => content.cat(drive.client, { path: "/" }),
      (e) => {
        assert.strictEqual(e.errno, 2);
        return true;
      }
    );
  } finally {
    await drive.close();
  }
});

// ── content：head / tail ─────────────────────────────────────────────

test("head：取前 N 行", async () => {
  const drive = await contentDrive({
    files: [{ fid: "f1", name: "utf8.txt", buf: Buffer.from(UTF8_TEXT, "utf8") }],
  });
  try {
    const r = await content.head(drive.client, { path: "/utf8.txt", lines: 2 });
    assert.deepStrictEqual(r.lines, ["alpha", "bravo"]);
    assert.strictEqual(r.truncated, true); // 文件里还有更多行
    assert.strictEqual(r.encoding, "utf-8");
  } finally {
    await drive.close();
  }
});

test("tail：必须走后缀 Range（bytes=-N），不下载整个文件", async () => {
  const buf = Buffer.from(LONG_TEXT, "utf8");
  const drive = await contentDrive({ files: [{ fid: "f1", name: "long.txt", buf }] });
  try {
    const r = await content.tail(drive.client, { path: "/long.txt", lines: 3 });
    const reqs = drive.bytes.requests.filter((q) => q.path === "/dl/f1");
    assert.ok(reqs.length >= 1);
    for (const q of reqs) {
      assert.ok(/^bytes=-\d+$/.test(q.range), "tail 必须是后缀 Range，实际是 " + q.range);
    }
    assert.ok(reqs[0].start > 0, "tail 不该从文件开头读");
    assert.strictEqual(r.lines.length, 3);
    assert.ok(r.lines[2].indexOf("第 300 行") === 0);
    assert.strictEqual(r.totalBytes, buf.length);
  } finally {
    await drive.close();
  }
});

test("readRemoteFile：返回 buffer / size / totalBytes / headType / downloadUrl", async () => {
  const drive = await contentDrive({
    files: [{ fid: "f1", name: "utf8.txt", buf: Buffer.from(UTF8_TEXT, "utf8") }],
  });
  try {
    const r = await content.readRemoteFile(drive.client, { path: "/utf8.txt" });
    assert.ok(Buffer.isBuffer(r.buffer));
    assert.strictEqual(r.size, r.buffer.length);
    assert.strictEqual(r.totalBytes, Buffer.byteLength(UTF8_TEXT));
    assert.strictEqual(r.truncated, false);
    assert.ok(r.headType.length > 0);
    assert.ok(r.downloadUrl.indexOf("/dl/f1") > 0);
    assert.strictEqual(r.encoding, "utf-8");
  } finally {
    await drive.close();
  }
});

test("readRemoteFile：tailBytes 走后缀 Range", async () => {
  const buf = Buffer.from(LONG_TEXT, "utf8");
  const drive = await contentDrive({ files: [{ fid: "f1", name: "long.txt", buf }] });
  try {
    const r = await content.readRemoteFile(drive.client, { path: "/long.txt", tailBytes: 100 });
    assert.strictEqual(r.buffer.length, 100);
    assert.strictEqual(r.truncated, true);
    assert.ok(/^bytes=-\d+$/.test(drive.bytes.requests[0].range));
  } finally {
    await drive.close();
  }
});

// ── content：grep ───────────────────────────────────────────────────

test("grep：字面量匹配给出正确行号", async () => {
  const drive = await contentDrive({
    files: [{ fid: "f1", name: "utf8.txt", buf: Buffer.from(UTF8_TEXT, "utf8") }],
  });
  try {
    const r = await content.grep(drive.client, { path: "/utf8.txt", pattern: "charlie" });
    assert.deepStrictEqual(r.matches, [{ line: 3, content: "charlie" }]);
    assert.strictEqual(r.pattern, "charlie");
    // "a" 出现在 alpha / bravo / charlie / delta 四行里
    const r2 = await content.grep(drive.client, { path: "/utf8.txt", pattern: "a" });
    assert.deepStrictEqual(r2.matches.map((m) => m.line), [1, 2, 3, 4]);
  } finally {
    await drive.close();
  }
});

test("grep：ignoreCase 生效", async () => {
  const drive = await contentDrive({
    files: [{ fid: "f1", name: "utf8.txt", buf: Buffer.from(UTF8_TEXT, "utf8") }],
  });
  try {
    const r = await content.grep(drive.client, { path: "/utf8.txt", pattern: "CHARLIE", ignoreCase: true });
    assert.deepStrictEqual(r.matches, [{ line: 3, content: "charlie" }]);
  } finally {
    await drive.close();
  }
});

test("grep：正则模式给出正确行号", async () => {
  const drive = await contentDrive({
    files: [{ fid: "f1", name: "utf8.txt", buf: Buffer.from(UTF8_TEXT, "utf8") }],
  });
  try {
    const r = await content.grep(drive.client, { path: "/utf8.txt", pattern: "^b.*o$", regex: true });
    assert.deepStrictEqual(r.matches.map((m) => m.line), [2]);
    assert.deepStrictEqual(r.matches.map((m) => m.content), ["bravo"]);
  } finally {
    await drive.close();
  }
});

test("grep：灾难性回溯正则被护栏拒绝（errno=2 / regex-redos）", async () => {
  const drive = await contentDrive({
    files: [{ fid: "f1", name: "utf8.txt", buf: Buffer.from(UTF8_TEXT, "utf8") }],
  });
  try {
    for (const bad of ["(a|a)*b", "(.+)+"]) {
      await assert.rejects(
        () => content.grep(drive.client, { path: "/utf8.txt", pattern: bad, regex: true }),
        (e) => {
          assert.strictEqual(e.errno, 2);
          assert.strictEqual(e.reason, "regex-redos");
          return true;
        }
      );
    }
  } finally {
    await drive.close();
  }
});

test("grep：超长正则被护栏拒绝（errno=2 / regex-too-long）", async () => {
  const drive = await contentDrive({
    files: [{ fid: "f1", name: "utf8.txt", buf: Buffer.from(UTF8_TEXT, "utf8") }],
  });
  try {
    await assert.rejects(
      () => content.grep(drive.client, { path: "/utf8.txt", pattern: "a".repeat(1200), regex: true }),
      (e) => {
        assert.strictEqual(e.errno, 2);
        assert.strictEqual(e.reason, "regex-too-long");
        return true;
      }
    );
  } finally {
    await drive.close();
  }
});

test("grep：运行时超时被护栏中止（errno=2 / regex-timeout）", async () => {
  // 这个模式能过静态检测（没有嵌套量词），但会在匹配时指数级回溯 ——
  // 只能靠 worker 线程的硬超时兜住。
  const drive = await contentDrive({
    files: [{ fid: "f1", name: "a.txt", buf: Buffer.from("a".repeat(2999), "utf8") }],
  });
  try {
    await assert.rejects(
      () =>
        content.grep(drive.client, {
          path: "/a.txt",
          pattern: "a{1,1000}a{1,1000}a{1,1000}c",
          regex: true,
        }),
      (e) => {
        assert.strictEqual(e.errno, 2);
        assert.strictEqual(e.reason, "regex-timeout");
        return true;
      }
    );
  } finally {
    await drive.close();
  }
});

// ── content：peek ───────────────────────────────────────────────────

test("peek：返回 size / headType / 前 10 行预览 / md5Obfuscated", async () => {
  const drive = await contentDrive({
    files: [
      { fid: "f1", name: "many.txt", buf: Buffer.from(MANY_TEXT, "utf8") },
      { fid: "f2", name: "doc.pdf", buf: PDF_BYTES },
    ],
    md5s: { f1: "e541024bd684c7be5a17eb7c73018461" },
  });
  try {
    const r = await content.peek(drive.client, { path: "/many.txt" });
    assert.strictEqual(r.name, "many.txt");
    assert.strictEqual(r.type, "file");
    assert.strictEqual(r.size, Buffer.byteLength(MANY_TEXT));
    assert.strictEqual(r.md5, "e541024bd684c7be5a17eb7c73018461");
    assert.strictEqual(r.md5Obfuscated, true);
    assert.strictEqual(r.downloadUrlAvailable, true);
    assert.strictEqual(r.preview.length, 10); // 12 行只给前 10 行
    assert.strictEqual(r.preview[0], "line 1");
    assert.ok(r.headType.length > 0);

    const pdf = await content.peek(drive.client, { path: "/doc.pdf" });
    assert.strictEqual(pdf.headType, "PDF");
    assert.strictEqual(pdf.preview.length, 0); // 二进制不给预览
  } finally {
    await drive.close();
  }
});

// ── content：Range 错误映射 ──────────────────────────────────────────

test("Range 401 → errno=12（直链被拒）", async () => {
  const drive = await contentDrive({
    files: [{ fid: "f1", name: "a.txt", buf: Buffer.from(UTF8_TEXT, "utf8") }],
    errors: { "/dl/f1": { status: 401, body: "expired" } },
  });
  try {
    await assert.rejects(
      () => content.cat(drive.client, { path: "/a.txt" }),
      (e) => {
        assert.strictEqual(e.errno, 12);
        return true;
      }
    );
  } finally {
    await drive.close();
  }
});

test("Range 403 → errno=12（直链过期）", async () => {
  const drive = await contentDrive({
    files: [{ fid: "f1", name: "a.txt", buf: Buffer.from(UTF8_TEXT, "utf8") }],
    errors: { "/dl/f1": { status: 403, body: "forbidden" } },
  });
  try {
    await assert.rejects(
      () => content.cat(drive.client, { path: "/a.txt" }),
      (e) => {
        assert.strictEqual(e.errno, 12);
        return true;
      }
    );
  } finally {
    await drive.close();
  }
});

test("Range 403 RequestDeniedByCallback → errno=3（会话不对）", async () => {
  const drive = await contentDrive({
    files: [{ fid: "f1", name: "a.txt", buf: Buffer.from(UTF8_TEXT, "utf8") }],
    errors: { "/dl/f1": { status: 403, body: "RequestDeniedByCallback: require login" } },
  });
  try {
    await assert.rejects(
      () => content.cat(drive.client, { path: "/a.txt" }),
      (e) => {
        assert.strictEqual(e.errno, 3);
        return true;
      }
    );
  } finally {
    await drive.close();
  }
});

test("Range 412 → errno=12 且 cdnPrecondition=true（只认浏览器导航）", async () => {
  const drive = await contentDrive({
    files: [{ fid: "f1", name: "a.txt", buf: Buffer.from(UTF8_TEXT, "utf8") }],
    errors: { "/dl/f1": { status: 412, body: "precondition failed" } },
  });
  try {
    await assert.rejects(
      () => content.cat(drive.client, { path: "/a.txt" }),
      (e) => {
        assert.strictEqual(e.errno, 12);
        assert.strictEqual(e.cdnPrecondition, true);
        return true;
      }
    );
  } finally {
    await drive.close();
  }
});

// ── organize ────────────────────────────────────────────────────────

test("organize：扩展名 → 中文分类正确", () => {
  assert.strictEqual(organize.TYPE_MAP.pdf, "文档");
  assert.strictEqual(organize.TYPE_MAP.jpg, "图片");
  assert.strictEqual(organize.TYPE_MAP.mp4, "视频");
  assert.strictEqual(organize.TYPE_MAP.mp3, "音频");
  assert.strictEqual(organize.TYPE_MAP.zip, "压缩包");
  assert.strictEqual(organize.TYPE_MAP.js, "代码");
  assert.strictEqual(organize.TYPE_MAP.json, "数据");
  assert.strictEqual(organize.TYPE_MAP.exe, "安装包");
  // 未登记的扩展名不在表里；「其他」是 classifyFile 的兜底分类
  assert.strictEqual(organize.TYPE_MAP.unknownext, undefined);
  assert.strictEqual(organize.TYPE_RULES.其他.length, 0);
  assert.deepStrictEqual(organize.LAYOUTS, [
    "type-year", "year-type", "type-source", "source-type", "year-source", "source-year",
  ]);
});

test("organize：classifyFile 按布局算出目标目录", () => {
  const c = organize.classifyFile({ name: "报告.pdf", path: "/x/报告.pdf", mtime: TS }, { layout: "type-year" });
  assert.deepStrictEqual(c.categories, ["文档", "2024"]);
  assert.strictEqual(c.target, "/归档/文档/2024");

  const c2 = organize.classifyFile({ name: "报告.pdf", path: "/x/报告.pdf", mtime: TS }, { layout: "year-type" });
  assert.deepStrictEqual(c2.categories, ["2024", "文档"]);
  assert.strictEqual(c2.target, "/归档/2024/文档");

  const c3 = organize.classifyFile(
    { name: "a.jpg", path: "/下载/相机/a.jpg", mtime: TS },
    { layout: "type-source", bySource: true, sourceRoot: "/下载" },
  );
  assert.deepStrictEqual(c3.categories, ["图片", "相机"]);
  assert.strictEqual(c3.target, "/归档/图片/相机");
});

test("organize：extOfName 忽略尾部空格", () => {
  assert.strictEqual(organize.extOfName("a.TXT  "), "txt");
  assert.strictEqual(organize.extOfName("a.txt"), "txt");
  assert.strictEqual(organize.extOfName("archive.tar.gz"), "gz");
  assert.strictEqual(organize.extOfName("无扩展名"), "");
  assert.strictEqual(organize.extOfName(".gitignore"), "");
});

test("organize：yearOf 无效时间戳返回 null（绝不落进 1970）", () => {
  assert.strictEqual(organize.yearOf(0), null);
  assert.strictEqual(organize.yearOf(-1), null);
  assert.strictEqual(organize.yearOf(null), null);
  assert.strictEqual(organize.yearOf(undefined), null);
  assert.strictEqual(organize.yearOf("not-a-time"), null);
  assert.strictEqual(organize.yearOf(TS), "2024");
});

test("organize：同名冲突自动加序号，且不产生 (2) (2) 叠名", () => {
  const files = [
    { path: "/a/report.pdf", name: "report.pdf", size: 1, mtime: TS },
    { path: "/b/report.pdf", name: "report.pdf", size: 2, mtime: TS },
    { path: "/c/report (2).pdf", name: "report (2).pdf", size: 3, mtime: TS },
  ];
  const r = organize.buildPlan(files, { layout: "type-year" });
  assert.strictEqual(r.plan.length, 3);
  const names = r.plan.map((x) => x.name).sort();
  assert.deepStrictEqual(names, ["report (2).pdf", "report (3).pdf", "report.pdf"]);
  assert.ok(r.plan.every((x) => x.name.indexOf("(2) (2)") < 0));

  // 结果与输入顺序无关
  const shuffled = organize.buildPlan([files[2], files[0], files[1]], { layout: "type-year" });
  assert.deepStrictEqual(shuffled.plan.map((x) => x.name).sort(), names);
});

test("organize：已在目标目录内的文件被跳过", () => {
  const files = [
    { path: "/归档/文档/2024/已在目标.pdf", name: "已在目标.pdf", size: 1, mtime: TS },
    { path: "/别处/新.pdf", name: "新.pdf", size: 2, mtime: TS },
  ];
  const r = organize.buildPlan(files, { layout: "type-year" });
  assert.strictEqual(r.plan.length, 1);
  assert.strictEqual(r.plan[0].from, "/别处/新.pdf");
  assert.strictEqual(r.plan[0].to, "/归档/文档/2024/新.pdf");
  assert.strictEqual(r.skipped.length, 1);
  assert.strictEqual(r.skipped[0].reason, "已在目标目录内");
});

test("organize：目标目录里已有的同名文件会占住名字（自动改名）", () => {
  const files = [
    { path: "/归档/文档/2024/同名.pdf", name: "同名.pdf", size: 1, mtime: TS },
    { path: "/别处/同名.pdf", name: "同名.pdf", size: 2, mtime: TS },
  ];
  const r = organize.buildPlan(files, { layout: "type-year" });
  assert.strictEqual(r.plan.length, 1);
  assert.strictEqual(r.plan[0].name, "同名 (2).pdf");
  assert.strictEqual(r.plan[0].renamed, true);
  assert.strictEqual(r.plan[0].targetExists, true);
  assert.strictEqual(r.plan[0].to, "/归档/文档/2024/同名 (2).pdf");
});

test("organize：applyPlan 没有 confirm 时不发起任何请求", async () => {
  const drive = await organizeDrive();
  try {
    const built = organize.buildPlan(
      [{ path: "/资料/a.pdf", name: "a.pdf", size: 1, mtime: TS, fid: "f1" }],
      { layout: "type-year" },
    );
    const out = await organize.applyPlan(drive.client, built.plan, {});
    assert.strictEqual(out.dryRun, true);
    assert.strictEqual(out.moved, 0);
    assert.strictEqual(out.failed, 0);
    assert.strictEqual(out.results.length, 1);
    // 确认闸必须在**任何网络请求之前**
    assert.strictEqual(drive.server.requests.length, 0);
  } finally {
    await drive.server.close();
  }
});

test("organize：applyPlan 有 confirm 时按目标目录分批 file/move", async () => {
  const drive = await organizeDrive();
  try {
    const built = organize.buildPlan(
      [
        { path: "/资料/a.pdf", name: "a.pdf", size: 1, mtime: TS, fid: "f1" },
        { path: "/资料/b.jpg", name: "b.jpg", size: 2, mtime: TS, fid: "f2" },
        { path: "/其它/c.pdf", name: "c.pdf", size: 3, mtime: TS, fid: "f3" },
      ],
      { layout: "type-year" },
    );
    assert.strictEqual(built.plan.length, 3);
    const out = await organize.applyPlan(drive.client, built.plan, { confirm: true });
    assert.strictEqual(out.dryRun, false);
    assert.strictEqual(out.moved, 3);
    assert.strictEqual(out.failed, 0);
    assert.ok(out.note.indexOf("索引延迟") >= 0);

    const moves = drive.server.requests.filter((q) => q.path === "/1/clouddrive/file/move");
    assert.strictEqual(moves.length, 2); // 两个目标目录 → 两批
    const groups = moves.map((m) => m.body.filelist.slice().sort().join(","));
    assert.ok(groups.indexOf("f1,f3") >= 0, "文档/2024 应合成一批，实际：" + groups.join(" | "));
    assert.ok(groups.indexOf("f2") >= 0, "图片/2024 应单独一批，实际：" + groups.join(" | "));
    for (const m of moves) {
      assert.strictEqual(m.body.action_type, 1);
      assert.deepStrictEqual(m.body.exclude_fids, []);
      assert.ok(m.body.to_pdir_fid);
    }

    // 建目录必须 dir_init_lock=false（true 建出来的是上传暂存占位目录）
    const mkdirs = drive.server.requests.filter((q) => q.path === "/1/clouddrive/file");
    assert.ok(mkdirs.length >= 1);
    assert.ok(mkdirs.every((q) => q.body.dir_init_lock === false));
  } finally {
    await drive.server.close();
  }
});

// ── dedup ───────────────────────────────────────────────────────────

const DEDUP_TREE = {
  "0": [
    { fid: "f1", file_name: "a.txt", dir: false, size: 100, updated_at: 100, pdir_fid: "0" },
    { fid: "f2", file_name: "b.txt", dir: false, size: 100, updated_at: 200, pdir_fid: "0" },
    { fid: "f3", file_name: "c.txt", dir: false, size: 100, updated_at: 300, pdir_fid: "0" },
    { fid: "f4", file_name: "big.bin", dir: false, size: 200, updated_at: 400, pdir_fid: "0" },
    { fid: "d1", file_name: "子目录", dir: true, size: 0, pdir_fid: "0" },
  ],
  "d1": [
    { fid: "f5", file_name: "d.txt", dir: false, size: 100, updated_at: 500, pdir_fid: "d1" },
  ],
};

const DEDUP_MD5 = {
  f1: "md5-a",
  f2: "md5-a",
  f5: "md5-a",
  f3: "md5-b",
  f4: "md5-c",
};

test("dedup：同 size 同 md5 聚成一簇，不同 md5 分开", async () => {
  const drive = await dedupDrive({ tree: DEDUP_TREE, md5s: DEDUP_MD5 });
  try {
    const r = await dedup.scanDuplicates(drive.client, { root: "/" });
    assert.strictEqual(r.partial, false);
    assert.strictEqual(r.scannedFiles, 5);
    assert.strictEqual(r.scannedDirs, 2);
    assert.strictEqual(r.clusterCount, 1);
    assert.strictEqual(r.clusters[0].size, 100);
    assert.strictEqual(r.clusters[0].md5, "md5-a");
    assert.strictEqual(r.clusters[0].files.length, 3);
    assert.strictEqual(r.clusters[0].wasted, 200);
    assert.strictEqual(r.duplicateFiles, 2);
    assert.strictEqual(r.wastedBytes, 200);
    // 只按 size 粗筛的上限（4 个同 size 文件）
    assert.strictEqual(r.sizeOnlyWastedBytes, 300);
    assert.strictEqual(r.obfFacts.remoteMd5Obfuscated, true);
    assert.strictEqual(r.obfFacts.bytesDownloaded, 0);
  } finally {
    await drive.server.close();
  }
});

test("dedup：扫描不完整时 partial === true（如实标出来）", async () => {
  const drive = await dedupDrive({ tree: DEDUP_TREE, md5s: DEDUP_MD5, failDirs: ["d1"] });
  try {
    const r = await dedup.scanDuplicates(drive.client, { root: "/" });
    assert.strictEqual(r.partial, true);
    assert.strictEqual(r.failedDirs.length, 1);
    assert.strictEqual(r.failedDirs[0].path, "/子目录");
    assert.ok(r.failedDirs[0].errno !== null);
  } finally {
    await drive.server.close();
  }
});

test("dedup：pickKeepers 的四种策略", () => {
  const clusters = [
    {
      size: 100,
      md5: "md5-a",
      files: [
        { path: "/归档/文档/2024/a.txt", name: "a.txt", size: 100, mtime: 300, fid: "f1" },
        { path: "/b.txt", name: "b.txt", size: 100, mtime: 100, fid: "f2" },
        { path: "/c.txt", name: "c.txt", size: 100, mtime: 200, fid: "f3" },
      ],
    },
  ];
  assert.strictEqual(dedup.pickKeepers(clusters)[0].keep.path, "/b.txt");
  assert.strictEqual(dedup.pickKeepers(clusters, { strategy: "shortest" })[0].keep.path, "/b.txt");
  assert.strictEqual(dedup.pickKeepers(clusters, { strategy: "oldest" })[0].keep.path, "/b.txt");
  assert.strictEqual(dedup.pickKeepers(clusters, { strategy: "newest" })[0].keep.path, "/归档/文档/2024/a.txt");
  assert.strictEqual(dedup.pickKeepers(clusters, { strategy: "/c.txt" })[0].keep.path, "/c.txt");
  // 指定路径不在簇内 → 回退 shortest
  assert.strictEqual(dedup.pickKeepers(clusters, { strategy: "/不在簇里.txt" })[0].keep.path, "/b.txt");

  const picked = dedup.pickKeepers(clusters)[0];
  assert.strictEqual(picked.removable.length, 2);
  assert.strictEqual(picked.removableCount, 2);
  assert.ok(picked.removable.every((f) => f.path !== picked.keep.path));
});
