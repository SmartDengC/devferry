const assert=require("node:assert/strict");
const vscode=require("vscode");
const {chromium}=require("playwright");
const {createServer}=require("node:http");
const path=require("node:path");
const {specialResponse,loopbackProxy}=require("../../../tests/release-fixture.cjs");
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label,timeout=20000){
  const end=Date.now()+timeout;
  while(Date.now()<end){const value=await fn();if(value)return value;await wait(100);}
  throw Error("Timed out: "+label);
}
exports.run=async()=>{
  const ext=vscode.extensions.getExtension("SmartDengC.devferry");
  assert.ok(ext);assert.ok(ext.extensionPath.startsWith(process.env.DEVFERRY_INSTALLED_DIR),"must test installed VSIX, not source checkout");
  const api=await ext.activate();
  const browser=await until(async()=>{try{return await chromium.connectOverCDP("http://127.0.0.1:"+process.env.DEVFERRY_CDP_PORT,{timeout:1000});}catch{return null;}},"CDP");
  await vscode.commands.executeCommand("devferry.openChat");
  const frame=await until(async()=>{
    for(const context of browser.contexts())for(const page of context.pages())for(const frame of page.frames()){
      try{if(await frame.locator(".app-shell").count())return frame;}catch{}
    }return null;
  },"real React Webview");
  await until(()=>api.hasChatRoundTrip(),"host chat.list");
  const button=(name)=>frame.getByRole("button",{name,exact:true});
  const status=()=>frame.locator(".turn-status").innerText();
  const requests=[];let slow=false;
  const server=createServer(async(req,res)=>{
    let data="";for await(const chunk of req)data+=chunk;requests.push({path:req.url,headers:req.headers,body:JSON.parse(data)});
    if(specialResponse(req,res,requests.at(-1).body))return;
    res.writeHead(200,{"content-type":"text/event-stream"});
    if(req.url.endsWith("/messages")){
      res.write('event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":"IDE fixture "}}\n\n');
      res.write('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"answer"}}\n\n');
      res.end('event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
    }else{
      res.write('data: {"choices":[{"delta":{"content":"IDE fixture "}}]}\n\n');
      if(slow)setTimeout(()=>{if(!res.destroyed)res.end('data: {"choices":[{"delta":{"content":"P5 late canceled response"}}]}\n\n')},700);
      else setTimeout(()=>res.end('data: {"choices":[{"delta":{"content":"answer"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'),100);
    }
  });
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  const proxy=await loopbackProxy(server.address().port);
  try{
    const url="http://127.0.0.1:"+server.address().port;
    assert.equal(await button("发送").isEnabled(),false);
    await button("供应商设置").click();
    const fill=async(name,protocol)=>{
      await frame.getByLabel("供应商名称").fill(name);
      await frame.getByLabel("协议").selectOption(protocol);
      await frame.getByLabel("Base URL").fill(url);
      await frame.getByLabel("Model ID").fill("fixture-model");
      await button("保存供应商").click();
      await frame.getByText("供应商已保存",{exact:true}).waitFor();
      assert.equal(await frame.getByLabel("API Key").inputValue(),"");
    };
    await fill("IDE OpenAI","openai-chat");
    await button("测试连接").click();await frame.getByText("连接测试通过。",{exact:true}).waitFor();
    assert.equal(requests[0].headers.authorization,undefined);
    assert.ok(requests[0].body.max_tokens<=8);
    await button("新增供应商").click();await fill("IDE Anthropic","anthropic-messages");
    await button("返回聊天").click();
    await frame.getByLabel("模型").selectOption({label:"IDE OpenAI · fixture-model"});
    const doc=await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(vscode.workspace.workspaceFolders[0].uri.fsPath,"example.ts")));
    const editor=await vscode.window.showTextDocument(doc);
    editor.selection=new vscode.Selection(0,0,0,16);
    await button("添加选中代码").click();
    await frame.getByText("example.ts",{exact:true}).waitFor();
    assert.ok((await frame.locator(".selection-card pre").innerText()).includes("const demo"));
    // P6: host rejects a too-large question before committing or invoking a provider.
    const tooLong="x".repeat(128*1024+1), beforeRejected=requests.length;
    await frame.getByLabel("消息",{exact:true}).fill(tooLong);
    await button("发送").click();
    await frame.getByText("Host 拒绝了此次请求，未发送；原有内容已保留。",{exact:true}).waitFor();
    assert.equal(await frame.getByLabel("消息",{exact:true}).inputValue(),tooLong);
    assert.ok((await frame.locator(".selection-card pre").innerText()).includes("const demo"));
    assert.equal(requests.length,beforeRejected);
    // Remove once and send no selection; then add explicitly for the next request.
    await button("移除 example.ts").click();
    await frame.getByLabel("消息",{exact:true}).fill("first IDE question");
    await button("发送").click();
    await until(async()=> (await status()).includes("生成完成"),"OpenAI completion");
    assert.equal(requests[1].body.messages[0].content,"first IDE question");
    await button("添加选中代码").click();
    await frame.getByLabel("模型").selectOption({label:"IDE Anthropic · fixture-model"});
    await frame.getByLabel("消息",{exact:true}).fill("selected code question");
    await button("发送").click();
    await until(async()=> (await status()).includes("生成完成"),"Anthropic completion");
    assert.equal(requests[2].headers["x-api-key"],undefined);
    assert.ok(requests[2].body.messages.at(-1).content.includes("const demo"));
    slow=true;
    await frame.getByLabel("模型").selectOption({label:"IDE OpenAI · fixture-model"});
    await frame.getByLabel("消息",{exact:true}).fill("cancel this");
    await button("发送").click();await until(()=>requests.length>=4,"slow request");
    await button("停止生成").click();await until(async()=>(await status()).includes("已停止"),"cancel");
    slow=false;
    await button("重新生成").click();await until(async()=>(await status()).includes("生成完成"),"regenerate");
    assert.equal(requests[4].body.messages.filter(m=>m.content==="cancel this").length,1);
    assert.equal(await frame.getByText("IDE fixture answer",{exact:true}).count(),3);
    // Exercise failure and normal Chinese multi-turn responses through both real provider adapters.
    for(const name of ["IDE OpenAI","IDE Anthropic"]){
      await frame.getByLabel("模型").selectOption({label:name+" · fixture-model"});
      await frame.getByLabel("消息",{exact:true}).fill("请用中文回答");await button("发送").click();
      await until(async()=>(await status()).includes("生成完成"),"Chinese completion "+name);
      assert.ok((await frame.getByText("你好世界",{exact:true}).count())>=1);
      assert.ok(requests.at(-1).body.messages.some(m=>m.content==="first IDE question"));
      for(const [prompt,error] of [["P5 HTTP 401","认证失败"],["P5 HTTP 429","供应商限流"],["P5 断流","模型协议响应异常"]]){
        await frame.getByLabel("消息",{exact:true}).fill(prompt);await button("发送").click();
        await until(async()=>(await status()).includes(error),name+" "+prompt);
        assert.equal(await frame.getByText("Synthetic provider error: never render this body",{exact:true}).count(),0);
      }
    }
    await button("供应商设置").click();
    await button("IDE OpenAI").click();
    await frame.getByLabel("代理模式").selectOption("explicit");await frame.getByLabel("HTTP 代理 URL").fill(proxy.url);
    await button("保存供应商").click();
    await frame.getByText("供应商已保存",{exact:true}).waitFor();
    await button("测试连接").click();await frame.getByText("连接测试通过。",{exact:true}).waitFor();assert.ok(proxy.count()>0);
    await proxy.close();await button("返回聊天").click();
    await frame.getByLabel("模型").selectOption({label:"IDE OpenAI · fixture-model"});
    await frame.getByLabel("消息",{exact:true}).fill("proxy offline");await button("发送").click();
    await until(async()=>(await status()).includes("网络连接失败"),"proxy unavailable");
    assert.equal(await frame.getByText("P5 late canceled response",{exact:true}).count(),0);
    await button("删除当前会话").click();await button("确认删除").click();
    await frame.getByText("从你的模型开始对话",{exact:true}).waitFor();
    assert.equal(await frame.getByText("IDE fixture answer",{exact:true}).count(),0);
    console.log("PASS: real installed Webview both protocols, Chinese/multi-turn, 401/429/EOF, explicit proxy & failure, selection, cancellation, regeneration, deletion");
  }finally{await proxy.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
};
