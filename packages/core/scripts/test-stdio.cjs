const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
const result = spawnSync(process.execPath, [join(__dirname, "../dist/stdio.js")], {
  input: "{\"version\":1,\"id\":\"p0-node\",\"type\":\"hello\"}\n{\"version\":2,\"id\":\"bad\",\"type\":\"hello\"}\nmalformed\n",
  encoding:"utf8", timeout: 5000
});
assert.equal(result.status, 0, result.stderr);
assert.deepEqual(JSON.parse(result.stdout.trim()), {version:1,id:"p0-node",type:"ready"});
assert.equal(result.stderr, "");
console.log("PASS: real Node stdio hello/ready, bad frame ignored and EOF clean exit");
