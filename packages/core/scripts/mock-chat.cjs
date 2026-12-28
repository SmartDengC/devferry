const {createServer}=require("node:http");
const {once}=require("node:events");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {randomUUID}=require("node:crypto");
const {ChatController,validateProfile,buildMessages,finalizeHistory}=require("../dist/index.js");

async function demo(protocol) {
  const name=protocol==="openai-chat"?"openai":"anthropic";
  const fixture=readFileSync(join(__dirname,"../../../tests/fixtures",name,"chat.sse"));
  const server=createServer((req,res)=>{
    req.resume();
    req.on("end",()=>{
      res.writeHead(200,{"content-type":"text/event-stream"});
      res.end(fixture);
    });
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  try {
    const profile=validateProfile({id:"mock",name:"Mock",protocol,baseUrl:`http://127.0.0.1:${server.address().port}`,modelId:"demo"});
    const controller=new ChatController();
    const sessionId=randomUUID();let history=[];
    for(const prompt of ["你好","继续"]) {
      const messages=buildMessages(history,prompt);const events=[];const started=Date.now();
      process.stdout.write(`[${protocol}] ${prompt} → `);
      await controller.start({requestId:randomUUID(),sessionId,profile,messages,apiKey:"local-fixture"},event=>{
        events.push(event); if(event.type==="delta")process.stdout.write(event.text);
      });
      if(events.at(-1)?.type!=="done")throw Error("Mock chat did not complete");
      history=finalizeHistory(messages,events);
      console.log(` (${Date.now()-started} ms)`);
    }
  } finally { await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}); }
}
(async()=>{await demo("openai-chat");await demo("anthropic-messages");})().catch(()=>{console.error("Mock chat failed");process.exitCode=1;});
