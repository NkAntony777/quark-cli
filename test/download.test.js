// test/download.test.js — 分块下载 + size 校验 + 断点续传 + md5
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { createClient } = require("../lib/api");
const download = require("../lib/download");
const { startFakeServer, ok } = require("./helpers/fake-server");

/** 造一个支持 Range 的静态文件服务器。 */
function startFileServer(buffer, opts = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const range = req.headers.range;
    requests.push({ range: range || null });
    const total = opts.truncateTo === undefined ? buffer.length : Math.min(buffer.length, opts.truncateTo);
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      const start = Number(m[1]);
      const end = m[2] ? Number(m[2]) : total - 1;
      if (start >= total) {
        res.writeHead(416, { "content-range": "bytes */" + total });
        res.end();
        return;
      }
      const slice = buffer.subarray(start, Math.min(end + 1, total));
      res.writeHead(206, {
        "content-type": "application/octet-stream",
        "content-length": String(slice.length),
        "content-range": "bytes " + start + "-" + (start + slice.length - 1) + "/" + total,
      });
      res.end(slice);
      return;
    }
    const slice = buffer.subarray(0, total);
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(slice.length) });
    res.end(slice);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        url: "http://127.0.0.1:" + server.address().port + "/blob",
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

async function fakeApi(downloadUrl, declaredSize) {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/download") {
      // ⚠️ 网盘声明的 md5 是**混淆值**（≠ 明文 MD5）—— 真实账号实测
      return ok([{ fid: "f1", file_name: "movie.bin", size: declaredSize, md5: "0".repeat(32), download_url: downloadUrl }]);
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  return server;
}

test("下载：size 校验 + md5/localMd5 + verified", async () => {
  const buf = crypto.randomBytes(200000);
  const fileServer = await startFileServer(buf);
  const api = await fakeApi(fileServer.url, buf.length);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-dl-"));
  try {
    const client = createClient({ apiBase: api.url, cookie: "x=1", retries: 0 });
    const r = await download.downloadFile({
      client,
      entry: { fid: "f1", name: "movie.bin", size: buf.length },
      destDir: dir,
      chunkSize: 64 * 1024,
    });
    assert.strictEqual(r.size, buf.length);
    assert.strictEqual(r.bytes, buf.length);
    assert.strictEqual(r.verified, true);
    assert.strictEqual(r.verifiedBy, "size");
    // md5 口径（2026-12-04 P2 修复 · 全仓统一）：
    //   md5 = 网盘声明的混淆值；localMd5 = 本地落盘文件的明文 MD5
    assert.strictEqual(r.md5, "0".repeat(32), "md5 应是网盘声明值");
    assert.strictEqual(r.localMd5, crypto.createHash("md5").update(buf).digest("hex"), "localMd5 应是本地明文 MD5");
    assert.strictEqual(r.md5Match, null, "混淆值不可比对 ⇒ null（未知），不是 false");
    assert.ok(fs.existsSync(r.localPath));
    assert.ok(!fs.existsSync(r.localPath + ".part"), "下载完成后不应残留 .part");
    assert.strictEqual(fs.readFileSync(r.localPath).length, buf.length);
    assert.ok(fileServer.requests.length >= 3, "应分成多块下载");
  } finally {
    await fileServer.close();
    await api.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("size 不一致时报 errno=5（宁可失败也不交残缺文件）", async () => {
  const buf = crypto.randomBytes(10000);
  const fileServer = await startFileServer(buf, { truncateTo: 5000 });
  const api = await fakeApi(fileServer.url, buf.length);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-dl-"));
  try {
    const client = createClient({ apiBase: api.url, cookie: "x=1", retries: 0 });
    await assert.rejects(
      () =>
        download.downloadFile({
          client,
          entry: { fid: "f1", name: "movie.bin", size: buf.length },
          destDir: dir,
          chunkSize: 4096,
        }),
      (e) => {
        assert.strictEqual(e.errno, 5);
        assert.strictEqual(e.expectedSize, buf.length);
        assert.strictEqual(e.actualSize, 5000);
        return true;
      }
    );
  } finally {
    await fileServer.close();
    await api.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("断点续传：已有 .part 时从断点继续，不重下前半段", async () => {
  const buf = crypto.randomBytes(100000);
  const fileServer = await startFileServer(buf);
  const api = await fakeApi(fileServer.url, buf.length);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-dl-"));
  try {
    const partPath = path.join(dir, "movie.bin.part");
    fs.writeFileSync(partPath, buf.subarray(0, 40000));
    const client = createClient({ apiBase: api.url, cookie: "x=1", retries: 0 });
    const r = await download.downloadFile({
      client,
      entry: { fid: "f1", name: "movie.bin", size: buf.length },
      destDir: dir,
      resume: true,
      chunkSize: 30000,
    });
    assert.strictEqual(r.bytes, buf.length);
    assert.strictEqual(r.resumed, true);
    assert.ok(fs.readFileSync(r.localPath).equals(buf), "续传后的内容必须与源完全一致");
    const first = fileServer.requests[0].range;
    assert.ok(/bytes=40000-/.test(first), "续传应从 40000 开始，实际: " + first);
  } finally {
    await fileServer.close();
    await api.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("不带 --resume 时不接着旧 .part 下（重头来）", async () => {
  const buf = crypto.randomBytes(50000);
  const fileServer = await startFileServer(buf);
  const api = await fakeApi(fileServer.url, buf.length);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-dl-"));
  try {
    fs.writeFileSync(path.join(dir, "movie.bin.part"), Buffer.alloc(20000, 7));
    const client = createClient({ apiBase: api.url, cookie: "x=1", retries: 0 });
    const r = await download.downloadFile({
      client,
      entry: { fid: "f1", name: "movie.bin", size: buf.length },
      destDir: dir,
      chunkSize: 20000,
    });
    assert.ok(fs.readFileSync(r.localPath).equals(buf), "应当重新完整下载");
  } finally {
    await fileServer.close();
    await api.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("--force：丢掉已有目标文件重下", async () => {
  const buf = crypto.randomBytes(20000);
  const fileServer = await startFileServer(buf);
  const api = await fakeApi(fileServer.url, buf.length);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-dl-"));
  try {
    fs.writeFileSync(path.join(dir, "movie.bin"), Buffer.alloc(20000, 9));
    const client = createClient({ apiBase: api.url, cookie: "x=1", retries: 0 });
    const r = await download.downloadFile({
      client,
      entry: { fid: "f1", name: "movie.bin", size: buf.length },
      destDir: dir,
      force: true,
    });
    assert.ok(fs.readFileSync(r.localPath).equals(buf));
  } finally {
    await fileServer.close();
    await api.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("safeFileName：去掉路径分隔符与非法字符", () => {
  assert.strictEqual(download.safeFileName("../../etc/passwd"), "passwd");
  assert.strictEqual(download.safeFileName("a:b*c?.txt"), "a_b_c_.txt");
  assert.strictEqual(download.safeFileName(""), "download");
});
