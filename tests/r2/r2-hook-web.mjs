// Test-only combined HTTP server: Paseo web app + terminal-chat hook receiver.
// Production hook-server.mjs has no static-file service (M1).
import http from 'node:http';import fs from 'node:fs';import fsp from 'node:fs/promises';import path from 'node:path';
import {createHookHandler} from '../../stage/terminal-chat/hook-server.mjs';
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.ttf':'font/ttf'};
export async function startTestWebServer({directory,port=18460,staticRoot,log=()=>{}}){
 const hook=createHookHandler({directory,log});
 const server=http.createServer(async(req,res)=>{
  if(req.method==='GET'&&staticRoot){
   try{let name=decodeURIComponent(new URL(req.url,'http://localhost').pathname);if(!path.extname(name))name='/index.html';const file=path.resolve(staticRoot,'.'+name);if(!file.startsWith(path.resolve(staticRoot)+path.sep)){res.writeHead(403).end();return;}const bytes=await fsp.readFile(file);res.writeHead(200,{'Content-Type':mime[path.extname(file)]??'application/octet-stream'}).end(bytes);}catch(e){res.writeHead(e.code==='ENOENT'?404:500).end();}
   return;
  }
  await hook(req,res);
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
 return {server,close:()=>new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()))};
}
const arg=name=>{const i=process.argv.indexOf('--'+name);return i<0?undefined:process.argv[i+1];};
if(process.argv[1]&&path.resolve(process.argv[1])===import.meta.filename){
 const directory=arg('directory'),port=Number(arg('port')??18460),staticRoot=arg('static-root');
 if(!directory||!path.isAbsolute(directory))throw Error('--directory must be absolute');
 await startTestWebServer({directory,port,staticRoot,log:(event,details)=>fs.appendFileSync(path.join(directory,'terminal-chat-test-web.ndjson'),JSON.stringify({at:new Date().toISOString(),event,details})+'\n')});
 console.log('r2 hook+web listening on '+port);
}
