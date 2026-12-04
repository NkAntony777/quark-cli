// TEMP SCRIPT (batch3) - 统计 window.encryption 命中数（订正 P3e 的口径）。
const fs = require('node:fs');
const DIR = path.join(__dirname, '..', '..', '.tmp', 'bundle3');
for (const f of ['index.js', 'share.js']) {
  const s = fs.readFileSync(DIR + '\\' + f, 'utf8');
  const all = s.match(/window\.encryption/g) || [];
  console.log(f, 'window.encryption hits =', all.length);
  // 定义点：形如 window.encryption= 或 window.encryption = 或 .encryption=
  const defs = s.match(/window\.encryption\s*=/g) || [];
  console.log('   assignment/def sites =', defs.length);
}
