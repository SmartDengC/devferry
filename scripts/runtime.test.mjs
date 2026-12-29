import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync, rmSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runtimeSpec, sha256File, verifyArchive, platformTarget} from './runtime.mjs';

test('release targets map to official pinned Node distributions', () => {
  assert.equal(platformTarget('darwin','arm64'),'darwin-arm64');
  assert.equal(platformTarget('win32','x64'),'win-x64');
  assert.equal(runtimeSpec('darwin-arm64').file,'node-v22.23.1-darwin-arm64.tar.gz');
  assert.equal(runtimeSpec('win-x64').file,'node-v22.23.1-win-x64.zip');
  assert.throws(()=>platformTarget('win32','arm64'));
  assert.throws(()=>runtimeSpec('../darwin-arm64'));
  for (const target of ['darwin-arm64','darwin-x64','linux-arm64','linux-x64','win-x64'])
    assert.match(runtimeSpec(target).sha256,/^[a-f0-9]{64}$/);
});
test('unverified downloads cannot pass the official archive digest', () => {
  const dir=mkdtempSync(join(tmpdir(),'devferry-runtime-test-'));
  try { const path=join(dir,'fake');writeFileSync(path,'untrusted');
    assert.match(sha256File(path),/^[a-f0-9]{64}$/);
    assert.throws(()=>verifyArchive(path,'darwin-arm64'),/SHA-256/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});


test('release package versions stay in sync', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const version = JSON.parse(read('../package.json')).version;
  for (const path of ['../packages/protocol/package.json','../packages/core/package.json','../packages/ui/package.json','../extensions/vscode/package.json']) {
    assert.equal(JSON.parse(read(path)).version, version, path);
  }
  assert.equal(read('../extensions/jetbrains/build.gradle.kts').match(/^version = "([^"]+)"/m)?.[1],version);
});
