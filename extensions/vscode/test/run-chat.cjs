const path=require("node:path");
const os=require("node:os");
const fs=require("node:fs");
const net=require("node:net");
const cp=require("node:child_process");
const {downloadAndUnzipVSCode,resolveCliArgsFromVSCodeExecutablePath,runTests}=require("@vscode/test-electron");
const freePort=()=>new Promise((resolve,reject)=>{const server=net.createServer();server.once("error",reject);server.listen(0,"127.0.0.1",()=>{const port=server.address().port;server.close(()=>resolve(port));});});
(async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"devferry-p3-ide-"));
  const extensionDir=path.join(root,"extensions"),userData=path.join(root,"data");
  const projectA=path.join(root,"A");
  fs.mkdirSync(projectA);fs.writeFileSync(path.join(projectA,"example.ts"),"const demo = 42;\n");
  const exe=process.env.DEVFERRY_VSCODE_EXECUTABLE||await downloadAndUnzipVSCode("1.100.3");
  const [cli,...args]=resolveCliArgsFromVSCodeExecutablePath(exe,{reuseMachineInstall:true});
  const install=cp.spawnSync(cli,[...args,"--user-data-dir",userData,"--extensions-dir",extensionDir,"--install-extension",path.resolve(__dirname,"../devferry-"+require("../package.json").version+".vsix"),"--force"],{stdio:"inherit"});
  if(install.status!==0)throw Error("VSIX install failed");
  {
    const port=await freePort();
    await runTests({
      vscodeExecutablePath:exe,extensionDevelopmentPath:path.join(__dirname,"harness"),extensionTestsPath:path.join(__dirname,"chat-ide.cjs"),
      extensionTestsEnv:{DEVFERRY_CDP_PORT:String(port),DEVFERRY_INSTALLED_DIR:extensionDir},
      launchArgs:[projectA,"--user-data-dir",userData,"--extensions-dir",extensionDir,"--skip-welcome","--skip-release-notes","--remote-debugging-port="+port,"--remote-debugging-address=127.0.0.1","--disable-workspace-trust"]
    });
  }
  console.log("PASS: installed VSIX, real Webview and Core");
})().catch(e=>{console.error(e);process.exitCode=1});
