import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createNativeMcpPrivateStore} from '../stage/terminal-chat/native-mcp-private-config.mjs';
import {nativeIdentity} from '../stage/terminal-chat/native-identity.mjs';
import {makeStore,makeCa,makeLeaf,makeMaterials,sha256,tlsVerification} from './m6-mcp-registry-tls-fixtures.mjs';

export const nodeExe=process.execPath;
export const nodeSha256=sha256(fs.readFileSync(nodeExe));
const sessionId='terminal-https-test';
const agentId='agent-one';

export async function httpsFixture(){
 const f=await makeStore(),ca=makeCa(f.base),leaf=makeLeaf(ca,f.base),materials=makeMaterials(ca,leaf);
 const tlsRef=await f.store.registryTls.provision({materials,assertRegistryOwner:()=>true});
 const port=24443,origin='https://127.0.0.1:'+port,localUrl=origin+'/native-mcp/abcdefgh';
 const owner={agentId,sessionId,generation:'open:1'},runOwner={...owner,runId:'run-one',epoch:1};
 const runtimeFile=path.join(f.registry,'terminal-chat-runtime.json');
 const create=(overrides={})=>f.store.createRunConfig({owner:runOwner,serverName:'paseo-native-run',localUrl,existingServerNames:[],https:{origin,tlsRef,assertRegistryOwner:()=>true},...overrides});
 const createLegacy=()=>f.store.createRunConfig({owner:runOwner,serverName:'paseo-native-run',localUrl:'http://127.0.0.1:23456/native-mcp/abcdefgh',existingServerNames:[]});
 const fullRuntime=()=>({nativeMcpPrivateRoot:f.privateRoot,nativeMcpHttpsPort:port,nativeMcpTlsRef:tlsRef,nativeMcpTlsVerification:{...tlsVerification},claudePath:nodeExe,claudeSha256:nodeSha256});
 return {f,ca,leaf,materials,tlsRef,origin,localUrl,owner,runOwner,runtimeFile,create,createLegacy,fullRuntime,expected:{origin,tlsRef}};
}

export async function launchFixture(){
 const base=await httpsFixture(),ref=await base.create();
 const marker=path.join(base.f.base,'child-argv.json'),script=path.join(base.f.base,'fake-claude.mjs');
 fs.writeFileSync(script,`import fs from 'node:fs';import {createHash} from 'node:crypto';const ca=process.env.NODE_EXTRA_CA_CERTS??null;fs.writeFileSync(${JSON.stringify(marker)},JSON.stringify({argv:process.argv.slice(2),ca,caSha:ca?createHash('sha256').update(fs.readFileSync(ca)).digest('hex'):null,keys:Object.keys(process.env).filter(k=>k.toUpperCase()==='NODE_EXTRA_CA_CERTS')}));`);
 fs.writeFileSync(base.runtimeFile,JSON.stringify(base.fullRuntime()));
 const job={registry:base.f.registry,runtimeFile:base.runtimeFile,state:'running',agentId:base.runOwner.agentId,acpSessionId:base.runOwner.sessionId,runId:base.runOwner.runId,epoch:base.runOwner.epoch,workspaceId:'project',terminalWorkspaceId:'project',cwd:base.f.base,url:'ws://127.0.0.1:9/ws',program:nodeExe,args:[script,'--existing-option'],paseoCli:{program:process.execPath,args:[]},nativeMcpRunConfig:ref,nativeMcpOpenGeneration:'formal:1'};
 job.nativeIdentity=nativeIdentity({binding:job,daemonEnv:{PASEO_AGENT_ID:job.agentId,PASEO_WORKSPACE_ID:'project',PASEO_AGENT_CWD:job.cwd},url:job.url});job.env={...job.nativeIdentity.env};
 fs.mkdirSync(path.join(base.f.registry,'managed'),{recursive:true});fs.mkdirSync(path.join(base.f.registry,'launch'),{recursive:true});
 const file=path.join(base.f.registry,'launch',job.runId+'.json');
 let authority={version:1,runConfig:ref,openGeneration:'formal:1'};
 const persist=()=>{fs.writeFileSync(file,JSON.stringify(job));fs.writeFileSync(path.join(base.f.registry,'managed',job.acpSessionId+'.json'),JSON.stringify({...job,nativeMcpLaunchContext:authority}));};
 const env={...process.env,PASEO_TERMINAL_ID:'synthetic-terminal',PASEO_WORKSPACE_ID:'project'};
 const invoke=(extraEnv={})=>{persist();return spawnSync(process.execPath,[path.resolve('stage/terminal-chat/managed-launcher.mjs'),file],{env:{...env,...extraEnv},encoding:'utf8',timeout:20000});};
 return {...base,ref,marker,script,job,file,env,invoke,persist,setAuthority:v=>{authority=v;}};
}
export function independentStore(f){return createNativeMcpPrivateStore({directory:f.registry,privateRoot:f.privateRoot});}
export function digestFile(file){return createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
