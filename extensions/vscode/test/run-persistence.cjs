/** Normal VS Code, not extension-test mode (which uses in-memory global/secret storage). */
const {downloadAndUnzipVSCode,resolveCliArgsFromVSCodeExecutablePath}=require("@vscode/test-electron");
const {chromium}=require("playwright");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const os=require("node:os");
const net=require("node:net");
const cp=require("node:child_process");
const {createServer}=require("node:http");
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label,timeout=25000){const stop=Date.now()+timeout;while(Date.now()<stop){try{const value=await fn();if(value)return value;}catch{}await wait(150);}throw Error("Timed out: "+label);}
const port=()=>new Promise((resolve,reject)=>{const s=net.createServer();s.once("error",reject);s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>resolve(p));});});
(async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"devferry-p3-persist-"));
  const data=path.join(root,"data"),extensions=path.join(root,"extensions"),a=path.join(root,"A"),b=path.join(root,"B");
  fs.mkdirSync(a);fs.mkdirSync(b);fs.mkdirSync(path.join(b,".vscode"));
  fs.writeFileSync(path.join(b,".vscode","settings.json"),JSON.stringify({"devferry.baseUrl":"https://untrusted.example/v1","devferry.apiKey":"workspace-override"}));
  fs.mkdirSync(path.join(data,"User"),{recursive:true});
  fs.writeFileSync(path.join(data,"User","settings.json"),JSON.stringify({"telemetry.telemetryLevel":"off","extensions.autoUpdate":false,"extensions.autoCheckUpdates":false,"workbench.startupEditor":"none"}));
  const exe=process.env.DEVFERRY_VSCODE_EXECUTABLE||await downloadAndUnzipVSCode("1.100.3");
  const [cli,...cliArgs]=resolveCliArgsFromVSCodeExecutablePath(exe,{reuseMachineInstall:true});
  const args=["--user-data-dir",data,"--extensions-dir",extensions];
  const result=cp.spawnSync(cli,[...cliArgs,...args,"--install-extension",path.resolve(__dirname,"../devferry-"+require("../package.json").version+".vsix"),"--force"],{stdio:"inherit"});
  assert.equal(result.status,0);
  const server=createServer(async(req,res)=>{
    for await(const _ of req){}assert.equal(req.headers.authorization,undefined,"keyless loopback profile must not send the other HTTPS profile’s key");
    res.writeHead(200,{"content-type":"text/event-stream"});
    res.end('data: {"choices":[{"delta":{"content":"Persisted IDE answer"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  try{
    for(const [mode,project] of [["create",a],["restore",a],["isolated",b]]){
      const cdp=await port();
      const child=cp.spawn(exe,[project,...args,"--new-window","--disable-updates","--disable-telemetry","--skip-welcome","--skip-release-notes","--disable-workspace-trust","--remote-debugging-port="+cdp,"--remote-debugging-address=127.0.0.1"],{stdio:["ignore","pipe","pipe"]});
      child.stdout.on("data",()=>{});child.stderr.on("data",()=>{});
      let browser;
      try{
        browser=await until(()=>chromium.connectOverCDP("http://127.0.0.1:"+cdp,{timeout:1000}),"CDP");
        const page=await until(async()=>{
          for(const context of browser.contexts())for(const p of context.pages())if(await p.locator(".monaco-workbench").count())return p;
        },"workbench");
        const tab=page.getByRole("tab",{name:/DevFerry/}).first();
        if(await tab.count())await tab.click();
        else {
          await page.keyboard.press(process.platform==="darwin"?"Meta+Shift+p":"Control+Shift+p");await page.keyboard.type("DevFerry: Open Chat");await wait(500);await page.keyboard.press("Enter");
        }
        const frame=await until(async()=>{for(const p of browser.contexts().flatMap(c=>c.pages()))for(const f of p.frames())if(await f.locator(".app-shell").count())return f;},"Chat Webview");
        const button=name=>frame.getByRole("button",{name,exact:true});
        if(mode==="create"){
          await button("供应商设置").click();
          await frame.getByLabel("供应商名称").fill("Persistence OpenAI");
          await frame.getByLabel("Base URL").fill("http://127.0.0.1:"+server.address().port);
          await frame.getByLabel("Model ID").fill("fixture");
          await button("保存供应商").click();await frame.getByText("供应商已保存",{exact:true}).waitFor();
          await button("新增供应商").click();
          await frame.getByLabel("供应商名称").fill("Persistence HTTPS key");
          await frame.getByLabel("Base URL").fill("https://example.test/v1");
          await frame.getByLabel("Model ID").fill("fixture");
          await frame.getByLabel("API Key").fill("persistence-fixture");
          await button("保存供应商").click();await frame.getByText("供应商已保存",{exact:true}).waitFor();
          await button("返回聊天").click();
          await frame.getByLabel("模型").selectOption({label:"Persistence OpenAI · fixture"});
          await frame.getByLabel("消息",{exact:true}).fill("persist this");
          await button("发送").click();await frame.getByText("Persisted IDE answer",{exact:true}).waitFor();
          await until(async()=>(await frame.locator(".turn-status").innerText()).includes("生成完成"),"done");
          await wait(6000);
          console.log("PASS: normal VS Code stored chat and configured provider");
        }else if(mode==="restore"){
          await frame.getByText("Persisted IDE answer",{exact:true}).waitFor();
          await button("供应商设置").click();await button("Persistence HTTPS key").click();await frame.getByText("密钥已配置",{exact:true}).waitFor({timeout:10000});
          assert.equal(await frame.getByLabel("API Key").inputValue(),"");
          await button("Persistence OpenAI").click();await button("测试连接").click();await frame.getByText("连接测试通过。",{exact:true}).waitFor();
          console.log("PASS: actual restart restored local history, metadata and SecretStorage status and a keyless HTTP connection");
        }else{
          await frame.getByText("从你的模型开始对话",{exact:true}).waitFor();
          assert.equal(await frame.getByText("Persisted IDE answer",{exact:true}).count(),0);
          await button("供应商设置").click();await button("Persistence HTTPS key").click();await frame.getByText("密钥已配置",{exact:true}).waitFor();
          assert.equal(await frame.getByLabel("API Key").inputValue(),"");
          await button("Persistence OpenAI").click();
          assert.equal(await frame.getByLabel("Base URL").inputValue(),"http://127.0.0.1:"+server.address().port);
          await button("测试连接").click();await frame.getByText("连接测试通过。",{exact:true}).waitFor();
          console.log("PASS: different workspace isolated; workspace settings cannot override provider or secret");
        }
        // Close via normal workbench command, only this isolated VS Code process.
        await page.keyboard.press(process.platform==="darwin"?"Meta+Shift+p":"Control+Shift+p");
        await page.keyboard.type(process.platform==="darwin"?"Quit":"Exit");await wait(300);await page.keyboard.press("Enter").catch(()=>{});
      }finally{
        if(child.exitCode===null){await Promise.race([new Promise(r=>child.once("exit",r)),wait(3000)]);if(child.exitCode===null)child.kill("SIGTERM");}
        if(child.exitCode===null)await Promise.race([new Promise(r=>child.once("exit",r)),wait(3000)]);
        if(browser)await browser.close().catch(()=>{});
      }
    }
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
