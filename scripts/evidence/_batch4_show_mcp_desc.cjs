// TEMP SCRIPT (batch4) - 打印三个索引/问答工具的 MCP 描述（人工核对口径）。
const path = require('node:path');
const REPO = path.join(__dirname, '..', '..');
const mcp = require(path.join(REPO, 'lib', 'mcp.js'));
for (const name of ['quark_index_build', 'quark_index_status', 'quark_ask']) {
  const d = mcp.toolDefs().find((x) => x.name === name);
  console.log('=== ' + name + ' ===');
  console.log(d.description);
  console.log('');
}
