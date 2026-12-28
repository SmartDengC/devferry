/** Local-only fault injection for the actual IDE acceptance tests. */
const {createServer}=require("node:http");
const {connect}=require("node:net");
function specialResponse(req,res,body){
  const last=body.messages.at(-1)?.content;
  if(last==="P5 HTTP 401"||last==="P5 HTTP 429"){
    res.writeHead(last.endsWith("401")?401:429);
    res.end("Synthetic provider error: never render this body");return true;
  }
  const anth=req.url.endsWith("/messages");
  if(last==="P5 断流"||last==="请用中文回答"){
    res.writeHead(200,{"content-type":"text/event-stream"});
    if(anth){
      res.write('event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":"你"}}\n\n');
      if(last==="请用中文回答")res.end('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"好世界"}}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
      else res.end();
    }else{
      res.write('data: {"choices":[{"delta":{"content":"你"}}]}\n\n');
      if(last==="请用中文回答")res.end('data: {"choices":[{"delta":{"content":"好世界"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');else res.end();
    }
    return true;
  }
  return false;
}
async function loopbackProxy(targetPort){
  const sockets=new Set();let count=0;
  const server=createServer((_req,res)=>{res.writeHead(405);res.end();});
  server.on("connect",(req,client,head)=>{
    if(req.url!=="127.0.0.1:"+targetPort){client.destroy();return;}
    count++;
    const upstream=connect(targetPort,"127.0.0.1",()=>{
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if(head.length)upstream.write(head);
      client.pipe(upstream);upstream.pipe(client);
    });
    sockets.add(client);sockets.add(upstream);
    client.on("error",()=>upstream.destroy());upstream.on("error",()=>client.destroy());
  });
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const url="http://127.0.0.1:"+server.address().port;
  let closed=false;
  return {url,count:()=>count,close:async()=>{if(closed)return;closed=true;for(const s of sockets)s.destroy();await new Promise(r=>server.close(r));}};
}
module.exports={specialResponse,loopbackProxy};
