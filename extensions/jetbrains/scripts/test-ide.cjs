/** Drives only the synthetic DevFerry JCEF test page in an explicitly debug-enabled sandbox. */
const fs=require("node:fs");
const assert=require("node:assert/strict");
const {createServer}=require("node:http");
const {specialResponse,loopbackProxy}=require("../../../tests/release-fixture.cjs");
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
  const click=async label=>{const match="b=>(b.textContent.trim()==="+JSON.stringify(label)+"||b.getAttribute('aria-label')==="+JSON.stringify(label)+")&&!b.disabled";await wait(()=>evaluate("[...document.querySelectorAll('button')].some("+match+")"),"button "+label);await evaluate("[...document.querySelectorAll('button')].find("+match+").click()");};
  const fill=async(label,value)=>evaluate(`(()=>{const label=${JSON.stringify(label)},value=${JSON.stringify(value)};const el=label==="消息"?document.querySelector("#message-input"): [...document.querySelectorAll("label")].find(l=>l.textContent.trim().startsWith(label))?.querySelector("input,select,textarea");if(!el)throw Error("missing field");const proto=el instanceof HTMLSelectElement?HTMLSelectElement.prototype:el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,"value").set.call(el,value);el.dispatchEvent(new Event(el instanceof HTMLSelectElement?"change":"input",{bubbles:true}));return el.value})()`);
  const model=protocol=>evaluate(`(()=>{const el=document.querySelector('select[aria-label="模型"]');const value=[...el.options].find(o=>o.textContent.includes(${JSON.stringify(protocol)})).value;Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('change',{bubbles:true}));return value})()`);
  const done=()=>wait(()=>evaluate("document.querySelector('.turn-status')?.innerText.includes('生成完成')"),"generation done");
  const requests=[];let slow=false;
  const server=createServer(async(req,res)=>{
    let raw="";for await(const data of req)raw+=data;requests.push({path:req.url,headers:req.headers,body:JSON.parse(raw)});
    if(specialResponse(req,res,requests.at(-1).body))return;
    res.writeHead(200,{"content-type":"text/event-stream"});
    if(req.url.endsWith("/messages")){
      res.write('event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":"IDEA fixture "}}\n\n');
      res.end('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"answer"}}\n\nevent: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
    }else{
      res.write('data: {"choices":[{"delta":{"content":"IDEA fixture "}}]}\n\n');
      if(slow)setTimeout(()=>{if(!res.destroyed)res.end('data: {"choices":[{"delta":{"content":"P5 late canceled response"}}]}\n\n')},700);
      else setTimeout(()=>res.end('data: {"choices":[{"delta":{"content":"answer"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'),100);
    }
  });
  let proxy;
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
        await click("保存供应商");await visible("供应商已保存");
        assert.equal(await evaluate("document.querySelector('input[type=password]').value"),"");
      };
      await provider("IDEA OpenAI","openai-chat");await click("测试连接");await visible("连接测试通过。");
      assert.equal(requests[0].headers.authorization,undefined);
      await click("＋ 新增供应商");await provider("IDEA Anthropic","anthropic-messages");await click("返回聊天");
      await model("IDEA OpenAI");await click("添加选中代码");await visible("example.kt");
      assert.ok(await has("val example = 42"));
      // P6: actual native host rejects too-large input; draft and attached code remain.
      const tooLongLength=128*1024+1, beforeRejected=requests.length;
      // Construct locally in renderer, not as a 130 KiB CDP request/response.
      assert.equal(await evaluate(String.raw`(()=>{const el=document.querySelector("#message-input");const value=("x".repeat(63)+"\n").repeat(2048)+"x";Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,value);el.dispatchEvent(new Event("input",{bubbles:true}));return el.value.length})()`),tooLongLength);
      await click("发送");
      await visible("Host 拒绝了此次请求，未发送；原有内容已保留。");
      assert.equal(await evaluate("document.querySelector('#message-input').value.length"),tooLongLength);
      assert.ok(await has("val example = 42"));assert.equal(requests.length,beforeRejected);
      await click("移除选中代码");
      await fill("消息","first IDEA question");await click("发送");await done();assert.equal(requests[1].body.messages[0].content,"first IDEA question");
      await click("添加选中代码");await visible("example.kt");await model("IDEA Anthropic");
      await fill("消息","selected IDEA question");await click("发送");await done();
      assert.ok(requests[2].body.messages.at(-1).content.includes("val example = 42"));assert.equal(requests[2].headers["x-api-key"],undefined);
      slow=true;await model("IDEA OpenAI");await fill("消息","cancel IDEA");await click("发送");await wait(()=>requests.length>=4,"slow request");
      await click("停止生成");await visible("已停止");slow=false;await click("重新生成");await done();
      assert.equal(requests[4].body.messages.filter(m=>m.content==="cancel IDEA").length,1);
      if(process.env.DEVFERRY_RELEASE_MATRIX==="1"){
        for(const name of ["IDEA OpenAI","IDEA Anthropic"]){
          await model(name);await fill("消息","请用中文回答");await click("发送");await done();await visible("你好世界");
          assert.ok(requests.at(-1).body.messages.some(m=>m.content==="first IDEA question"));
          for(const [prompt,error] of [["P5 HTTP 401","认证失败"],["P5 HTTP 429","供应商限流"],["P5 断流","模型协议响应异常"]]){
            await fill("消息",prompt);await click("发送");await wait(()=>evaluate("document.querySelector('.turn-status')?.innerText.includes("+JSON.stringify(error)+")"),name+" "+prompt);
            assert.equal(await has("Synthetic provider error: never render this body"),false);
          }
        }
        proxy=await loopbackProxy(server.address().port);
        await click("供应商设置");await click("IDEA OpenAI");await fill("代理模式","explicit");await fill("HTTP 代理 URL",proxy.url);
        await click("保存供应商");await visible("供应商已保存");
        await click("测试连接");await visible("连接测试通过。");assert.ok(proxy.count()>0);
        await proxy.close();await click("返回聊天");await model("IDEA OpenAI");
        await fill("消息","proxy offline");await click("发送");await wait(()=>evaluate("document.querySelector('.turn-status')?.innerText.includes('网络连接失败')"),"proxy unavailable");
        assert.equal(await has("P5 late canceled response"),false);
        // Restore a working direct provider for the restart test.
        await click("供应商设置");await click("IDEA OpenAI");await fill("代理模式","direct");
        await click("保存供应商");await visible("供应商已保存");await click("返回聊天");
        await click("＋ 新建会话");await visible("从你的模型开始对话");
        await fill("消息","remove P5 session");await click("发送");await done();
        await click("删除当前会话");await click("确认删除");await visible("first IDEA question");await wait(async()=>!(await has("remove P5 session")),"deleted session absent");
        console.log("PASS: IDEA release matrix, both protocols Chinese/multi-turn, 401/429/EOF, explicit proxy & failure, session deletion");
      }
      await click("供应商设置");await click("＋ 新增供应商");
      await fill("供应商名称","IDEA HTTPS key");await fill("Base URL","https://example.test/v1");await fill("Model ID","fixture");
      await fill("API Key","idea-synthetic-key");await click("保存供应商");await visible("供应商已保存");
      assert.equal(await evaluate("document.querySelector('input[type=password]').value"),"");
      await click("返回聊天");
      console.log("PASS: actual IDEA JCEF React UI / Node Core: both protocols, explicit selection/remove, cancel, regenerate");
    }else if(mode==="restore"){
      await visible("IDEA fixture answer");
      await click("供应商设置");await click("IDEA HTTPS key");await visible("密钥已配置");assert.equal(await evaluate("document.querySelector('input[type=password]').value"),"");
      await click("IDEA OpenAI");await click("测试连接");await visible("连接测试通过。");console.log("PASS: IDEA restart restored chat, PasswordSafe status and a keyless HTTP connection");
    }else{
      await visible("从你的模型开始对话");assert.equal(await has("IDEA fixture answer"),false);
      await click("供应商设置");await click("IDEA HTTPS key");await visible("密钥已配置");console.log("PASS: distinct IDEA project has empty history and shared user-level profiles");
    }
  }catch(e){
    console.error("IDEA fixture UI:",(await evaluate("document.body.innerText").catch(()=>"unavailable")).slice(0,1200));throw e;
  }finally{if(proxy)await proxy.close();c.socket.close();server.closeAllConnections();if(server.listening)await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
