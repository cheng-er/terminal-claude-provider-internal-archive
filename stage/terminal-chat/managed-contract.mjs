import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {getClaudeManifestModels as vendorClaudeManifestModels} from './vendor/claude-model-manifest.mjs';
import {isClaudeThinkingEffort} from './vendor/claude-thinking-rules.mjs';
import {readProgramVersion} from './native-mcp-launch-trust.mjs';
const isCatalogModel=m=>m.isSelectable!==false&&m.thinkingOptions?.some(o=>!['default','off','ultracode'].includes(o.id));
export const MODEL_MANIFEST_ENTRY='/node_modules/@getpaseo/server/dist/server/server/agent/providers/claude/model-manifest.js';
const failCatalog=(code,cause)=>{const error=Error(code);error.code=code;if(cause!==undefined)error.cause=cause;return error;};
export function defaultPaseoAsarPath(){return path.win32.normalize(process.env.TERMINAL_CHAT_PASEO_ASAR??path.join(process.env.ProgramFiles??'C:\\Program Files','Paseo','resources','app.asar'));}
function asarEntry(header,entryPath){
 let node={files:header.files};
 for(const part of entryPath.replace(/^\/+/,'').split('/')){if(!node?.files||!Object.hasOwn(node.files,part))throw failCatalog('MODEL_CATALOG_ENTRY_MISSING',{entry:entryPath});node=node.files[part];}
 return node;
}
function integrityMatches(bytes,integrity){
 if(!integrity||typeof integrity.hash!=='string')return true;
 const digest=createHash('sha256').update(bytes).digest();
 return digest.toString('hex')===integrity.hash||digest.toString('base64')===integrity.hash;
}
export function readAsarFile(asarPath,entryPath,{maxHeaderBytes=64*1024*1024,maxEntryBytes=2*1024*1024}={}){
 let fd;
 try{fd=fs.openSync(asarPath,'r');const fileSize=fs.fstatSync(fd).size,prefix=Buffer.alloc(16);if(fs.readSync(fd,prefix,0,16,0)!==16)throw failCatalog('MODEL_CATALOG_ASAR_INVALID',{reason:'SHORT_HEADER'});
  if(prefix.readUInt32LE(0)!==4)throw failCatalog('MODEL_CATALOG_ASAR_INVALID',{reason:'BAD_PICKLE'});
  const headerSize=prefix.readUInt32LE(4),payloadSize=prefix.readUInt32LE(8),jsonSize=prefix.readUInt32LE(12);
  if(jsonSize>maxHeaderBytes||payloadSize>maxHeaderBytes||16+jsonSize>fileSize||headerSize<payloadSize+4||8+headerSize>fileSize)throw failCatalog('MODEL_CATALOG_ASAR_INVALID',{reason:'BAD_HEADER_SIZE'});
  const headerBytes=Buffer.alloc(jsonSize);fs.readSync(fd,headerBytes,0,jsonSize,16);let header;try{header=JSON.parse(headerBytes.toString('utf8'));}catch{throw failCatalog('MODEL_CATALOG_ASAR_INVALID',{reason:'BAD_HEADER_JSON'});}
  const entry=asarEntry(header,entryPath);const size=Number(entry.size);
  if(!Number.isSafeInteger(size)||size<0||size>maxEntryBytes)throw failCatalog('MODEL_CATALOG_ASAR_INVALID',{reason:'BAD_ENTRY_SIZE'});
  let bytes;
  if(entry.unpacked){bytes=fs.readFileSync(path.join(asarPath+'.unpacked',entryPath.replace(/^\/+/,'')));}
  else{const offset=Number(entry.offset);if(!Number.isSafeInteger(offset)||offset<0||8+headerSize+offset+size>fileSize)throw failCatalog('MODEL_CATALOG_ASAR_INVALID',{reason:'BAD_ENTRY_OFFSET'});bytes=Buffer.alloc(size);fs.readSync(fd,bytes,0,size,8+headerSize+offset);}
  if(bytes.length!==size||!integrityMatches(bytes,entry.integrity))throw failCatalog('MODEL_CATALOG_ASAR_INVALID',{reason:'INTEGRITY_MISMATCH'});
  return bytes;
 }catch(error){if(error?.code)throw error;throw failCatalog('MODEL_CATALOG_READ_FAILED',{code:error?.code??'UNKNOWN'});}finally{if(fd!==undefined)try{fs.closeSync(fd);}catch{}}
}
function evaluateManifestModule(source){
 if(Buffer.byteLength(source)>2*1024*1024)throw failCatalog('MODEL_CATALOG_MODULE_INVALID',{reason:'TOO_LARGE'});
 if(/(^|[^\w])import\s|export\s+default|export\s*\{|require\s*\(|\bprocess\.|\bglobalThis\b|\bFunction\s*\(/.test(source))throw failCatalog('MODEL_CATALOG_MODULE_INVALID',{reason:'UNEXPECTED_SYNTAX'});
 const names=[...source.matchAll(/\bexport\s+(?:const|function|class)\s+([A-Za-z_$][\w$]*)/g)].map(match=>match[1]);
 if(!names.length)throw failCatalog('MODEL_CATALOG_MODULE_INVALID',{reason:'NO_EXPORTS'});
 const script=source.replace(/\bexport\s+(const|function|class)\s+/g,'$1 ')+`\n;({${names.join(',')}})`;
 return vm.runInContext(script,vm.createContext(Object.create(null)),{timeout:1000,filename:'installed-paseo-model-manifest.js'});
}
function validateModelDefinitions(definitions){
 if(!Array.isArray(definitions)||!definitions.length)throw failCatalog('MODEL_CATALOG_INVALID',{reason:'EMPTY'});
 const ids=new Set();
 for(const model of definitions){
  if(!model||typeof model!=='object'||Array.isArray(model)||typeof model.id!=='string'||!model.id||typeof model.label!=='string'||typeof model.description!=='string'||model.provider!=='claude')throw failCatalog('MODEL_CATALOG_INVALID',{reason:'MODEL_FIELDS',id:model?.id??null});
  if(model.contextWindowMaxTokens!==undefined&&(!Number.isSafeInteger(model.contextWindowMaxTokens)||model.contextWindowMaxTokens<=0))throw failCatalog('MODEL_CATALOG_INVALID',{reason:'CONTEXT_WINDOW',id:model.id});
  if(model.thinkingOptions!==undefined&&(!Array.isArray(model.thinkingOptions)||model.thinkingOptions.some(option=>!option||typeof option.id!=='string'||typeof option.label!=='string')))throw failCatalog('MODEL_CATALOG_INVALID',{reason:'THINKING_OPTIONS',id:model.id});
  if(ids.has(model.id))throw failCatalog('MODEL_CATALOG_INVALID',{reason:'DUPLICATE_ID',id:model.id});ids.add(model.id);
 }
}
export function loadInstalledClaudeManifest({asarPath=defaultPaseoAsarPath(),claudeVersion,discoveredModelIds=new Set(),maxEntryBytes}={}){
 const source=readAsarFile(asarPath,MODEL_MANIFEST_ENTRY,{maxEntryBytes}).toString('utf8');
 let api;try{api=evaluateManifestModule(source);}catch(error){if(error?.code)throw error;throw failCatalog('MODEL_CATALOG_MODULE_INVALID',{reason:error?.message??'EVAL_FAILED'});}
 if(typeof api.getClaudeManifestModels!=='function')throw failCatalog('MODEL_CATALOG_MODULE_INVALID',{reason:'MISSING_FUNCTION'});
 let all,visible;try{all=api.getClaudeManifestModels(claudeVersion,undefined);visible=api.getClaudeManifestModels(claudeVersion,new Set(discoveredModelIds??[]));}catch(error){throw failCatalog('MODEL_CATALOG_MODULE_INVALID',{reason:error?.message??'FUNCTION_FAILED'});}
 validateModelDefinitions(all);validateModelDefinitions(visible);
 let paseoVersion=null;try{paseoVersion=JSON.parse(readAsarFile(asarPath,'/package.json',{maxEntryBytes:64*1024}).toString('utf8')).version??null;}catch{}
 return {all,visible,paseoVersion,entry:MODEL_MANIFEST_ENTRY,sha256:createHash('sha256').update(source).digest('hex')};
}
const initialAll=vendorClaudeManifestModels(undefined,undefined),initialVisible=vendorClaudeManifestModels(undefined,new Set());
const manifestModels=[...initialAll];
export const catalog=initialVisible.filter(isCatalogModel);
export const modelCatalogStatus={source:'vendor',reason:'not-initialized',paseoVersion:null,claudeVersion:null,manifestCount:manifestModels.length,catalogCount:catalog.length,error:null};
export function getManifestModels(){return manifestModels;}
function applyModelCatalog(all,visible,status){
 manifestModels.length=0;manifestModels.push(...all);
 const next=visible.filter(isCatalogModel);catalog.length=0;catalog.push(...next);
 Object.assign(modelCatalogStatus,status,{manifestCount:manifestModels.length,catalogCount:catalog.length});
}
export function initializeModelCatalog({asarPath,claudePath,claudeVersion,log,readManifest=loadInstalledClaudeManifest}={}){
 let version=claudeVersion??null;
 if(version===null&&claudePath){try{version=readProgramVersion(claudePath)??null;}catch{version=null;}}
 let installed=null,error=null;
 try{installed=readManifest({asarPath:asarPath??defaultPaseoAsarPath(),claudeVersion:version??undefined,discoveredModelIds:new Set()});}
 catch(cause){error=cause;}
 if(installed){
  applyModelCatalog(installed.all,installed.visible,{source:'installed',reason:null,paseoVersion:installed.paseoVersion??null,claudeVersion:version,error:null,entry:installed.entry??MODEL_MANIFEST_ENTRY,sha256:installed.sha256??null});
 }else{
  let all,visible;try{all=vendorClaudeManifestModels(version??undefined,undefined);visible=vendorClaudeManifestModels(version??undefined,new Set());}catch{all=initialAll;visible=initialVisible;}
  applyModelCatalog(all,visible,{source:'vendor',reason:error?.code??'READ_FAILED',paseoVersion:null,claudeVersion:version,error:error?.message??String(error),entry:null,sha256:null});
 }
 log?.('model-catalog',{...modelCatalogStatus});
 return modelCatalogStatus;
}
export const modes=['default','acceptEdits','plan','bypassPermissions'];
const model=id=>{const m=catalog.find(m=>m.id===id);if(!m)throw Error('Unsupported model: '+id);return m;};
const efforts=m=>m.thinkingOptions.filter(o=>isClaudeThinkingEffort(o.id));
export function defaults(id=(catalog.find(m=>m.isDefault)??catalog[0]).id){const m=model(id);return {model:id,effort:m.defaultThinkingOptionId,mode:'default'};}
export function select(current,id,value){const next={...current};if(id==='model'){const m=model(value);next.model=value;if(!efforts(m).some(o=>o.id===next.effort))next.effort=m.defaultThinkingOptionId;}else if(id==='effort'){if(!efforts(model(next.model)).some(o=>o.id===value))throw Error('Unsupported effort');next.effort=value;}else if(id==='mode'){if(!modes.includes(value))throw Error('Unsupported mode');next.mode=value;}else throw Error('Unsupported config option');return next;}
export function configOptions(v){return [{id:'model',category:'model',name:'模型',type:'select',currentValue:v.model,options:catalog.map(m=>({value:m.id,name:m.label}))},{id:'effort',category:'thought_level',name:'思考强度',type:'select',currentValue:v.effort,options:efforts(model(v.model)).map(o=>({value:o.id,name:o.label}))},{id:'mode',category:'mode',name:'权限模式',type:'select',currentValue:v.mode,options:modes.map(value=>({value,name:value}))}];}
export function argv(v,resume){if(resume&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(resume))throw Error('Invalid Claude session UUID');select(select(select(defaults(),'model',v.model),'effort',v.effort),'mode',v.mode);return ['--model',v.model,'--effort',v.effort,'--permission-mode',v.mode,...(resume?['--resume',resume]:[])];}
export const notice='Paseo 重启后发了一条自动续做消息，终端 Claude 不受影响，没有送进终端。如果这条是你发的，请再发一次。';
export function readResumePrompt(file,log=()=>{}){try{const c=JSON.parse(fs.readFileSync(file,'utf8'));return typeof c.agents?.resumePrompt==='string'?c.agents.resumePrompt:'Resume working.';}catch(e){log('resume-config-default',{code:e.code??'INVALID_JSON'});return 'Resume working.';}}
export class ResumeGuard{
 constructor(prompt='Resume working.',now=Date.now){this.prompt=prompt;this.now=now;this.sessions=new Map();}
 loaded(id){if(!this.sessions.has(id))this.sessions.set(id,{at:this.now(),seen:false});}
 intercept(id,text){const s=this.sessions.get(id);if(!s||s.seen)return false;s.seen=true;return this.now()-s.at<=120000&&this.now()>=s.at&&text.trim()===this.prompt;}
}
export function action(agent,binding){if(agent.archivedAt)return 'stop';if(binding.state==='archived')return 'resume';return 'keep';}
