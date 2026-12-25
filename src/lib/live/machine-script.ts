// The program on the cloud computer of one Osirus Live session. Fixed text:
// nothing a page, a model or a person wrote ever becomes part of it.
//
// Why not the bots' desktop program: that one observes, this one acts while
// a person watches. Three things a person's browser must do depend on how
// requests are carried, and were measured against the bots' way (2026-12-24):
//   - a redirect must load (there, every 30x ends on an error page),
//   - one site must not read another site's answers (there, it can),
//   - a form must be stoppable before it leaves, with the page left intact.
// So every request of every tab, frame and worker is taken from the browser's
// own debugging session, checked, sent to a pinned public address and handed
// back; the browser itself has no DNS and no proxy.
//
// What is reported about an element is read in an isolated world: a page can
// put any words on a button, but it cannot make this program read other words
// than the ones that are there.

export const LIVE_SCRIPT = String.raw`
import {chromium} from "playwright-core";
import {createHash} from "node:crypto";
import {lookup} from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import {promisify} from "node:util";
import zlib from "node:zlib";

const size=JSON.parse(process.env.OSIRUS_LIVE_SIZE||'{"width":1024,"height":640}');
const sleep=(ms)=>new Promise(done=>setTimeout(done,ms));
const within=(ms,work)=>{let timer;return Promise.race([work,new Promise((_,fail)=>{timer=setTimeout(()=>fail(Error("slow")),ms)})]).finally(()=>clearTimeout(timer))};
const hash=(value)=>createHash("sha256").update(value).digest("hex").slice(0,16);

let executablePath=process.env.OSIRUS_CHROMIUM_PATH;
let args=["--no-sandbox"];
if(!executablePath){
  const binary=(await import("@sparticuz/chromium")).default;
  executablePath=await binary.executablePath();
  // The packaged browser comes with the same-origin rule switched off.
  // People sign in here, so it is switched on again.
  const unsafe=["--disable-web-security","--allow-running-insecure-content","--single-process"];
  args=binary.args.filter(arg=>!unsafe.includes(arg));
}
const browser=await chromium.launch({executablePath,headless:true,args:[...args,
  "--no-proxy-server","--host-resolver-rules=MAP * ~NOTFOUND","--disable-quic",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  // Frames of other sites (payment, sign-in) are read through one session.
  "--disable-site-isolation-trials"]});
browser.on("disconnected",()=>process.exit(0));

// ---------------------------------------------------------------- network

const privateIP=/^(0\.|10\.|127\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.(0|88|168)\.|198\.(18|19|51)\.|203\.0\.113\.|22[4-9]\.|2[3-5]\d\.)/;
const MAX_BODY=12*1024*1024;
const unpack={br:promisify(zlib.brotliDecompress),gzip:promisify(zlib.gunzip),deflate:promisify(zlib.inflate)};
const agents={"http:":new http.Agent({keepAlive:true,maxSockets:16}),"https:":new https.Agent({keepAlive:true,maxSockets:16})};
const find=(host)=>lookup(host,{family:4});
const dial=(url,options,done)=>(url.protocol==="https:"?https:http).request(url,options,done);

// The checked address of a host is kept for a minute, and only this one is dialled.
const places=new Map();
async function place(name){
  const known=places.get(name);
  if(known&&known.until>Date.now())return known.address;
  const {address}=await find(name);
  if(privateIP.test(address))throw Error("address");
  if(places.size>500)places.clear();
  places.set(name,{address,until:Date.now()+60000});
  return address;
}

async function carry(request,again=true){
  const url=new URL(request.url);
  if(!["https:","http:"].includes(url.protocol)||url.port||url.username||url.password)throw Error("address");
  const address=await place(url.hostname);
  const headers={};
  for(const [name,value] of Object.entries(request.headers)){
    const key=name.toLowerCase();
    if(!key.startsWith(":")&&!["host","connection","content-length","transfer-encoding","proxy-authorization","accept-encoding"].includes(key))headers[key]=value;
  }
  headers["accept-encoding"]="br, gzip, deflate";
  const parts=(request.postDataEntries||[]).map(part=>Buffer.from(part.bytes||"","base64"));
  const body=parts.length?Buffer.concat(parts):request.postData?Buffer.from(request.postData):null;
  if(body&&body.length>1024*1024)throw Error("body");
  if(body)headers["content-length"]=String(body.length);
  const reading=["GET","HEAD"].includes(request.method);
  try{
    return await new Promise((done,fail)=>{
      const out=dial(url,{method:request.method,headers,agent:reading?agents[url.protocol]:false,family:4,
        lookup:(_host,options,back)=>options&&options.all?back(null,[{address,family:4}]):back(null,address,4),
        signal:AbortSignal.timeout(15000)},res=>{
        const chunks=[];let length=0;
        res.on("data",chunk=>{if((length+=chunk.length)>MAX_BODY)res.destroy(Error("size"));else chunks.push(chunk)});
        res.on("error",fail);
        res.on("end",async()=>{
          try{
            let data=Buffer.concat(chunks);
            const how=unpack[String(res.headers["content-encoding"]||"").toLowerCase()];
            if(how&&data.length)data=await how(data,{maxOutputLength:MAX_BODY});
            const headersOut=[];
            for(let i=0;i<res.rawHeaders.length;i+=2){
              const name=res.rawHeaders[i];
              if(!["transfer-encoding","connection","content-length","content-encoding","upgrade","alt-svc","keep-alive"].includes(name.toLowerCase()))headersOut.push({name,value:res.rawHeaders[i+1]});
            }
            done({status:res.statusCode,headers:headersOut,body:data});
          }catch(error){fail(error)}
        });
      });
      out.on("error",error=>{error.stale=out.reusedSocket;fail(error)});
      out.end(body||undefined);
    });
  }catch(error){
    // A kept connection the site had closed meanwhile: ask once more.
    if(reading&&again&&error.stale)return carry(request,false);
    throw error;
  }
}

// Files a site lets a browser keep. The browser's own store never sees them,
// and the next page of the same site needs the same ones.
const kept=new Map();let keptBytes=0;
const KEEP_TYPES=["Script","Stylesheet","Image","Font"];
function keepable(event,answer){
  if(event.request.method!=="GET"||answer.status!==200||!KEEP_TYPES.includes(event.resourceType)||answer.body.length>2*1024*1024)return 0;
  const get=(name)=>answer.headers.filter(h=>h.name.toLowerCase()===name).map(h=>h.value).join(",").toLowerCase();
  if(get("set-cookie")||/no-store|no-cache|private/.test(get("cache-control"))||/\*|cookie/.test(get("vary")))return 0;
  return Math.min(Number((get("cache-control").match(/max-age=(\d+)/)||[])[1]||0),3600)*1000;
}

const running=new Map();let lastDone=0;
const COUNTS=["Document","Script","Stylesheet","XHR","Fetch","Image","Font"];

const root=await browser.newBrowserCDPSession();
root.on("Fetch.requestPaused",(event)=>void answer(event).catch(()=>{}));
async function answer(event){
  const {requestId,request}=event;
  if(/^(data|blob|about):/i.test(request.url))return root.send("Fetch.continueRequest",{requestId});
  // Films and sound: nobody could follow them in still pictures.
  if(event.resourceType==="Media")return root.send("Fetch.failRequest",{requestId,errorReason:"Aborted"});
  if(COUNTS.includes(event.resourceType))running.set(requestId,performance.now());
  try{
    const hold=holds(event);
    if(hold){
      if(event.resourceType==="Document"&&hold!=="quiet")opening.clear();
      return await root.send("Fetch.failRequest",{requestId,errorReason:"Aborted"});
    }
    const key=(request.headers.Origin||request.headers.origin||"")+" "+request.url;
    let found=kept.get(key);
    if(found&&found.until<Date.now()){kept.delete(key);keptBytes-=found.body.length;found=undefined}
    const got=found||await carry(request);
    const age=found?0:keepable(event,got);
    if(age&&!kept.has(key)){
      for(const [old,file] of kept){if(keptBytes+got.body.length<=64*1024*1024)break;kept.delete(old);keptBytes-=file.body.length}
      kept.set(key,{...got,until:Date.now()+age});keptBytes+=got.body.length;
    }
    await root.send("Fetch.fulfillRequest",{requestId,responseCode:got.status,responseHeaders:got.headers,body:got.body.toString("base64")});
    if(event.resourceType==="Document"&&[204,205].includes(got.status))opening.clear();
  }catch{
    await root.send("Fetch.failRequest",{requestId,errorReason:"Failed"}).catch(()=>{});
  }finally{
    if(running.delete(requestId))lastDone=performance.now();
  }
}
await root.send("Fetch.enable",{patterns:[{urlPattern:"*"}]});

// -------------------------------------------------- what Osirus may set off

// The person's own clicks are never held. While Osirus holds the controls,
// no form leaves the page unless the server allowed exactly this action; and
// while one of its clicks takes effect, neither does a change or deletion,
// nor a request to the same site that carries what was typed on this page.
//
// A frame inside the page that posts a form of its own, with no click of
// Osirus in effect or after the page has changed, is the page's doing (a
// search engine's results do it on every load; measured on a real machine,
// 2026-12-25). It is stopped like every form, but there is nothing in it for
// the person to decide, so it is not reported as held. A frame nobody has
// seen being put into a page counts as the page itself.
const fresh=(by,allow=false,accept=[])=>({by,allow,accept,watch:false,landed:false,sent:false,held:null,asked:null});
const inner=new Set();
let turn=fresh("osirus");
const plain=(value)=>String(value||"").toLowerCase().replace(/[^\p{L}\p{N}]+/gu,"");
const site=(host)=>host.split(".").slice(-2).join(".");
const decoded=(value)=>{try{return decodeURIComponent(value.replace(/\+/g," "))}catch{return value}};
function carriesTyped(request){
  const parts=(request.postDataEntries||[]).map(part=>Buffer.from(part.bytes||"","base64").toString("utf8")).join("")||request.postData||"";
  if(!parts)return false;
  const body=plain(parts)+" "+plain(decoded(parts)),shown=plain(decoded(page.url()));
  return typedIn(page).some(line=>body.includes(line)&&!shown.includes(line));
}
function holds(event){
  const {method,url}=event.request;
  if(["GET","HEAD","OPTIONS"].includes(method))return false;
  turn.sent=true;
  if(turn.by!=="osirus"||turn.allow)return false;
  let kind=null;
  if(event.resourceType==="Document"){
    if(inner.has(event.frameId)&&(!turn.watch||turn.landed))return "quiet";
    kind="form";
  }
  else if(turn.watch&&["PUT","PATCH","DELETE"].includes(method))kind="change";
  else if(turn.watch&&site(new URL(url).hostname)===site(host(page.url()))&&carriesTyped(event.request))kind="data";
  if(!kind)return false;
  turn.held??={kind,host:new URL(url).hostname};
  return true;
}
const host=(url)=>{try{return new URL(url).hostname}catch{return ""}};

// ------------------------------------------------------------------- tabs

const context=await browser.newContext({viewport:size,serviceWorkers:"block",acceptDownloads:false,locale:"de-DE",timezoneId:"Europe/Berlin"});
const tabs=[];let page=null;
const opening=new Set(),typed=new WeakMap(),sessions=new WeakMap();
let acting=true;
const notes=[];
const typedIn=(tab)=>{if(!typed.has(tab))typed.set(tab,[]);return typed.get(tab)};
const TOUCHED="globalThis.osirusTouched??=new WeakSet();window.addEventListener('input',event=>{osirusTouched.add(event.composedPath()[0])},true)";
function session(tab){
  if(!sessions.has(tab))sessions.set(tab,(async()=>{
    const line=await context.newCDPSession(tab);
    line.on("Page.frameAttached",event=>{if(event.parentFrameId){if(inner.size>4000)inner.clear();inner.add(event.frameId)}});
    line.on("Page.frameDetached",event=>{if(event.reason!=="swap")inner.delete(event.frameId)});
    await line.send("Page.enable");
    await line.send("DOM.enable");
    await line.send("Page.addScriptToEvaluateOnNewDocument",{worldName:"osirus",runImmediately:true,source:TOUCHED});
    return line;
  })());
  return sessions.get(tab);
}
function adopt(tab){
  // A window that opens while nobody does anything is an advertisement.
  if(!acting&&tabs.length)return void tab.close().catch(()=>{});
  tabs.push(tab);page=tab;opening.add(tab);
  const main=(request)=>request.isNavigationRequest()&&request.frame()===tab.mainFrame();
  tab.on("request",request=>{try{if(main(request))opening.add(tab)}catch{}});
  tab.on("requestfailed",request=>{try{if(main(request))opening.delete(tab)}catch{}});
  tab.on("domcontentloaded",()=>{opening.delete(tab);typed.set(tab,[]);turn.landed=true});
  tab.on("download",download=>{opening.delete(tab);notes.push("download");void download.cancel().catch(()=>{})});
  tab.on("crash",()=>void tab.close().catch(()=>{}));
  tab.on("dialog",dialog=>{
    const kind=dialog.type(),message=String(dialog.message()||"").slice(0,300);
    if(kind==="beforeunload")return void dialog.accept().catch(()=>{});
    if(kind==="alert"){if(message)notes.push("says: "+message);return void dialog.accept().catch(()=>{})}
    // Only a question that was shown before is answered with yes.
    if(turn.accept.includes(message||"?"))return void dialog.accept().catch(()=>{});
    turn.asked??=message||"?";
    void dialog.dismiss().catch(()=>{});
  });
  tab.on("close",()=>{
    const at=tabs.indexOf(tab);
    if(at>=0)tabs.splice(at,1);
    opening.delete(tab);
    if(page===tab)page=tabs[tabs.length-1]||null;
  });
  void tab.waitForLoadState("domcontentloaded",{timeout:12000}).catch(()=>{}).finally(()=>opening.delete(tab));
  void session(tab).catch(()=>{});
  if(tabs.length>5)void tabs[0].close().catch(()=>{});
}
context.on("page",adopt);
await context.newPage();
await session(page);

// ------------------------------------------------------------ what is shown

// Runs inside the page, in the isolated world. Everything that a page can
// shadow with a field's name (form.action, form.parentElement) is read
// through the prototype.
const LIB="("+String(function(){
  const getter=(proto,name)=>{const read=Object.getOwnPropertyDescriptor(proto,name).get;return e=>read.call(e)};
  const attr=(e,name)=>Element.prototype.getAttribute.call(e,name)??"";
  const has=(e,name)=>Element.prototype.hasAttribute.call(e,name);
  const is=(e,query)=>Element.prototype.matches.call(e,query);
  const box=(e)=>Element.prototype.getBoundingClientRect.call(e);
  const parentOf=getter(Node.prototype,"parentElement"),textOf=getter(Node.prototype,"textContent"),local=getter(Element.prototype,"localName");
  const fieldsOf=getter(HTMLFormElement.prototype,"elements"),shownText=getter(HTMLElement.prototype,"innerText");
  const rootOf=(e)=>Node.prototype.getRootNode.call(e);
  const up=(e)=>parentOf(e)||rootOf(e).host||null;
  const clean=(value,max)=>String(value??"").replace(/\s+/g," ").trim().slice(0,max);
  const seen=(e,max)=>clean(e instanceof HTMLElement?shownText(e):textOf(e),max);
  const W=innerWidth,H=innerHeight;
  const STRICT="a[href],button,input,select,textarea,summary,label,option,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[contenteditable=''],[contenteditable=true],[contenteditable=plaintext-only]";
  const LOOSE="[onclick],[tabindex]:not([tabindex='-1'])";
  const once=(work)=>{const known=new Map();return e=>{if(!known.has(e))known.set(e,work(e));return known.get(e)}};
  const size=once(e=>textOf(e).length);
  const short=(e)=>size(e)<=200;
  const acts=(e)=>is(e,STRICT)||(is(e,LOOSE)&&short(e));
  const nearest=once(e=>acts(e)?e:up(e)?nearest(up(e)):null);
  const shows=(e)=>{const r=box(e);return r.width>1&&r.height>1&&getComputedStyle(e).visibility!=="hidden"};
  // The element a click on this node reaches. A label stands for its field,
  // unless the field itself is drawn away and only the label can be seen.
  const climb=(node)=>{
    const first=node.nodeType===1?node:up(node);
    if(!first)return null;
    const found=nearest(first);
    if(found)return local(found)==="label"&&found.control&&shows(found.control)?found.control:found;
    let last=null;
    for(let e=first;e&&short(e);e=up(e))if(getComputedStyle(e).cursor==="pointer")last=e;
    return last;
  };
  const typeable=(e)=>{
    const tag=local(e);
    if(tag==="textarea")return true;
    if(tag==="input")return !["button","submit","reset","image","checkbox","radio","file","range","color","hidden"].includes(e.type);
    return e.isContentEditable===true||["textbox","searchbox"].includes(attr(e,"role"));
  };
  const caption=(e)=>clean([...(e.labels??[])].map(label=>textOf(label)).join(" "),120);
  const named=(e)=>{
    const by=attr(e,"aria-labelledby").split(/\s+/).filter(Boolean).map(id=>rootOf(e).getElementById?.(id)).filter(Boolean).map(textOf).join(" ");
    return clean(by||attr(e,"aria-label")||caption(e),120);
  };
  const secret=(e)=>{
    if(!typeable(e))return null;
    const words=[attr(e,"name"),attr(e,"id"),attr(e,"autocomplete"),attr(e,"placeholder"),named(e)].join(" ").toLowerCase();
    if(e.type==="password"||/passwor[dt]|kennwort|passphrase|passcode/.test(words))return "password";
    if(/one-time-code|einmal-?(code|passwort|kennwort)|\b(otp|2fa|mfa|tan|pin)\b|(bestätigungs|sicherheits|verifizierungs|prüf)-?code|(verification|security|authenti\w*)[ _-]?code/.test(words))return "code";
    if(/\bcc-(number|csc|exp)|(karten|konto)nummer|card[ _-]?(number|no\b)|\b(cvc|cvv|csc|iban)\b|prüfziffer/.test(words))return "card";
    return null;
  };
  const valueOf=(e)=>{
    const tag=local(e);
    if(tag==="select")return clean([...e.selectedOptions].map(option=>option.label).join(", "),120);
    if(tag==="input"&&(e.type==="checkbox"||e.type==="radio"))return e.checked?"ja":"";
    if(tag==="input"||tag==="textarea")return clean(e.value,200);
    return e.isContentEditable?seen(e,200):"";
  };
  const touched=globalThis.osirusTouched??new WeakSet();
  const field=(e)=>{
    const value=valueOf(e),hidden=secret(e);
    return {label:clean(named(e)||attr(e,"placeholder")||attr(e,"name")||attr(e,"id"),80),value:hidden?"":value,secret:hidden,filled:Boolean(value),typed:Boolean(value)&&touched.has(e)};
  };
  const isField=(e)=>typeable(e)||local(e)==="select"||(local(e)==="input"&&["checkbox","radio"].includes(e.type));
  const search=(e)=>["input","textarea"].includes(local(e))&&(e.type==="search"||attr(e,"role")==="searchbox"||/^(q|s|query|search|suche|suchbegriff|suchwort|keywords?|term|searchterm)$/i.test(attr(e,"name"))||/^such|^search|^finde|^wonach/i.test(attr(e,"placeholder")||named(e)));
  const formOf=(e)=>{
    if("form" in e&&e.form instanceof HTMLFormElement)return e.form;
    for(let at=e;at;at=up(at))if(local(at)==="form")return at;
    return null;
  };
  const resolve=(value)=>{try{return new URL(value||location.href,document.baseURI)}catch{return null}};
  const formFacts=(form,button)=>{
    const list=[...fieldsOf(form)].filter(e=>isField(e)&&shows(e));
    const to=resolve(attr(button,"formaction")||attr(form,"action"));
    const method=(attr(button,"formmethod")||attr(form,"method")).toLowerCase();
    return {
      method:["get","post","dialog"].includes(method)?method:"",
      to:to?clean(to.host+to.pathname,200):"",
      search:attr(form,"role")==="search"||list.some(search),
      inputs:list.filter(typeable).length,
      fields:list.map(field).filter(f=>f.filled).slice(0,14),
      asksSecret:list.some(e=>secret(e)==="password"),
    };
  };
  // Fields outside every form: a chat box, a page that sends with a script.
  const looseFacts=()=>{
    const list=[...document.querySelectorAll("input,textarea,select,[contenteditable='']:not(body),[contenteditable=true]:not(body)")].slice(0,400).filter(e=>!formOf(e)&&isField(e)&&shows(e));
    return {method:"none",to:clean(location.host,200),search:list.length===1&&list.some(search),inputs:list.filter(typeable).length,
      fields:list.map(field).filter(f=>f.typed||(f.filled&&f.secret===null)).slice(0,14),asksSecret:list.some(e=>secret(e)==="password")};
  };
  // Only a banner over the page counts, not a word in the footer.
  const banner=once(e=>size(e)<=12000&&(["fixed","sticky"].includes(getComputedStyle(e).position)||["dialog","alertdialog"].includes(attr(e,"role"))||/cookie|consent|gdpr|dsgvo|\bcmp\b/i.test(attr(e,"id")+" "+attr(e,"class")))&&/cookie/i.test(textOf(e)));
  const cookieBanner=(e)=>{
    for(let at=up(e),i=0;at&&i<14&&size(at)<=12000;i++,at=up(at))if(banner(at))return true;
    return /^consent\./.test(location.hostname);
  };
  const around=once(e=>seen(e,300));
  // What stands beside it: "Löschen" in which row, "Kaufen" of what.
  const beside=(e,known)=>{
    for(let at=up(e),i=0;at&&i<6;i++,at=up(at)){
      if(size(at)>4000)return "";
      const text=around(at);
      if(text.length>known.length+4)return clean(text.replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g,""),110);
    }
    return "";
  };
  const facts=(e)=>{
    const tag=local(e),type=tag==="input"||tag==="button"?clean(e.type,20):"";
    const box=tag==="label"&&e.control?e.control:e;
    const press=tag==="input"&&["submit","button","reset","image"].includes(type);
    const text=press?clean(e.value||(type==="submit"?"Absenden":""),160):["input","select","textarea"].includes(tag)?"":seen(e,160);
    const picture=text||tag==="input"?"":clean([...e.querySelectorAll("img[alt],svg title,[aria-label]")].map(part=>attr(part,"alt")||attr(part,"aria-label")||textOf(part)).join(" "),120);
    const label=named(e)||clean(attr(e,"placeholder")||attr(e,"title")||attr(e,"alt")||picture||(isField(e)?attr(e,"name"):""),120);
    const form=formOf(e);
    const link=tag==="a"?e.href:"";
    const web=/^https?:/i.test(link)?resolve(link):null;
    const jump=web&&web.href.split("#")[0]===location.href.split("#")[0];
    const editable=typeable(e);
    const hidden=secret(e);
    return {
      tag,type,role:clean(attr(e,"role").split(" ")[0],20).toLowerCase(),text,label:label===text?"":label,
      near:beside(e,text||label),
      href:web&&!jump?clean(web.href,500):"",
      // A link that is no plain way to another page.
      scripted:tag==="a"&&(!web||Boolean(jump)||has(e,"onclick")||["data-method","data-confirm","data-remote","data-action"].some(name=>has(e,name))),
      submits:Boolean(form)&&((tag==="button"&&type==="submit")||(tag==="input"&&["submit","image"].includes(type))),
      editable,multiline:tag==="textarea"||e.isContentEditable===true,secret:hidden,
      value:hidden?"":isField(e)?valueOf(e).slice(0,100):"",filled:isField(e)&&Boolean(valueOf(e)),
      upload:tag==="input"&&type==="file",
      cookie:cookieBanner(e),
      off:Boolean(e.disabled)||attr(e,"aria-disabled")==="true",
      on:box.checked===true||["true","mixed"].includes(attr(e,"aria-checked"))||attr(e,"aria-selected")==="true"||attr(e,"aria-pressed")==="true",
      opens:has(e,"aria-expanded")||!["","false"].includes(attr(e,"aria-haspopup"))||tag==="summary",
      options:tag==="select"?[...e.options].slice(0,40).map(option=>clean(option.label,60)):[],
    };
  };
  const full=(e)=>{
    const form=formOf(e);
    return {...facts(e),form:form?formFacts(form,e):looseFacts(),own:Boolean(form),site:clean(location.host,120)};
  };
  const active=()=>{
    let e=document.activeElement;
    while(e?.shadowRoot?.activeElement)e=e.shadowRoot.activeElement;
    return e&&e!==document.body&&e!==document.documentElement?e:null;
  };
  const mask=(on)=>{
    const done=globalThis.osirusMasked??=new Map();
    if(!on){for(const [e,before] of done)e.style?.setProperty("-webkit-text-security",before);done.clear();return}
    for(const e of document.querySelectorAll("input"))if(secret(e)&&e.type!=="password"&&e.value&&!done.has(e)){
      done.set(e,e.style.getPropertyValue("-webkit-text-security"));
      e.style.setProperty("-webkit-text-security","disc","important");
    }
  };
  const survey=(most)=>{
    const roots=[document];let nodes=0;
    for(let i=0;i<roots.length;i++)for(const e of roots[i].querySelectorAll("*")){if(++nodes>20000)break;if(e.shadowRoot)roots.push(e.shadowRoot)}
    const inside=(r)=>r.width>=4&&r.height>=4&&r.right>2&&r.bottom>2&&r.left<W-2&&r.top<H-2;
    const list=new Map();
    const add=(e)=>{
      if(list.size>=most*2)return;
      const target=local(e)==="label"&&e.control&&shows(e.control)?null:e;
      if(!target||list.has(target))return;
      const r=box(target);
      if(!inside(r))return;
      const style=getComputedStyle(target);
      if(style.visibility==="hidden"||Number(style.opacity)<0.05&&!["checkbox","radio","file"].includes(target.type))return;
      const left=Math.max(r.left,0),right=Math.min(r.right,W),top=Math.max(r.top,0),bottom=Math.min(r.bottom,H);
      // A point where a click really reaches it: the middle, or beside what lies on it.
      for(const [fx,fy] of [[.5,.5],[.2,.5],[.8,.5],[.5,.2],[.5,.8]]){
        const x=left+(right-left)*fx,y=top+(bottom-top)*fy;
        const hit=rootOf(target).elementFromPoint?.(x,y);
        if(hit&&climb(hit)===target){list.set(target,{x:Math.round(x),y:Math.round(y),left:Math.round(left),top:Math.round(top),w:Math.round(right-left),h:Math.round(bottom-top)});return}
      }
    };
    for(const root of roots)for(const e of root.querySelectorAll(STRICT+","+LOOSE))if(is(e,STRICT)||short(e))add(e);
    let looked=0;
    for(const root of roots)for(const e of root.querySelectorAll("div,span,li,td,img,svg,p,i,figure,article,h2,h3")){
      if(++looked>5000)break;
      if(!inside(box(e))||!short(e)||getComputedStyle(e).cursor!=="pointer")continue;
      const above=up(e);
      if(above&&getComputedStyle(above).cursor==="pointer"&&short(above))continue;
      if(climb(e)===e)add(e);
    }
    const forms=[],known=new Map(),elements=[];
    const formAt=(e)=>{
      const form=formOf(e),key=form??document;
      const own=attr(e,"formaction")||attr(e,"formmethod");
      if(!own&&known.has(key))return known.get(key);
      forms.push(form?formFacts(form,e):looseFacts());
      if(!own)known.set(key,forms.length-1);
      return forms.length-1;
    };
    for(const [e,at] of list){if(elements.length>=most)break;elements.push({...facts(e),...at,form:formAt(e),own:Boolean(formOf(e)),site:clean(location.host,120)})}
    // The words on the screen, without those already named above.
    let words="",line=-99,visited=0;
    const walk=document.createTreeWalker(document.body??document.documentElement,NodeFilter.SHOW_TEXT);
    const range=document.createRange();
    while(words.length<2600&&++visited<6000&&walk.nextNode()){
      const node=walk.currentNode,value=clean(node.nodeValue,400);
      if(!value)continue;
      const at=node.parentElement;
      if(!at||["script","style","noscript","template"].includes(local(at)))continue;
      range.selectNodeContents(node);
      const r=range.getBoundingClientRect();
      if(!inside(r)||getComputedStyle(at).visibility==="hidden"||climb(at))continue;
      words+=(Math.abs(r.top-line)>8?"\n":" ")+value;line=r.top;
    }
    const at=active();
    return {
      elements,forms,words:words.trim().slice(0,2600),
      top:Math.round(scrollY),more:Math.max(0,Math.round((document.scrollingElement?.scrollHeight??0)-H-scrollY)),
      frameActive:Boolean(at&&local(at)==="iframe"),
      focus:at&&local(at)!=="iframe"&&(isField(at)||acts(at))?full(at):null,
    };
  };
  const moving=()=>document.getAnimations().some(run=>{const t=run.effect?.getComputedTiming();return run.playState==="running"&&t&&t.iterations!==Infinity&&t.endTime-(run.currentTime??0)<700&&t.endTime-(run.currentTime??0)>16});
  const choose=(e,wanted)=>{
    const target=climb(e);
    if(!target||local(target)!=="select")return false;
    const key=(v)=>clean(v,200).toLowerCase();
    const list=[...target.options];
    const found=list.find(o=>key(o.label)===key(wanted)||key(o.value)===key(wanted))??list.find(o=>key(o.label).includes(key(wanted)));
    if(!found||found.disabled)return false;
    target.focus();found.selected=true;touched.add(target);
    target.dispatchEvent(new Event("input",{bubbles:true}));
    target.dispatchEvent(new Event("change",{bubbles:true}));
    return true;
  };
  return {survey,mask,moving,choose,one:(node)=>{const e=climb(node)??(node.nodeType===1?node:up(node));return e?{...full(e),acts:Boolean(climb(node))}:null},focus:()=>{const e=active();return e?(local(e)==="iframe"?{frame:true}:full(e)):null},
    clear:()=>{const e=active();if(!e||!typeable(e))return false;if(e.select){e.select();return true}if(!seen(e,1))return true;return false}};
})+")()";

const world=async(line,frameId)=>(await line.send("Page.createIsolatedWorld",{frameId,worldName:"osirus"})).executionContextId;
async function inside(line,frameId,call,args=[]){
  const answer=await line.send("Runtime.callFunctionOn",{executionContextId:await world(line,frameId),functionDeclaration:"function(...args){return "+LIB+"."+call+"(...args)}",arguments:args.map(value=>({value})),returnByValue:true});
  if(answer.exceptionDetails)throw Error("page");
  return answer.result.value;
}
async function framesOf(line){
  const {frameTree}=await line.send("Page.getFrameTree");
  const list=[];
  const walk=(node)=>{for(const child of node.childFrames||[]){if(list.length<12)list.push(child.frame.id);walk(child)}};
  walk(frameTree);
  return {main:frameTree.frame.id,children:list};
}
async function areaOf(line,frameId){
  const {backendNodeId}=await line.send("DOM.getFrameOwner",{frameId});
  const {model}=await line.send("DOM.getBoxModel",{backendNodeId});
  const [x,y,x2,,,y3]=model.content;
  const area={x,y,right:x2,bottom:y3};
  return x2-x>=40&&y3-y>=20&&x<size.width&&y<size.height&&x2>0&&y3>0?area:null;
}
const address=(value)=>String(value||"").split("#")[0].slice(0,2048);
// Three things make an approval exact. mark: which element of which page.
// spot: beside what it stands. load: the values that would go with it.
const still=(value)=>value.replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g,"");
function marks(facts){
  return {
    mark:hash(JSON.stringify([address(page.url()),facts.site,facts.tag,facts.type,facts.role,still(facts.text),still(facts.label),facts.href,facts.form.method,facts.form.to])),
    spot:hash(facts.near),
    load:hash(JSON.stringify(facts.form.fields.map(f=>[f.label,f.secret?"":f.value,f.filled]))),
  };
}
async function under(x,y){
  const line=await session(page);
  const hit=await line.send("DOM.getNodeForLocation",{x:Math.round(x),y:Math.round(y),includeUserAgentShadowDOM:false,ignorePointerEventsNone:false}).catch(()=>null);
  if(!hit)return null;
  const {object}=await line.send("DOM.resolveNode",{backendNodeId:hit.backendNodeId,executionContextId:await world(line,hit.frameId)});
  return {line,objectId:object.objectId};
}
async function describe(x,y){
  const at=await under(x,y);
  if(!at)return null;
  const answer=await at.line.send("Runtime.callFunctionOn",{objectId:at.objectId,functionDeclaration:"function(){return "+LIB+".one(this)}",returnByValue:true});
  const facts=answer.result?.value;
  return facts?{...facts,...marks(facts)}:null;
}
async function focused(){
  const line=await session(page);
  const {main,children}=await framesOf(line);
  const top=await inside(line,main,"focus").catch(()=>null);
  if(top&&!top.frame)return {...top,...marks(top)};
  if(top)for(const id of children){
    const facts=await inside(line,id,"focus").catch(()=>null);
    if(facts&&!facts.frame)return {...facts,...marks(facts)};
  }
  return null;
}
async function read(){
  const line=await session(page);
  const {main,children}=await framesOf(line);
  const parts=await Promise.all([[main,{x:0,y:0,right:size.width,bottom:size.height}],...children.map(id=>[id,null])].map(async([id,known])=>{
    try{
      const area=known||await areaOf(line,id);
      return area?{area,main:id===main,...await within(2500,inside(line,id,"survey",[known?90:30]))}:null;
    }catch{return null}
  }));
  const top=parts[0];
  const elements=[],forms=[];
  for(const part of parts){
    if(!part)continue;
    const first=forms.length;
    forms.push(...part.forms);
    for(const e of part.elements){
      const x=Math.round(e.x+part.area.x),y=Math.round(e.y+part.area.y);
      if(x<0||y<0||x>=size.width||y>=size.height||x>part.area.right||y>part.area.bottom)continue;
      const whole={...e,x,y,left:Math.round(e.left+part.area.x),top:Math.round(e.top+part.area.y),form:part.forms[e.form]};
      elements.push({...whole,form:first+e.form,...marks(whole)});
    }
  }
  elements.sort((a,b)=>Math.round(a.y/14)-Math.round(b.y/14)||a.x-b.x);
  const inner=parts.slice(1).find(part=>part?.focus);
  const focus=top?.focus||(top?.frameActive&&inner?inner.focus:null);
  return {
    elements:elements.slice(0,90).map((e,i)=>({n:i+1,...e})),forms,
    words:parts.filter(Boolean).map(part=>part.words).filter(Boolean).join("\n").slice(0,3000),
    top:top?.top||0,more:top?.more||0,
    focus:focus?{...focus,...marks(focus)}:null,
  };
}
async function picture(){
  for(let i=0;i<3;i++){
    try{
      const line=await session(page);
      return (await within(4000,line.send("Page.captureScreenshot",{format:"jpeg",quality:58,optimizeForSpeed:true}))).data;
    }catch{await sleep(120)}
  }
  return (await page.screenshot({type:"jpeg",quality:58,timeout:4000})).toString("base64");
}

// ------------------------------------------------------------------ acting

// Every command carries the number of the person's last word. word: the one
// in force; heard: the newest that has arrived and still waits its turn.
let word=0,heard=0,shot=0;

// Until the page has answered: a page that began to open is waited for, then
// the requests that matter, then a short movement. Never longer than needed,
// and not at all once the person has said something new.
async function settle(limit,least=50){
  const start=performance.now();
  await sleep(least);
  // What the person approved may take a moment to leave the page.
  while(turn.allow&&!turn.sent&&!turn.asked&&page&&!opening.has(page)&&performance.now()-start<1500&&heard<=word)await sleep(16);
  while(page&&opening.has(page)&&performance.now()-start<13000&&heard<=word)await sleep(16);
  const from=performance.now();
  while(performance.now()-from<limit&&heard<=word){
    const now=performance.now();
    if(page&&opening.has(page)){if(now-start>13000)break;await sleep(16);continue}
    if(now-lastDone>=80&&![...running.values()].some(at=>now-at<2000))break;
    await sleep(16);
  }
  for(let i=0;i<14&&page&&heard<=word;i++){
    const line=await session(page).catch(()=>null);
    if(!line)break;
    const {main}=await framesOf(line).catch(()=>({main:null}));
    if(!main||!await within(600,inside(line,main,"moving")).catch(()=>false))break;
    await sleep(40);
  }
}
// With load: an approved action, and nothing about it may have changed.
const same=(expect,facts)=>Boolean(facts)&&facts.mark===expect.mark&&facts.spot===expect.spot&&(!expect.load||facts.load===expect.load);
// The element is where it was, or the page moved it and it is still the only one like it.
async function aim(input){
  await page.mouse.move(input.x,input.y,{steps:2});
  await sleep(24);
  const {expect}=input;
  if(!expect)return {x:input.x,y:input.y};
  if(address(page.url())!==address(expect.url))return null;
  const here=await describe(input.x,input.y);
  if(same(expect,here))return {x:input.x,y:input.y};
  const alike=(await read()).elements.filter(e=>same(expect,e));
  if(alike.length===1){
    await page.mouse.move(alike[0].x,alike[0].y,{steps:2});
    await sleep(24);
    if(same(expect,await describe(alike[0].x,alike[0].y)))return {x:alike[0].x,y:alike[0].y};
  }
  return !expect.load&&here&&here.mark===expect.mark?{x:input.x,y:input.y}:null;
}
const lines=(text)=>text.split(/\n+/).map(plain).filter(line=>line.length>=4);
async function write(text){
  typedIn(page).push(...lines(text));
  // The last letter as a real key: lists of suggestions wait for one.
  const letters=[...text],last=letters[letters.length-1];
  if(letters.length>1&&/^[\p{L}\p{N}]$/u.test(last)){await page.keyboard.insertText(letters.slice(0,-1).join(""));await page.keyboard.type(last)}
  else await page.keyboard.insertText(text);
}
const acts={
  async look(input){await settle(input.calm||0,0)},
  async open(input){
    if(!/^https?:\/\//i.test(input.url))return "failed";
    // A page that sends a form while it still loads never finishes loading
    // for the browser: what was held ends the wait, not the time limit.
    let over=false;
    const stopped=(async()=>{while(!over&&!turn.held)await sleep(40);return null})();
    const gone=page.goto(input.url,{waitUntil:"domcontentloaded",timeout:16000}).then(()=>null,error=>error);
    const error=await Promise.race([gone,stopped]);
    over=true;
    if(error){
      if(page)opening.delete(page);
      if(!/interrupted by another navigation|ERR_ABORTED/.test(String(error?.message)))return "unreachable";
    }
    await settle(1600);
  },
  async click(input){
    const at=await aim(input);
    if(!at)return "moved";
    turn.watch=!input.field;
    // The second of a double click is one more click, not two.
    const press={clickCount:input.count||1};
    await page.mouse.down(press);
    await page.mouse.up(press);
    await settle(1600);
  },
  async type(input){
    const at=await aim(input);
    if(!at)return "moved";
    await page.mouse.click(at.x,at.y);
    await sleep(30);
    const field=await focused();
    if(turn.by==="osirus"&&(!field||!field.editable))return "failed";
    // The last word on this is here: no password, code or card number from Osirus.
    if(turn.by==="osirus"&&field.secret)return "secret";
    if(input.replace){
      const line=await session(page);
      const {main,children}=await framesOf(line);
      let done=false;
      for(const id of [main,...children])done=done||await inside(line,id,"clear").catch(()=>false);
      if(!done)await page.keyboard.press("End");
    }
    await write(input.text);
    if(input.enter){await settle(150);turn.watch=true;await page.keyboard.press("Enter")}
    await settle(input.enter?1600:450,input.enter?50:140);
  },
  async text(input){await write(input.text);await settle(200,30)},
  async key(input){
    if(input.expect){
      if(address(page.url())!==address(input.expect.url)||!same(input.expect,await focused()))return "moved";
    }
    turn.watch=input.key==="Enter"||input.key==="Space";
    await page.keyboard.press(input.key);
    await settle(turn.watch?1600:200,turn.watch?50:40);
  },
  async select(input){
    const at=await aim(input);
    if(!at)return "moved";
    const target=await under(at.x,at.y);
    turn.watch=true;
    const done=target&&await target.line.send("Runtime.callFunctionOn",{objectId:target.objectId,functionDeclaration:"function(wanted){return "+LIB+".choose(this,wanted)}",arguments:[{value:input.option}],returnByValue:true});
    if(!done?.result?.value)return "failed";
    await settle(700);
  },
  async scroll(input){
    await page.mouse.move(input.x,input.y);
    await page.mouse.wheel(0,input.delta);
    await settle(350,90);
  },
  async back(){
    const went=await page.goBack({waitUntil:"domcontentloaded",timeout:12000}).catch(()=>null);
    if(!went&&page&&tabs.length>1)await page.close().catch(()=>{});
    await settle(1200);
  },
  async wait(input){await sleep(Math.min(input.ms||0,5000));await settle(600,0)},
};
async function run(input){
  const started=performance.now();
  // The person has spoken since this was planned: it no longer counts.
  if(input.word<word)return {status:"stale"};
  word=input.word;
  acting=true;
  if(!page)await context.newPage();
  // Held after the last command had been answered: a page that sends later.
  if(turn.held)notes.push("held: "+turn.held.kind+" "+turn.held.host);
  turn=fresh(input.by,input.allow===true,Array.isArray(input.accept)?input.accept:[]);
  let status="ok";
  if(input.do==="inspect"){
    acting=false;
    return {status,target:await describe(input.x,input.y),url:address(page.url())};
  }
  try{status=await acts[input.do](input)||"ok"}catch{status="failed"}
  const acted=performance.now();
  if(!page)await context.newPage();
  if(turn.held||turn.asked)status="held";
  const {by,allow,held,asked}=turn;
  // What an approved action sets off may still leave; nothing else may.
  turn=fresh(by,allow);
  acting=false;
  const line=await session(page);
  const {main,children}=await framesOf(line).catch(()=>({main:null,children:[]}));
  await Promise.all([main,...children].filter(Boolean).map(id=>within(800,inside(line,id,"mask",[by==="osirus"])).catch(()=>{})));
  const shown=by==="osirus"?await read().catch(()=>null):null;
  const focus=shown?shown.focus:await focused().catch(()=>null);
  const image=await picture();
  const sum=hash(image);
  return {
    status,held,asked,notes:notes.splice(0).slice(0,4),
    ...(sum===input.known?{same:true}:{image}),shot:++shot,hash:sum,...size,
    url:address(page.url()),title:(await within(1000,page.title()).catch(()=>"")).slice(0,200),
    tabs:tabs.length,
    field:focus&&focus.editable?{secret:focus.secret,multiline:focus.multiline,type:focus.type}:null,
    ...(by==="person"&&input.do==="click"&&focus&&focus.tag==="select"?{choices:focus.options}:{}),
    ...(shown?{elements:shown.elements,forms:shown.forms,words:shown.words,top:shown.top,more:shown.more,focus}:{}),
    ms:{act:Math.round(acted-started),show:Math.round(performance.now()-acted)},
  };
}

// One command at a time, in the order they came.
let queue=Promise.resolve();
http.createServer((req,res)=>{
  let data="";
  req.on("data",part=>{data+=part});
  req.on("end",()=>{
    let input;
    try{input=JSON.parse(data)}catch{res.writeHead(422);return res.end()}
    heard=Math.max(heard,input.word||0);
    queue=queue.then(()=>within(24000,run(input))).then(reply=>res.end(JSON.stringify(reply)),()=>{res.writeHead(422);res.end()});
  });
}).listen("desktop.sock");
`;
