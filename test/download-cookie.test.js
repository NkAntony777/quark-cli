// test/download-cookie.test.js — 下载请求必须带会话 cookie；传输层错误要能看到 cause
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const download = require("../lib/download");

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "quark-dl-"));
}

function fakeClient(seen, body) {
  return {
    state: { cookie: "__pus=SESSION; __kp=1", userAgent: "UA/1" },
    async fileDownload() {
      return [{ fid: "f1", file_name: "x.bin", size: body.length, md5: "m", download_url: "https://cdn.example/x" }];
    },
  };
}

test("下载请求带上会话 cookie 与 UA（夸克 CDN 的鉴权回调要读会话）", async () => {
  const dir = tmpDir();
  const body = Buffer.from("hello world");
  let captured = null;
  const fetchImpl = async (url, init) => {
    captured = init.headers;
    return {
      status: 206,
      headers: { get: () => String(body.length) },
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    };
  };
  try {
    const r = await download.downloadFile({
      client: fakeClient(null, body),
      entry: { fid: "f1", name: "x.bin", size: body.length },
      destDir: dir,
      fetchImpl,
      browserFallback: false,
    });
    assert.ok(captured, "应发出过请求");
    assert.strictEqual(captured.cookie, "__pus=SESSION; __kp=1");
    assert.strictEqual(captured["user-agent"], "UA/1");
    assert.ok(String(captured.range).indexOf("bytes=0-") === 0, "应是 Range 分片请求");
    assert.strictEqual(r.bytes, body.length);
    assert.strictEqual(r.verified, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("传输层失败要把 undici 的 cause 打出来（不能只报 fetch failed）", async () => {
  const dir = tmpDir();
  const fetchImpl = async () => {
    const e = new TypeError("fetch failed");
    e.cause = { code: "ECONNRESET", errno: -10054, syscall: "read", message: "socket hang up" };
    throw e;
  };
  try {
    await assert.rejects(
      () =>
        download.downloadFile({
          client: fakeClient(null, Buffer.from("x")),
          entry: { fid: "f1", name: "x.bin", size: 1 },
          destDir: dir,
          fetchImpl,
          browserFallback: false,
        }),
      (err) => {
        assert.strictEqual(err.errno, 15);
        assert.ok(err.message.indexOf("ECONNRESET") >= 0, "错误信息应含 cause.code: " + err.message);
        assert.ok(err.message.indexOf("socket hang up") >= 0, "错误信息应含 cause.message: " + err.message);
        return true;
      }
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});