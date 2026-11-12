import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createNativeMcpPrivateStore} from '../stage/terminal-chat/native-mcp-private-config.mjs';

export const OPENSSL_PATH='C:/Program Files/Git/usr/bin/openssl.exe';
export const OPENSSL_SHA256='063E62DCC027FC5DBB1343DE631F02A9291F8B1DF0B4E37012E49A03D525AAD4';
export const WAIT_MS=8000;

const repoRoot=fileURLToPath(new URL('..',import.meta.url));
const artifactsRoot=path.join(repoRoot,'artifacts','m6-ds-https-listener');
const none=Symbol('none');

export const pause=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));
export const sha256File=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export function deferred(){let resolve,reject;const promise=new Promise((res,rej)=>{resolve=res;reject=rej;});return {promise,resolve,reject};}

export function waitFor(promise,label,timeout=WAIT_MS){
 let timer;
 return Promise.race([
  promise,
  new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout: '+label)),timeout);}),
 ]).finally(()=>clearTimeout(timer));
}

export async function until(check,label,timeout=WAIT_MS){
 const deadline=Date.now()+timeout;
 while(!check()){if(Date.now()>=deadline)throw Error('timeout: '+label);await pause(10);}
}

export function listenServer(server,port){
 return new Promise((resolve,reject)=>{
  const cleanup=()=>{server.off('error',onError);server.off('listening',onListening);};
  const onError=error=>{cleanup();reject(error);};
  const onListening=()=>{cleanup();resolve(server.address());};
  server.once('error',onError);
  server.once('listening',onListening);
  server.listen(port,'127.0.0.1');
 });
}

export function closeServer(server){
 try{server.closeAllConnections?.();}catch{}
 return new Promise((resolve,reject)=>server.close(error=>{
  if(error&&error.code!=='ERR_SERVER_NOT_RUNNING')reject(error);else resolve();
 }));
}

export async function reservePort(){
 const server=net.createServer();
 await listenServer(server,0);
 const port=server.address().port;
 await closeServer(server);
 return port;
}

export function httpRequest({port,path,method='GET',headers={},body,ca,agent,maxVersion,timeout=WAIT_MS,rejectUnauthorized=true}){
 const pending=new Promise((resolve,reject)=>{
  const req=https.request({host:'127.0.0.1',port,path,method,headers,ca,agent:agent??false,maxVersion,rejectUnauthorized},res=>{
   const chunks=[];
   res.on('data',chunk=>chunks.push(chunk));
   res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks),protocol:res.socket?.getProtocol?.()}));
   res.on('error',reject);
  });
  req.on('error',reject);
  if(body===undefined)req.end();else req.end(body);
 });
 return waitFor(pending,'HTTPS '+method+' '+path,timeout);
}

export function plainHttpRequest({port,path='/native-mcp/abcdefgh',timeout=WAIT_MS}){
 const pending=new Promise((resolve,reject)=>{
  const req=http.request({host:'127.0.0.1',port,path,method:'GET',agent:false},res=>{
   res.resume();
   res.on('end',()=>resolve({status:res.statusCode}));
   res.on('error',reject);
  });
  req.on('error',reject);
  req.end();
 });
 return waitFor(pending,'plain HTTP',timeout);
}

export async function openTls({port,ca,rejectUnauthorized=true,timeout=WAIT_MS}){
 const socket=tls.connect({host:'127.0.0.1',port,ca,rejectUnauthorized});
 socket.setEncoding('utf8');
 let data='';
 socket.on('data',chunk=>{data+=chunk;});
 await waitFor(new Promise((resolve,reject)=>{socket.once('secureConnect',resolve);socket.once('error',reject);}),'TLS connect',timeout);
 socket.on('error',()=>{});
 return {
  socket,
  data:()=>data,
  protocol:()=>socket.getProtocol(),
  write:text=>socket.write(text),
  async waitForText(text,label,wait=WAIT_MS){await until(()=>data.includes(text),label,wait);},
  async waitClose(wait=WAIT_MS){
   if(socket.destroyed)return;
   await waitFor(new Promise(resolve=>socket.once('close',resolve)),'TLS close',wait);
  },
  destroy(){socket.destroy();},
 };
}

export async function rawRequest({port,ca,request,rejectUnauthorized=true,timeout=WAIT_MS}){
 const client=await openTls({port,ca,rejectUnauthorized,timeout});
 client.write(request);
 await client.waitClose(timeout);
 return client.data();
}

export function rawHttp({port,method='GET',target='/native-mcp/abcdefgh',headers=[],body=''}){
 const lines=[`${method} ${target} HTTP/1.1`];
 if(!headers.some(([name])=>String(name).toLowerCase()==='host'))lines.push(`Host: 127.0.0.1:${port}`);
 for(const [name,value]of headers)lines.push(`${name}: ${value}`);
 if(body)lines.push(`Content-Length: ${Buffer.byteLength(body)}`);
 lines.push('Connection: close','','');
 return lines.join('\r\n')+body;
}

export function responseStatuses(text){
 return [...text.matchAll(/^HTTP\/1\.[01] (\d{3})/gm)].map(match=>Number(match[1]));
}

function openssl(cwd,args){
 execFileSync(OPENSSL_PATH,args,{cwd,stdio:['ignore','pipe','pipe'],windowsHide:true,timeout:30000});
}

function writeExtension(cwd,name,san){
 fs.writeFileSync(path.join(cwd,name),[
  'basicConstraints=critical,CA:FALSE',
  'keyUsage=critical,digitalSignature,keyEncipherment',
  'extendedKeyUsage=serverAuth',
  'subjectAltName='+san,
  '',
 ].join('\n'));
}

