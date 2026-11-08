// Headless Edge automation over inherited CDP pipes: no debugging TCP port.
import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';
export const root=import.meta.dirname;
const edge=spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-pipe','--window-size=1440,1000','--user-data-dir='+path.join(root,'browser-profile-m5-2-r2'),'about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe'],windowsHide:true});
let seq=0,buffer='',sessionId;const pending=new Map();
// Opt in only for M5's explicitly requested close operation in the isolated browser.
edge.stdio[4].on('data',bytes=>{if(!process.env.M5_ACCEPT_CLOSE_DIALOG)return;dialogBuffer+=bytes;let n;while((n=dialogBuffer.indexOf('\0'))>=0){const line=dialogBuffer.slice(0,n);dialogBuffer=dialogBuffer.slice(n+1);if(!line)continue;const e=JSON.parse(line);if(e.method==='Page.javascriptDialogOpening'){console.log(JSON.stringify({dialog:e.params}));if(e.params.type==='confirm')void raw('Page.handleJavaScriptDialog',{accept:true},e.sessionId);}}});
let dialogBuffer='';
edge.stdio[4].on('data',bytes=>{buffer+=bytes;let n;while((n=buffer.indexOf('\0'))>=0){const raw=buffer.slice(0,n);buffer=buffer.slice(n+1);if(!raw)continue;const m=JSON.parse(raw),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}}});
edge.on('exit',()=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('Owned Edge exited'));}pending.clear();});
function raw(method,params={},target){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' timeout'));},30000);pending.set(id,{resolve,reject,timer});edge.stdio[3].write(JSON.stringify({id,method,params,...(target?{sessionId:target}:{})})+'\0');});}
export const cdp=(method,params={})=>raw(method,params,sessionId);
export const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export async function js(expression){const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value;}
export async function click(selector){const p=await js(`(async()=>{const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>{const r=e.getBoundingClientRect();return r.width&&r.height});if(!e)throw Error('Missing '+${JSON.stringify(selector)});e.scrollIntoView({block:'nearest',inline:'center'});await new Promise(requestAnimationFrame);const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);for(const type of ['mousePressed','mouseReleased'])await cdp('Input.dispatchMouseEvent',{type,...p,button:'left',clickCount:1});}
export async function shot(name){await sleep(200);const r=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});const dir=process.env.M4_SHOT_DIR??path.join(root,'shots');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,name+'.png'),Buffer.from(r.data,'base64'));}
export async function close(){try{await raw('Browser.close');}catch{}edge.stdio[3].destroy();edge.stdio[4].destroy();if(edge.exitCode===null)await new Promise(r=>edge.once('exit',r));}
await raw('Browser.getVersion');const target=await raw('Target.createTarget',{url:'http://127.0.0.1:18460'});sessionId=(await raw('Target.attachToTarget',{targetId:target.targetId,flatten:true})).sessionId;
await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
export async function connect(){
 const end=Date.now()+15000;while(Date.now()<end){const body=await js('document.body.innerText');if(body.includes('直接连接')||body.includes('Workspaces'))break;await sleep(100);}
 if(await js(`!!document.querySelector('[data-testid=welcome-direct-connection]')`)){
  await click('[data-testid=welcome-direct-connection]');
  await js(`(()=>{for(const [id,value]of [['direct-host-input','127.0.0.1'],['direct-port-input','6960']]){const e=document.querySelector('[data-testid='+id+']');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,value);e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));}return true})()`);
  await click('[data-testid=direct-host-submit]');await sleep(700);
 }
 const workspace=JSON.parse(fs.readFileSync(root+'/fixture/workspace.json')).workspace.id;
 const tabs=Date.now()+15000;while(Date.now()<tabs){if(await js(`!!document.querySelector('[data-testid^=sidebar-workspace-row-]')`))break;await sleep(100);}
 await click('[data-testid$="'+workspace+'"]');await sleep(500);
}
