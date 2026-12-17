// Fixed program in a dedicated, short-lived VM. No published ports, shared
// terminal, persistent profile, or connection from a web page to the control socket.
export const DESKTOP_SCRIPT = String.raw`
import {chromium} from "playwright-core";
import http from "node:http";
import https from "node:https";
import {lookup} from "node:dns/promises";
let executablePath=process.env.OSIRUS_CHROMIUM_PATH;
let args=["--no-sandbox"];
if(!executablePath){
  const binary=(await import("@sparticuz/chromium")).default;
  executablePath=await binary.executablePath();
  args=binary.args;
}
const browser=await chromium.launch({executablePath,headless:true,args:[...args,"--host-resolver-rules=MAP * ~NOTFOUND","--disable-quic","--force-webrtc-ip-handling-policy=disable_non_proxied_udp"]});
browser.on("disconnected",()=>process.exit(0));
const context=await browser.newContext({viewport:{width:1024,height:640},serviceWorkers:"block",acceptDownloads:false});
const page=await context.newPage();
context.on("page",other=>void other.close().catch(()=>{}));
let manual=false, personal=false;
let busy=false;
const privateIP=/^(0\.|10\.|127\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.(0|88|168)\.|198\.(18|19|51)\.|203\.0\.113\.|22[4-9]\.|2[3-5]\d\.)/;
// Pin a public IPv4 address for each connection, including subresources and
// redirects. Chromium itself has DNS disabled. No form posts in observer mode.
async function forward(route){
  const req=route.request(), url=new URL(req.url());
  if(!["https:","http:"].includes(url.protocol)||url.port||url.username||url.password||(!manual&&!["GET","HEAD"].includes(req.method()))) throw Error();
  const {address}=await lookup(url.hostname,{family:4});
  if(privateIP.test(address))throw Error();
  const headers=await req.allHeaders();
  for(const name of Object.keys(headers))if(name.startsWith(":")||["host","connection","content-length","transfer-encoding","proxy-authorization","accept-encoding"].includes(name))delete headers[name];
  const body=req.postDataBuffer();
  if(body?.length>1024*1024)throw Error();
  const response=await new Promise((resolve,reject)=>{
    const client=url.protocol==="https:"?https:http;
    const out=client.request(url,{method:req.method(),headers,agent:false,family:4,lookup:(_host,_opts,cb)=>cb(null,address,4),signal:AbortSignal.timeout(12000)},res=>{
      const chunks=[];let size=0;
      res.on("data",chunk=>{if((size+=chunk.length)>8388608)res.destroy(new Error());else chunks.push(chunk)});
      res.on("error",reject);
      res.on("end",()=>{
        const result={};
        for(const [key,value] of Object.entries(res.headers))if(!["transfer-encoding","connection","content-length","upgrade","alt-svc"].includes(key))result[key]=Array.isArray(value)?value.join("\n"):value;
        resolve({headers:result,status:res.statusCode,body:Buffer.concat(chunks)});
      });
    });
    out.on("error",reject);out.end(body);
  });
  await route.fulfill(response);
}
await context.route("**/*",route=>forward(route).catch(()=>route.abort().catch(()=>{})));
await context.routeWebSocket("**/*",ws=>ws.close());
async function act(input){
  const a=input.action;
  if(a==="open")personal=true;
  if(a==="bot"&&(manual||personal))return {locked:true};
  if(a==="takeover"&&input.confirm===true)manual=true;
  if(a==="open"||a==="bot"){
    if(!/^https?:\/\//i.test(input.url))throw Error();
    const res=await page.goto(input.url,{waitUntil:"domcontentloaded",timeout:18000});
    if(!res||res.status()>=400)throw Error();
    if(a==="bot")return {text:(await page.locator("body").innerText({timeout:2000})).slice(0,6000)};
  }else if(a!=="frame"&&a!=="takeover"){
    if(!manual)throw Error();
    if(a==="click")await page.mouse.click(input.x,input.y);
    else if(a==="text")await page.keyboard.insertText(input.text);
    else if(a==="key")await page.keyboard.press(input.key);
    else if(a==="scroll")await page.mouse.wheel(0,input.delta);
    else if(a==="back")await page.goBack({waitUntil:"domcontentloaded",timeout:12000});
    else throw Error();
    await page.waitForTimeout(100);
  }
  const image=await page.screenshot({type:"jpeg",quality:60,timeout:4000});
  return {image:image.toString("base64"),url:page.url().slice(0,2048),manual};
}
http.createServer(async(req,res)=>{
  if(busy){res.writeHead(409);res.end();return}
  busy=true;
  try{
    let data="";
    for await(const part of req)data+=part;
    res.end(JSON.stringify(await act(JSON.parse(data))));
  }catch{res.writeHead(422);res.end()}finally{busy=false}
}).listen("desktop.sock");
`;
