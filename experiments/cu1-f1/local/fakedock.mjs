// CU1-F1 lab copy (QA, #983): + browser containers (label io.shared-terminal.browser=1) run the REAL local Chromium 1169;
// CDP port 9222 rewritten per container; $LAB/fk-simulate-sandbox-ok appends --no-sandbox (LAB ONLY: emulates a host where the sandbox starts); $LAB/fk-noimage hides the Playwright image.
// LOCAL TEST ONLY (5A·A faults): minimal Docker API over TCP; "containers" are dirs, execs are local processes with rewritten paths. stop/kill SIGKILL every process of the container (HOME or argv under its dir); start marks it running again (no entrypoint: the backend relaunches the runner).
import { createServer } from "node:http"; import { spawn } from "node:child_process"; import { randomBytes } from "node:crypto"; import { mkdirSync, symlinkSync, writeFileSync, existsSync, readFileSync } from "node:fs";
const ROOT=(process.env.LAB??"/tmp/e5i")+"/fk"; mkdirSync(ROOT,{recursive:true}); const DB=ROOT+"/c.json";
const C=existsSync(DB)?JSON.parse(readFileSync(DB)):{}; const save=()=>writeFileSync(DB,JSON.stringify(C)); const E={};
const IMG="sha256:"+"a".repeat(64); const LABD=process.env.LAB??"/tmp/e5i"; let CDPN=0; const PW=process.env.HOME+"/.cache/ms-playwright/chromium-1169/chrome-linux/chrome"; const LD=process.env.FK_LD??"";
const find=x=>C[x]??Object.values(C).find(c=>c.name===x);
const rw=(c,s)=>s.replace(/\/home\/developer\/workspace|\/home\/developer\/uploads|\/home\/developer|\/opt\/st-acp|\/tmp\//g,x=>({"/home/developer/workspace":c.ws,"/home/developer/uploads":c.dir+"/up","/home/developer":c.dir+"/home","/opt/st-acp":c.dir+"/acp","/tmp/":c.dir+"/tmp/"})[x]);
const frame=(t,b)=>{const h=Buffer.alloc(8);h[0]=t;h.writeUInt32BE(b.length,4);return Buffer.concat([h,b])};
function run(e){const c=e.c;const env={HOME:c.dir+"/home",TMUX_TMPDIR:c.dir+"/tmp",TERM:"xterm",LANG:"C.UTF-8",PATH:process.env.PATH.split(":").filter(p=>!p.includes("st-acp")).join(":")};
 for(const kv of e.Env??[]){const i=kv.indexOf("=");let v=rw(c,kv.slice(i+1));if(kv.slice(0,i)==="PATH")v=c.dir+"/acp/st/bin:"+env.PATH;env[kv.slice(0,i)]=v}
 let cmd=e.Cmd.map(a=>rw(c,a)); if(c.browser)cmd=cmd.map(a=>a.replace(/\b9222\b/g,String(c.cdp)));
 // fault injection: $LAB/fk-delay = "<regex>\t<seconds>": an exec whose argv matches starts that much later
 if(existsSync((process.env.LAB??"/tmp/e5i")+"/fk-delay")){const [re,sec]=readFileSync((process.env.LAB??"/tmp/e5i")+"/fk-delay","utf8").trim().split("\t");if(new RegExp(re).test(cmd.join(" ")))cmd=["sh","-c",`sleep ${Number(sec)}; exec "$@"`,"delayed",...cmd]} let cwd=rw(c,e.WorkingDir||"/home/developer/workspace"); if(!existsSync(cwd))cwd=c.ws;
 const argv=e.Tty?["python3","-c","import pty,sys,os;sys.exit(pty.spawn(sys.argv[1:]))",...cmd]:cmd;
 return spawn(argv[0],argv.slice(1),{env,cwd,detached:true,stdio:["pipe","pipe","pipe"]});}
const s=createServer(async(q,r)=>{const b=[];for await(const x of q)b.push(x);const j=b.length?JSON.parse(Buffer.concat(b)):{};const u=new URL(q.url,"http://x");const p=u.pathname.replace(/^\/v[\d.]+/,"");
 const J=(st,o)=>{r.writeHead(st,{"content-type":"application/json"});r.end(o===undefined?"":JSON.stringify(o))};let m;
 if(p.startsWith("/images/")&&p.endsWith("/json")&&p.includes("playwright")&&existsSync(LABD+"/fk-noimage"))return J(404,{message:"No such image"});
 if(p.startsWith("/images/")&&p.endsWith("/json"))return J(200,p==="/images/json"?[]:{Id:IMG,RepoTags:["shared-terminal-session:latest"]});
 if(p.startsWith("/images"))return J(201,{});
 if(p==="/containers/json"){let f={};try{f=JSON.parse(u.searchParams.get("filters")??"{}")}catch{};const wb=(f.label??[]).includes("io.shared-terminal.browser=1");return J(200,Object.values(C).filter(c=>!!c.browser===wb).map(c=>({Id:c.Id,ImageID:IMG,Names:["/"+c.name],State:c.off?"exited":"running",Labels:c.browser?c.cfg.Labels:{}})))}
 if(p==="/containers/create"&&j.Labels?.["io.shared-terminal.browser"]==="1"){const Id=randomBytes(32).toString("hex");const dir=`${ROOT}/${Id.slice(0,12)}`;mkdirSync(dir+"/tmp",{recursive:true});mkdirSync(dir+"/home",{recursive:true});C[Id]={Id,name:u.searchParams.get("name"),dir,cfg:j,off:true,browser:true,cdp:21250+(CDPN++%40)};save();console.log("create browser",C[Id].name,"cdp",C[Id].cdp);return J(201,{Id,Warnings:[]})}
 if(p==="/containers/create"){const Id=randomBytes(32).toString("hex");const dir=`${ROOT}/${Id.slice(0,12)}`;mkdirSync(dir+"/tmp",{recursive:true});mkdirSync(dir+"/home",{recursive:true});const ws=j.HostConfig.Binds[0].split(":")[0];mkdirSync(ws,{recursive:true});const rt=(j.HostConfig.Binds.find(x=>x.includes("/opt/st-acp"))??"").split(":")[0];if(rt)symlinkSync(rt,dir+"/acp");C[Id]={Id,name:u.searchParams.get("name"),dir,ws,cfg:j,off:true};save();return J(201,{Id,Warnings:[]})}
 if(m=/^\/containers\/([^/]+)\/json$/.exec(p)){const c=find(m[1]);return c?J(200,{Id:c.Id,Name:"/"+c.name,Image:IMG,State:{Running:!c.off,Status:c.off?"exited":"running"},HostConfig:c.cfg.HostConfig,Config:c.cfg,Mounts:(c.cfg.HostConfig.Binds??[]).map(b=>({Source:b.split(":")[0],Destination:b.split(":")[1]})),NetworkSettings:{Networks:{}}}):J(404,{message:"no"})}
 if(m=/^\/containers\/([^/]+)\/(stop|kill)$/.exec(p)){const c=find(m[1]);if(!c)return J(404,{message:"no"});if(c.off)return J(m[2]==="stop"?304:409,{message:"not running"});c.off=true;save();const k=spawn("python3",[new URL("killdir.py",import.meta.url).pathname,c.dir]);k.on("exit",()=>{try{import("node:fs").then(f=>f.rmSync(c.dir+"/tmp/.st-ready",{force:true}))}catch{}J(204)});console.log("stop",c.name);return}
 if((m=/^\/containers\/([^/]+)\/start$/.exec(p))&&find(m[1])?.browser){const c=find(m[1]);if(!c.off)return J(304);c.off=false;save();
  const args=c.cfg.Cmd.slice(1).map(a=>a.replace("/tmp/",c.dir+"/tmp/").replace(/\b9222\b/,String(c.cdp)));if(existsSync(LABD+"/fk-simulate-sandbox-ok"))args.push("--no-sandbox");
  const fs=await import("node:fs");const log=fs.openSync(c.dir+"/chrome.log","a");
  const k=spawn(PW,args,{env:{HOME:c.dir+"/home",PATH:process.env.PATH,LD_LIBRARY_PATH:LD},cwd:c.dir+"/home",detached:true,stdio:["ignore",log,log]});c.pid=k.pid;
  k.on("exit",(code,sig)=>{console.log("browser exit",c.name,code,sig);if(C[c.Id]){C[c.Id].off=true;save()}});console.log("start browser",c.name,"args",args.join(" "));return J(204)}
 if(m=/^\/containers\/([^/]+)\/logs$/.exec(p)){const c=find(m[1]);if(!c)return J(404,{message:"no"});const t=existsSync(c.dir+"/chrome.log")?readFileSync(c.dir+"/chrome.log"):Buffer.alloc(0);r.writeHead(200,{"content-type":"application/vnd.docker.raw-stream"});return r.end(frame(2,t.subarray(-8000)))}
 if(m=/^\/containers\/([^/]+)\/start$/.exec(p)){const c=find(m[1]);if(!c)return J(404,{message:"no"});if(!c.off)return J(304);c.off=false;save();writeFileSync(c.dir+"/tmp/.st-ready","");console.log("start",c.name);return J(204)}
 if(m=/^\/containers\/([^/]+)\/(update|resize)$/.exec(p))return J(204);
 if(m=/^\/containers\/([^/]+)\/exec$/.exec(p)){const c=find(m[1]);if(!c)return J(404,{message:"no"});if(c.off)return J(409,{message:"Container "+c.Id+" is not running"});const id=randomBytes(32).toString("hex");E[id]={...j,c,code:null,running:true};return J(201,{Id:id})}
 if(m=/^\/exec\/([^/]+)\/json$/.exec(p))return J(200,{ID:m[1],Running:E[m[1]].running,ExitCode:E[m[1]].code,Pid:E[m[1]].pid});
 if(m=/^\/exec\/([^/]+)\/resize/.exec(p))return J(200,{});
 if(m=/^\/exec\/([^/]+)\/start$/.exec(p)){const e=E[m[1]];const k=run(e);e.pid=k.pid;k.on("error",x=>{e.running=false;e.code=127});k.on("exit",c=>{e.running=false;e.code=c??137});
  if(j.Detach){k.stdout.resume();k.stderr.resume();k.unref();return J(200)}
  if(q.headers.upgrade)return; r.writeHead(200,{"content-type":"application/vnd.docker.raw-stream"});const w=(t)=>d=>r.write(e.Tty?d:frame(t,d));k.stdout.on("data",w(1));k.stderr.on("data",w(2));k.on("close",()=>r.end());k.stdin.end();return}
 if(q.method==="DELETE"&&(m=/^\/containers\/([^/]+)$/.exec(p))){const id=Object.keys(C).find(k=>k.startsWith(m[1]));if(!id)return J(404,{message:"no"});const d=C[id].dir;delete C[id];save();spawn("python3",[new URL("killdir.py",import.meta.url).pathname,d]);return J(204)}
 J(404,{message:"fake: "+q.method+" "+p});console.log("404",q.method,p)});
s.on("upgrade",(q,sock,head)=>{const m=/\/exec\/([^/]+)\/start/.exec(q.url);const e=E[m[1]];let buf=head;const n=Number(q.headers["content-length"]||0);const go=()=>{sock.write("HTTP/1.1 101 UPGRADED\r\nContent-Type: application/vnd.docker.raw-stream\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n");const k=run(e);e.pid=k.pid;k.on("exit",c=>{e.running=false;e.code=c??137});const w=t=>d=>sock.write(e.Tty?d:frame(t,d));k.stdout.on("data",w(1));k.stderr.on("data",w(2));k.on("close",()=>sock.end());const rest=buf.subarray(n);if(rest.length)k.stdin.write(rest);sock.on("data",d=>k.stdin.write(d));k.stdin.on("error",()=>{});sock.on("end",()=>k.stdin.end());sock.on("error",()=>{})};
 if(buf.length>=n)go();else{const f=d=>{buf=Buffer.concat([buf,d]);if(buf.length>=n){sock.off("data",f);go()}};sock.on("data",f)}});
s.listen(Number(process.env.FAKEDOCK_PORT??20003),"127.0.0.1",()=>console.log("fakedock"));