function makeCa(cwd,name){
 openssl(cwd,['req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','1','-subj','/CN='+name,'-addext','basicConstraints=critical,CA:TRUE','-keyout',name+'.key','-out',name+'.crt']);
}

function makeLeaf(cwd,name,ca,extension){
 openssl(cwd,['req','-newkey','rsa:2048','-nodes','-sha256','-subj','/CN=127.0.0.1','-keyout',name+'.key','-out',name+'.csr']);
 openssl(cwd,['x509','-req','-in',name+'.csr','-CA',ca+'.crt','-CAkey',ca+'.key','-CAcreateserial','-days','1','-sha256','-extfile',extension,'-out',name+'.crt']);
}

function pair(cwd,name){
 return {keyPem:fs.readFileSync(path.join(cwd,name+'.key'),'utf8'),certPem:fs.readFileSync(path.join(cwd,name+'.crt'),'utf8')};
}

function readDirectoryAcl(target){
 const executable=path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const script=String.raw`
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$p=$env:M6_ACL_PATH
$a=Get-Acl -LiteralPath $p
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$owner=$a.GetOwner([Security.Principal.SecurityIdentifier]).Value
@{path=$p;owner=$a.Owner;ownerSid=$owner;protected=$a.AreAccessRulesProtected;sddl=$a.Sddl;currentSid=$sid} | ConvertTo-Json -Compress
`;
 try{
  return JSON.parse(execFileSync(executable,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',windowsHide:true,timeout:15000,env:{...process.env,M6_ACL_PATH:target}}));
 }catch{
  throw Error('TEST_ACL_READ_FAILED');
 }
}

function approvedRoot(base){
 const tempRoot=fs.realpathSync(os.tmpdir());
 const realRoot=fs.realpathSync(base);
 if(!realRoot.startsWith(tempRoot+path.sep)||!path.basename(realRoot).startsWith('m6-ds-https-listener-'))throw Error('TEST_ROOT_INVALID');
 return realRoot;
}

export async function createTestMaterials(){
 const actual=sha256File(OPENSSL_PATH).toUpperCase();
 if(actual!==OPENSSL_SHA256)throw Error('OPENSSL_HASH_MISMATCH');
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'m6-ds-https-listener-'));
 try{
  const cwd=path.join(base,'certs');
  await createNativeMcpPrivateStore({directory:base,privateRoot:cwd});
  const acl=readDirectoryAcl(cwd);
  if(!acl||acl.protected!==true||acl.ownerSid!==acl.currentSid)throw Error('TEST_CERTS_ACL_UNPROTECTED');
  writeExtension(cwd,'good.ext','IP:127.0.0.1');
  writeExtension(cwd,'wrong-ip.ext','IP:127.0.0.2');
  makeCa(cwd,'ca');
  makeCa(cwd,'wrong-ca');
  makeLeaf(cwd,'server','ca','good.ext');
  makeLeaf(cwd,'wrong-ip','ca','wrong-ip.ext');
  makeLeaf(cwd,'wrong-ca-server','wrong-ca','good.ext');
  openssl(cwd,['genrsa','-aes256','-passout','pass:synthetic-test-pass','-out','encrypted.key','2048']);
  const materials={
   base,
   certsRoot:cwd,
   acl,
   ca:fs.readFileSync(path.join(cwd,'ca.crt'),'utf8'),
   wrongCa:fs.readFileSync(path.join(cwd,'wrong-ca.crt'),'utf8'),
   server:pair(cwd,'server'),
   wrongIp:pair(cwd,'wrong-ip'),
   wrongCaServer:pair(cwd,'wrong-ca-server'),
   encryptedKeyPem:fs.readFileSync(path.join(cwd,'encrypted.key'),'utf8'),
  };
  fs.mkdirSync(artifactsRoot,{recursive:true});
  fs.writeFileSync(path.join(artifactsRoot,'tls-material.json'),JSON.stringify({
   opensslSha256:OPENSSL_SHA256,
   validityDays:1,
   sans:['IP:127.0.0.1','IP:127.0.0.2'],
   encryptedKey:'aes256-no-passphrase',
   actualCertsRootProtected:acl.protected,
   actualCertsRootOwnerSid:acl.ownerSid===acl.currentSid,
   secretsInReport:false,
  },null,2));
  return materials;
 }catch(error){
  try{approvedRoot(base);fs.rmSync(base,{recursive:true,force:true});}catch{}
  throw error;
 }
}

export async function cleanupTestMaterials(materials){
 approvedRoot(materials.base);
 fs.rmSync(materials.base,{recursive:true,force:true});
 const existsAfter=fs.existsSync(materials.base);
 fs.mkdirSync(artifactsRoot,{recursive:true});
 fs.writeFileSync(path.join(artifactsRoot,'tls-material-cleanup.json'),JSON.stringify({
  opensslSha256:OPENSSL_SHA256,
  absoluteRootVerified:true,
  root:'<approved-temp>/m6-ds-https-listener-*',
  existsAfter,
  checkedAt:new Date().toISOString(),
 },null,2));
 return existsAfter;
}

export function unhandledTracker(t){
 const seen=[];
 const listener=reason=>seen.push(reason);
 process.on('unhandledRejection',listener);
 t.after(()=>process.off('unhandledRejection',listener));
 return seen;
}

export async function closeListener(listener){
 try{await listener?.close?.();}catch{return none;}
 return none;
}
