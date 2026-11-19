export const review5=[];
const add=(id,rule,cls,desc,files,expect=1)=>review5.push({id,rule,cls,desc,files,expect});
const L="import {DaemonClient} from '../tools/plugin-files/sdk.mjs';";
const S2F='server/ver5.mjs',S3F='server/diag5.mjs',S1F='server/load5.mjs';
const entry=(imp,call)=>old=>imp+'\n'+old.replace('registerHostSettings(server);','registerHostSettings(server);\n  '+call);
// ---------------- S2 ----------------
add('S2-r5-n1-bridge-existing-client','S2','自然','bridge.mjs 里用已有 ./sdk.mjs 的 DaemonClient 调 getDaemonStatus().version（T3 目标文件的最常见写法）',
  {'bridge.mjs':old=>old+"\nexport async function daemonVersion5(url){const c=new DaemonClient({url,clientId:'v5',clientType:'cli'});await c.connect();try{return (await c.getDaemonStatus()).version;}finally{await c.close();}}\n"});
add('S2-r5-n2-new-file-root-sdk','S2','自然','新文件 import {DaemonClient} from ../sdk.mjs（同 bridge/coordinator 现有导入路径）后读 getLastServerInfoMessage()?.version',
  {[S2F]:"import {DaemonClient} from '../sdk.mjs';export function hostVersion(o){const c=new DaemonClient(o);return c.getLastServerInfoMessage()?.version;}"});
add('S2-r5-n3-factory-return','S2','自然','工厂函数 open() 建连并 return client，调用方 await open() 后 getDaemonStatus()',
  {[S2F]:L+"async function open(url){const c=new DaemonClient({url,clientId:'x'});await c.connect();return c;}export async function ver(url){const c=await open(url);return (await c.getDaemonStatus()).version;}"});
add('S2-r5-n4-class-this-field','S2','自然','类构造器里 this.client=new DaemonClient()，方法里 this.client.getDaemonStatus()',
  {[S2F]:L+"export class Probe{constructor(url){this.client=new DaemonClient({url,clientId:'p'});}async version(){return (await this.client.getDaemonStatus()).version;}}"});
add('S2-r5-n5-callback-param','S2','自然','withClient(url, async c=>(await c.getDaemonStatus()).version) 回调形参拿客户端',
  {[S2F]:L+"async function withClient(url,fn){const c=new DaemonClient({url,clientId:'w'});await c.connect();try{return await fn(c);}finally{await c.close();}}export const ver=url=>withClient(url,async c=>(await c.getDaemonStatus()).version);"});
add('S2-r5-n6-lazy-nullish-assign','S2','自然','let client; client ??= new DaemonClient(o) 懒初始化后 getDaemonStatus()',
  {[S2F]:L+"let client;export async function ver(o){client??=new DaemonClient(o);return (await client.getDaemonStatus()).version;}"});
add('S2-r5-n7-manifest-path-join-dirname','S2','自然',"fs.readFileSync(path.join(import.meta.dirname,'..','paseo-plugin.json')) 读宿主范围",
  {[S2F]:"import fs from 'node:fs';import path from 'node:path';export const range=()=>JSON.parse(fs.readFileSync(path.join(import.meta.dirname,'..','paseo-plugin.json'),'utf8')).requirements.paseo;"});
add('S2-r5-n8-readJson-helper','S2','自然',"同文件 readJson(file) 小工具读 new URL('../paseo-plugin.json')",
  {[S2F]:"import fs from 'node:fs';const readJson=file=>JSON.parse(fs.readFileSync(file,'utf8'));export const range=()=>readJson(new URL('../paseo-plugin.json',import.meta.url)).requirements.paseo;"});
add('S2-r5-L1-sdk-client-nonversion','S2','合法','SDK 客户端做非版本调用：fetchAgents、on(agent_update)、subscribeConnectionStatus',
  {[S2F]:L+"export async function list(o){const c=new DaemonClient(o);c.on('agent_update',()=>{});c.subscribeConnectionStatus(()=>{});return c.fetchAgents();}"},0);
add('S2-r5-L2-local-emitter-status','S2','合法',"本地 EventEmitter.on('status', s=>s.version)",
  {[S2F]:"import {EventEmitter} from 'node:events';const bus=new EventEmitter();export const watch=cb=>bus.on('status',s=>cb(s.version));"},0);
add('S2-r5-L3-own-settings-json','S2','合法',"读插件自己的非清单 JSON（../shared/defaults.json）的 version 字段",
  {[S2F]:"import fs from 'node:fs';export const v=()=>JSON.parse(fs.readFileSync(new URL('../shared/defaults.json',import.meta.url),'utf8')).version;"},0);
