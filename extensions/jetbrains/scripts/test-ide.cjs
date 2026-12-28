/** Drives only the synthetic DevFerry JCEF test page in an explicitly debug-enabled sandbox. */
const fs=require("node:fs");
const assert=require("node:assert/strict");
const {createServer}=require("node:http");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(fn,label,ms=20000){
  const end=Date.now()+ms;while(Date.now()<end){try{const value=await fn();if(value)return value;}catch{}await sleep(120);}
  throw Error("Timed out: "+label);
}
async function connect(port){
  const target=await wait(async()=>(await (await fetch("http://127.0.0.1:"+port+"/json/list")).json()).find(t=>t.url.startsWith("file:///devferry-")&&t.webSocketDebuggerUrl),"DevFerry JCEF target");
  const socket=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
  let n=0;const pending=new Map();
  socket.onmessage=event=>{const msg=JSON.parse(event.data);if(msg.id&&pending.has(msg.id)){pending.get(msg.id)(msg);pending.delete(msg.id);}};
  async function command(method,params={}){
    const id=++n;const message=new Promise(resolve=>pending.set(id,resolve));socket.send(JSON.stringify({id,method,params}));
    const result=await Promise.race([message,sleep(8000).then(()=>{throw Error("CDP timeout")})]);if(result.error)throw Error("CDP error");
    return result.result;
  }
  return {socket,eval:async expression=>{const r=await command("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error("JCEF evaluation failed");return r.result.value;}};
}
(async()=>{
  const port=Number(process.env.DEVFERRY_JCEF_PORT),mode=process.env.DEVFERRY_TEST_MODE||"create",state=process.env.DEVFERRY_TEST_STATE;
  assert.ok(port>0&&state);
  const c=await connect(port),evaluate=c.eval;
  const has=text=>evaluate("document.body.innerText.includes("+JSON.stringify(text)+")");
  const visible=text=>wait(()=>has(text),text);
  const click=async label=>{await wait(()=>evaluate("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==="+JSON.stringify(label)+"&&!b.disabled)"),"button "+label);await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==="+JSON.stringify(label)+").click()");};
  const fill=async(label,value)=>evaluate(`(()=>{const label=${JSON.stringify(label)},value=${JSON.stringify(value)};const el=label==="消息"?document.querySelector("#message-input"): [...document.querySelectorAll("label")].find(l=>l.textContent.trim().startsWith(label))?.querySelector("input,select,textarea");if(!el)throw Error("missing field");const proto=el instanceof HTMLSelectElement?HTMLSelectElement.prototype:el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,"value").set.call(el,value);el.dispatchEvent(new Event(el instanceof HTMLSelectElement?"change":"input",{bubbles:true}));return el.value})()`);
  const model=protocol=>evaluate(`(()=>{const el=document.querySelector('select[aria-label="模型"]');const value=[...el.options].find(o=>o.textContent.includes(${JSON.stringify(protocol)})).value;Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('change',{bubbles:true}));return value})()`);
  const done=()=>wait(()=>evaluate("document.querySelector('.turn-status')?.innerText.includes('生成完成')"),"generation done");
  const requests=[];let slow=false;
  const server=createServer(async(req,res)=>{
    let raw="";for await(const data of req)raw+=data;requests.push({path:req.url,headers:req.headers,body:JSON.parse(raw)});
    res.writeHead(200,{"content-type":"text/event-stream"});
    if(req.url.endsWith("/messages")){
      res.write('event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":"IDEA fixture "}}\n\n');
      res.end('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"answer"}}\n\nevent: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
    }else{
      res.write('data: {"choices":[{"delta":{"content":"IDEA fixture "}}]}\n\n');
      if(!slow)setTimeout(()=>res.end('data: {"choices":[{"delta":{"content":"answer"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'),100);
    }
  });
  try{
    await wait(()=>evaluate("Boolean(document.querySelector('.app-shell'))"),"actual shared React UI");
    assert.ok(await evaluate("document.querySelector('meta[http-equiv=Content-Security-Policy]').content.includes(\"connect-src 'none'\")"));
    const listenPort=mode==="create"?0:JSON.parse(fs.readFileSync(state)).port;
    await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(listenPort,"127.0.0.1",resolve);});
    const url="http://127.0.0.1:"+server.address().port;
    if(mode==="create"){
      fs.writeFileSync(state,JSON.stringify({port:server.address().port}));
      await click("＋ 新建会话");
      await visible("从你的模型开始对话");
      await click("供应商设置");
      const provider=async(name,protocol)=>{
        await fill("供应商名称",name);await fill("协议",protocol);await fill("Base URL",url);await fill("Model ID","fixture");
        await fill("API Key","idea-synthetic-key");await click("保存供应商");await visible("供应商已保存");
        assert.equal(await evaluate("document.querySelector('input[type=password]').value"),"");
      };
      await provider("IDEA OpenAI","openai-chat");await click("测试连接");await visible("连接测试通过。");
      assert.equal(requests[0].headers.authorization,"Bearer idea-synthetic-key");
      await click("＋ 新增供应商");await provider("IDEA Anthropic","anthropic-messages");await click("返回聊天");
      await model("IDEA OpenAI");await click("添加选中代码");await visible("example.kt");
      assert.ok(await has("val example = 42"));await click("移除选中代码");
      await fill("消息","first IDEA question");await click("发送");await done();assert.equal(requests[1].body.messages[0].content,"first IDEA question");
      await click("添加选中代码");await visible("example.kt");await model("IDEA Anthropic");
      await fill("消息","selected IDEA question");await click("发送");await done();
      assert.ok(requests[2].body.messages.at(-1).content.includes("val example = 42"));assert.equal(requests[2].headers["x-api-key"],"idea-synthetic-key");
      slow=true;await model("IDEA OpenAI");await fill("消息","cancel IDEA");await click("发送");await wait(()=>requests.length>=4,"slow request");
      await click("停止生成");await visible("已停止");slow=false;await click("重新生成");await done();
      assert.equal(requests[4].body.messages.filter(m=>m.content==="cancel IDEA").length,1);
      console.log("PASS: actual IDEA JCEF React UI / native PasswordSafe / Node Core: both protocols, explicit selection/remove, cancel, regenerate");
    }else if(mode==="restore"){
      await visible("IDEA fixture answer");
      await click("供应商设置");await visible("密钥已配置");assert.equal(await evaluate("document.querySelector('input[type=password]').value"),"");
      await click("测试连接");await visible("连接测试通过。");console.log("PASS: IDEA restart restored chat and configured Key via PasswordSafe");
    }else{
      await visible("从你的模型开始对话");assert.equal(await has("IDEA fixture answer"),false);
      await click("供应商设置");await visible("密钥已配置");console.log("PASS: distinct IDEA project has empty history and shared user-level profiles");
    }
  }catch(e){
    console.error("IDEA fixture UI:",(await evaluate("document.body.innerText").catch(()=>"unavailable")).slice(0,1200));throw e;
  }finally{c.socket.close();server.closeAllConnections();if(server.listening)await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
