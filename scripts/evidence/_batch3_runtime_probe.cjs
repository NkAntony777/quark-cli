// TEMP SCRIPT (batch3) - 运行时能力探测：node:sqlite FTS5 / TextDecoder 编码集 / node 版本。
const out = {};
out.node = process.version;
out.icu = process.config && process.config.variables ? process.config.variables.icu_small : 'n/a';
try {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE VIRTUAL TABLE t USING fts5(tokens, body, tokenize='unicode61')");
  db.exec("INSERT INTO t(tokens, body) VALUES ('ab cd', 'hello')");
  const r = db.prepare("SELECT count(*) c FROM t WHERE t MATCH 'ab'").get();
  out.fts5 = 'available (match rows=' + r.c + ')';
  db.close();
} catch (e) {
  out.fts5 = 'UNAVAILABLE: ' + e.message;
}
for (const enc of ['utf-8', 'gbk', 'gb18030', 'big5', 'shift_jis']) {
  try {
    new TextDecoder(enc);
    out['decoder_' + enc] = 'ok';
  } catch (e) {
    out['decoder_' + enc] = 'FAIL: ' + e.message;
  }
}
out.hasCrypto = typeof require('node:crypto').createHash === 'function';
console.log(JSON.stringify(out, null, 2));
