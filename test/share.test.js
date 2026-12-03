// test/share.test.js — 转存流程的纯逻辑（任务结果 → 落地 fid/名字）
"use strict";

const test = require("node:test");
const assert = require("node:assert");

const share = require("../lib/share");

test("extractSavedFids：兼容几种任务结果形状", () => {
  assert.deepStrictEqual(share.extractSavedFids({ save_as_top_fids: ["f1", "f2"] }), ["f1", "f2"]);
  assert.deepStrictEqual(share.extractSavedFids({ save_as: { save_as_top_fids: ["f9"] } }), ["f9"]);
  assert.deepStrictEqual(share.extractSavedFids({ file_infos: [{ fid: "a" }, { fid: "b" }] }), ["a", "b"]);
  assert.deepStrictEqual(share.extractSavedFids({ fid_list: ["z"] }), ["z"]);
  assert.deepStrictEqual(share.extractSavedFids({}), []);
  assert.deepStrictEqual(share.extractSavedFids(null), []);
});

test("extractSavedFids：去重", () => {
  const out = share.extractSavedFids({ save_as_top_fids: ["f1", "f1"], fid_list: ["f1", "f2"] });
  assert.deepStrictEqual(out, ["f1", "f2"]);
});