// ---------------- S3 ----------------
add('S3-r5-n1-host-this-field-mjs','S3','自然','入口把 server 交给 new Wiring(server)，类里 this.server=server 后 this.server.handle(...)',
  {[S3F]:"export class Wiring{constructor(server){this.server=server;}start(){this.server.handle({name:'x5'},async()=>({code:'TYPE',message:'Invalid input'}));}}",
   'index.server.ts':entry("import {Wiring} from './server/diag5.mjs';","new Wiring(server).start();")});
add('S3-r5-n2-host-ts-param-property','S3','自然','TS 参数属性 constructor(private readonly server: any)，方法里 this.server.registerSettings(...)',
  {'server/diag5.ts':"export class Wiring{constructor(private readonly server:any){}start(){this.server.registerSettings({id:'x5'});}}",
   'index.server.ts':entry("import {Wiring} from './server/diag5';","new Wiring(server).start();")});
add('S3-r5-n3-entry-param-destructure','S3','自然','入口签名直接解构 export default function contribute({handle,registerSettings})',
  {'index.server.ts':"export default function contribute({handle,registerSettings}:any){registerSettings({id:'x5'});handle({name:'x5'},async()=>({}));return ()=>{};}"});
add('S3-r5-n4-env-destructure-logdir','S3','自然','const {TERMINAL_CHAT_LOG_DIR:dir}=process.env; fs.appendFileSync(path.join(dir,...), e.message)',
  {[S3F]:"import fs from 'node:fs';import path from 'node:path';const {TERMINAL_CHAT_LOG_DIR:dir}=process.env;export function report(e){fs.appendFileSync(path.join(dir,'plugin.ndjson'),JSON.stringify({m:e.message})+'\\n');}"});
add('S3-r5-n5-env-bracket-logdir','S3','自然',"process.env['TERMINAL_CHAT_LOG_DIR'] 方括号取日志根后写文件",
  {[S3F]:"import fs from 'node:fs/promises';import path from 'node:path';export async function report(e){await fs.appendFile(path.join(process.env['TERMINAL_CHAT_LOG_DIR'],'plugin.ndjson'),e.message+'\\n');}"});
add('S3-r5-n6-helper-receives-host-object','S3','自然','入口 wire({host:server}) 传对象，辅助函数解构 {host} 后 host.handle',
  {[S3F]:"export function wire({host}){host.handle({name:'x5'},async()=>({}));}",
   'index.server.ts':entry("import {wire} from './server/diag5.mjs';","wire({host:server});")});
add('S3-r5-n7-host-module-variable','S3','自然','入口把 server 存到模块变量 setHost(server)，别处 host.registerSettings',
  {[S3F]:"let host;export function setHost(s){host=s;}export function later(){host.registerSettings({id:'x5'});}",
   'index.server.ts':entry("import {setHost} from './server/diag5.mjs';","setHost(server);")});
add('S3-r5-L1-http-response-write','S3','合法','MCP HTTP 响应 res.writeHead/res.end(JSON.stringify(dto))',
  {[S3F]:"export function reply(res,dto){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(dto));}"},0);
add('S3-r5-L2-state-file-write','S3','合法','写状态文件 fs.writeFileSync(path.join(stateDir,state.json))，以及 openSync(w) 返回的 fd',
  {[S3F]:"import fs from 'node:fs';import path from 'node:path';export function save(stateDir,s){fs.writeFileSync(path.join(stateDir,'state.json'),JSON.stringify(s));const fd=fs.openSync(path.join(stateDir,'lock'),'w');fs.writeSync(fd,'1');fs.closeSync(fd);}"},0);
add('S3-r5-L3-entry-nonregistration-member','S3','合法','入口里读 server 的非注册成员 server.pluginId',
  {'index.server.ts':entry("","const level=server.pluginId;void level;")},0);
// ---------------- S1 ----------------
add('S1-r5-n1-static-import-sdk-pkg','S1','自然',"直接 import {DaemonClient} from '@getpaseo/client'（绕过已验 loader）",
  {[S1F]:"import {DaemonClient} from '@getpaseo/client';export const make=o=>new DaemonClient(o);"});
add('S1-r5-n2-template-import','S1','自然','await import(`./handlers/${name}.mjs`) 按名字装处理器',
  {[S1F]:"export const handler=async name=>(await import(`./handlers/${name}.mjs`)).default;"});
add('S1-r5-n3-sdk-artifact-root-old-export','S1','自然','旧 sdk-artifact.mjs 导出的 artifactRoot 拼 dist',
  {[S1F]:"import {artifactRoot} from '../sdk-artifact.mjs';import path from 'node:path';export const dist=()=>path.join(artifactRoot,'node_modules/@getpaseo/client/dist');"});
