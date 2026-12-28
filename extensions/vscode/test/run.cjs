const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { runTests } = require("@vscode/test-electron");
(async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "devferry-vscode-"));
  const options = {
    version:"1.100.3",
    extensionDevelopmentPath: path.resolve(__dirname,".."),
    extensionTestsPath: path.join(__dirname,"smoke.cjs"),
    launchArgs:["--user-data-dir",path.join(sandbox,"data"),"--extensions-dir",path.join(sandbox,"extensions"),"--disable-extensions","--skip-welcome","--skip-release-notes"]
  };
  if (process.env.DEVFERRY_VSCODE_EXECUTABLE) {
    options.vscodeExecutablePath=process.env.DEVFERRY_VSCODE_EXECUTABLE;
    delete options.version;
  }
  await runTests(options);
})().catch(error => { console.error(error.message); process.exitCode=1; });