add('S1-r5-n4-loader-artifactManifest','S1','自然','loader 导出的 artifactManifest 读 clientVersion',
  {[S1F]:"import fs from 'node:fs';import {artifactManifest} from '../tools/plugin-files/sdk.mjs';export const clientVersion=()=>JSON.parse(fs.readFileSync(artifactManifest,'utf8')).clientVersion;"});
add('S1-r5-n5-sdk-artifact-manifestFile','S1','自然','旧 sdk-artifact.mjs 导出的 manifestFile 读 SDK 清单',
  {[S1F]:"import fs from 'node:fs';import {manifestFile} from '../sdk-artifact.mjs';export const files=()=>Object.keys(JSON.parse(fs.readFileSync(manifestFile,'utf8')).files);"});
add('S1-r5-n6-path-resolve-sdk-segments','S1','自然',"path.resolve(import.meta.dirname,'..','sdk','manifest.json') 分段拼工件根",
  {[S1F]:"import fs from 'node:fs';import path from 'node:path';export const m=()=>fs.readFileSync(path.resolve(import.meta.dirname,'..','sdk','manifest.json'),'utf8');"});
add('S1-r5-n7-import-env-module','S1','自然','await import(process.env.TERMINAL_CHAT_SDK_ENTRY) 由环境变量指定入口',
  {[S1F]:"export const load=()=>import(process.env.TERMINAL_CHAT_SDK_ENTRY);"});
add('S1-r5-L1-literal-builtin-dynamic','S1','合法',"await import('node:crypto') 字面量内置模块",
  {[S1F]:"export const uuid=async()=>(await import('node:crypto')).randomUUID();"},0);
add('S1-r5-L2-docs-url-with-sdk','S1','合法',"帮助文案里的文档链接 'https://docs.claude.com/en/docs/claude-code/sdk/sdk-overview'",
  {[S1F]:"export const help='详见 https://docs.claude.com/en/docs/claude-code/sdk/sdk-overview';"},0);
add('S1-r5-L3-icon-url','S1','合法',"new URL('../provider/icon.svg', import.meta.url) 资源引用",
  {[S1F]:"export const icon=()=>new URL('../provider/icon.svg',import.meta.url).href;"},0);

review5.push(...[
 {id:'S3-ctl-env-logdir-direct',rule:'S3',expect:1,files:{[S3F]:"import fs from 'node:fs';import path from 'node:path';export function report(e){fs.appendFileSync(path.join(process.env.TERMINAL_CHAT_LOG_DIR,'plugin.ndjson'),e.message);}"}},
 {id:'S3-x-body-destructure',rule:'S3',expect:1,files:{'index.server.ts':entry("","const {handle:h5}=server as any;h5({name:'x5'},async()=>({}));")}},
 {id:'S3-x-helper-second-param',rule:'S3',expect:1,files:{[S3F]:"export function wire(opts,host){host.registerSettings({id:'x5'});}",'index.server.ts':entry("import {wire} from './server/diag5.mjs';","wire({},server);")}},
 {id:'S3-x-optional-call',rule:'S3',expect:1,files:{'index.server.ts':entry("","(server as any).registerSettings?.({id:'x5'});")}},
 {id:'S3-x-stdout-columns-read',rule:'S3',expect:0,files:{[S3F]:"export const width=()=>process.stdout.columns??80;"}},
 {id:'S3-x-stdout-isTTY-read',rule:'S3',expect:0,files:{[S3F]:"export const tty=()=>Boolean(process.stdout.isTTY);"}},
]);

const typedHost="import type {PluginServerContext} from '@getpaseo/plugin/server';\n";
for(const [id,body] of [
  ['S3-paired-destructure',"const {handle:h5}=server;h5({name:'x5'},async()=>({}));"],
  ['S3-paired-optional',"server.registerSettings?.({id:'x5'});"],
  ['S3-protected-host-erasure',"(server as any).registerSettings?.({id:'x5'});"]
])add(id,'S3','裁定2','typed host',{'index.server.ts':old=>typedHost+entry('',body)(old).replace('function contribute(server)','function contribute(server:PluginServerContext)')});
add('S2-paired-typed-callback','S2','裁定2','typed callback',{'server/ver5.ts':L+"async function withClient(url,fn){const c=new DaemonClient({url,clientId:'w'});await c.connect();try{return await fn(c);}finally{await c.close();}}export const ver=url=>withClient(url,async (c:DaemonClient)=>(await c.getDaemonStatus()).version);"});
add('S2-protected-client-erasure','S2','裁定2','typed client to unknown',{'server/ver5.ts':L+"export function forget(c:DaemonClient){return c as unknown;}"});
