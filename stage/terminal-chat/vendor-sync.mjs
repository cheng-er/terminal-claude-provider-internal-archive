// Run with Paseo.exe and ELECTRON_RUN_AS_NODE=1: Electron provides read-only ASAR access.
import fs from 'node:fs';
import path from 'node:path';
import {builtinModules,createRequire} from 'node:module';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const asar='C:/Program Files/Paseo/resources/app.asar';
const root=import.meta.dirname,destination=path.join(root,'vendor');
// Narrow, additive sync: never imports a provider or executes SDK/process code.
if(process.argv.includes('--rules-only')){try{syncRules();}catch(e){console.error('PURE_RULE_SYNC_FAILED: '+e.message+'; SDK/vendor replacement not committed. Check --rules-source and upstream extraction boundaries.');process.exit(42);}process.exit(0);}
if(!process.versions.electron||process.env.ELECTRON_RUN_AS_NODE!=='1')throw Error('Use ELECTRON_RUN_AS_NODE=1 with the installed Paseo.exe');
const version=JSON.parse(fs.readFileSync(path.join(asar,'package.json'),'utf8')).version;
const packages=new Map(),files=new Map(),excluded=new Set(),builtins=new Set([...builtinModules,...builtinModules.map(n=>'node:'+n)]);
function pkg(name,base){
 const req=createRequire(base),dir=req.resolve.paths(name)?.map(p=>path.join(p,name)).find(p=>fs.existsSync(path.join(p,'package.json')));
 if(!dir)throw Error('Runtime dependency not found: '+name);
 const manifest=path.join(dir,'package.json'),data=JSON.parse(fs.readFileSync(manifest,'utf8'));
 if(packages.has(name)&&packages.get(name).dir!==dir)throw Error('Conflicting dependency locations: '+name);
 if(!packages.has(name))packages.set(name,{dir,data});
 return {dir,data,manifest};
}
function choice(value,requireMode){
 if(typeof value==='string')return value;
 if(Array.isArray(value)){for(const item of value){const picked=choice(item,requireMode);if(picked)return picked;}return;}
 if(value&&typeof value==='object')for(const [key,item]of Object.entries(value))if(['node','default',requireMode?'require':'import'].includes(key)){const picked=choice(item,requireMode);if(picked)return picked;}
}
function resolve(spec,base,requireMode){
 if(spec.startsWith('.')){
  const candidate=path.resolve(path.dirname(base),spec);
  for(const p of [candidate,candidate+'.js',candidate+'.cjs',candidate+'.json',path.join(candidate,'index.js')])if(fs.existsSync(p)&&fs.statSync(p).isFile())return p;
  throw Error('Missing relative dependency: '+spec+' from '+base);
 }
 const bits=spec.split('/'),name=bits.splice(0,spec.startsWith('@')?2:1).join('/'),sub=bits.join('/'),p=pkg(name,base);
 let target;
 if(p.data.exports){
  const key=sub?'./'+sub:'.',exports=p.data.exports;
  let entry=typeof exports==='string'||!Object.keys(exports).some(k=>k.startsWith('.'))?(sub?undefined:exports):exports[key];
  if(entry===undefined&&typeof exports==='object')for(const [pattern,value]of Object.entries(exports))if(pattern.includes('*')){const [a,b]=pattern.split('*');if(key.startsWith(a)&&key.endsWith(b)){entry=choice(value,requireMode)?.replaceAll('*',key.slice(a.length,b?-b.length:undefined));break;}}
  target=choice(entry,requireMode);
  if(!target)throw Error('Unsupported export '+spec);
 }else target=sub||p.data.main||'index.js';
 const candidate=path.resolve(p.dir,target);
 if(!candidate.startsWith(p.dir+path.sep))throw Error('Package export escapes package: '+spec);
 return fs.existsSync(candidate)?candidate:resolve('./'+target,path.join(p.dir,'package.json'),requireMode);
}
function owner(file){
 let dir=path.dirname(file);
 while(!fs.existsSync(path.join(dir,'package.json'))){const next=path.dirname(dir);if(next===dir)throw Error('Missing package owner: '+file);dir=next;}
 const data=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'));
 // Nested package.json (e.g. zod/v4) has only a type. Locate the named root.
 return data.name?{dir,data}:owner(path.join(path.dirname(dir),'_owner.js'));
}
function visit(file){
 if(files.has(file))return;
 const p=owner(file),relative=path.relative(p.dir,file);pkg(p.data.name,path.join(p.dir,'package.json'));
 files.set(file,'node_modules/'+p.data.name+'/'+relative.split(path.sep).join('/'));
 if(!/\.[cm]?js$/.test(file))return;
 const source=fs.readFileSync(file,'utf8'),requireMode=file.endsWith('.cjs')||(p.data.type!=='module'&&!file.endsWith('.mjs'));
 const specs=new Set([...source.matchAll(/\b(?:from\s*|import\s*\(\s*|import\s*|require\s*\(\s*)["']([^"'\n]+)["']/g)].map(m=>m[1]));
 for(const spec of specs){
  if(builtins.has(spec))continue;
  const name=spec.startsWith('@')?spec.split('/').slice(0,2).join('/'):spec.split('/')[0];
  if(p.data.peerDependenciesMeta?.[name]?.optional||p.data.optionalDependencies?.[name]){excluded.add(name);continue;}
  visit(resolve(spec,file,requireMode));
 }
}
const client=pkg('@getpaseo/client',path.join(asar,'package.json'));
visit(path.join(client.dir,'dist/daemon-client.js'));visit(path.join(client.dir,'dist/index.js'));
for(const [name,p]of packages){
 files.set(path.join(p.dir,'package.json'),'node_modules/'+name+'/package.json');
 for(const name2 of fs.readdirSync(p.dir))if(/^(license|copying|notice)(\.|$)/i.test(name2)&&fs.statSync(path.join(p.dir,name2)).isFile())files.set(path.join(p.dir,name2),'node_modules/'+name+'/'+name2);
}
// Keep package scope manifests needed for ESM/CJS interpretation, without TS or maps.
for(const file of [...files.keys()]){let dir=path.dirname(file),p=owner(file);while(dir!==p.dir){const manifest=path.join(dir,'package.json');if(fs.existsSync(manifest))files.set(manifest,'node_modules/'+p.data.name+'/'+path.relative(p.dir,manifest).split(path.sep).join('/'));dir=path.dirname(dir);}}
const stage=path.join(root,'.vendor-stage-'+randomUUID()),backup=path.join(root,'.vendor-backup-'+randomUUID());
const safe=p=>{if(path.dirname(path.resolve(p))!==root||!/^\.(vendor-stage|vendor-backup)-[a-f0-9-]+$/.test(path.basename(p)))throw Error('Unsafe staging path');};
safe(stage);safe(backup);
if(fs.existsSync(destination)&&(!fs.lstatSync(destination).isDirectory()||fs.lstatSync(destination).isSymbolicLink()))throw Error('vendor must be an owned, ordinary directory');
fs.mkdirSync(stage);
let moved=false;
try{
 const hashes={};let bytes=0;
 for(const [source,relative]of [...files].sort((a,b)=>a[1].localeCompare(b[1]))){const content=fs.readFileSync(source),target=path.join(stage,relative);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,content);hashes[relative]=createHash('sha256').update(content).digest('hex');bytes+=content.length;}
 const manifest={schema:1,sourcePath:path.win32.normalize(asar),paseoVersion:version,syncedAt:new Date().toISOString(),entries:['@getpaseo/client/dist/daemon-client.js','@getpaseo/client/dist/index.js'],packages:[...packages].map(([name,p])=>({name,version:p.data.version,sourcePath:p.dir})),excludedOptionalPeers:[...excluded],files:hashes};
 fs.writeFileSync(path.join(stage,'VERSION.json'),JSON.stringify(manifest,null,2)+'\n');
 // A full SDK refresh must regenerate the additive pure-rule closure as well.
 const server=pkg('@getpaseo/server',path.join(asar,'package.json'));
 try{syncRules(stage,path.join(server.dir,'dist/server/server/agent'),version);}catch(e){e.ruleSyncFailure=true;throw e;}
 // Validate the copied closure before replacing the currently usable vendor.
 await import(pathToFileURL(path.join(stage,'node_modules/@getpaseo/client/dist/index.js')));
 if(fs.existsSync(destination)){fs.renameSync(destination,backup);moved=true;}
 try{fs.renameSync(stage,destination);}catch(e){if(moved)fs.renameSync(backup,destination);throw e;}
 if(moved)fs.rmSync(backup,{recursive:true});
 console.log(JSON.stringify({paseoVersion:version,packages:packages.size,files:files.size,bytes,destination,excludedOptionalPeers:[...excluded]}));
}catch(e){if(!e.ruleSyncFailure)throw e;console.error('PURE_RULE_SYNC_FAILED: '+e.message+'; SDK/vendor replacement not committed. Old vendor retained.');process.exitCode=42;}finally{if(fs.existsSync(stage))fs.rmSync(stage,{recursive:true});}

function syncRules(targetDirectory=destination,source,sourceVersion){
 sourceVersion??=JSON.parse(fs.readFileSync(path.join(targetDirectory,'VERSION.json'),'utf8')).paseoVersion;
 source??=path.resolve(root,'../../probe/'+(sourceVersion==='0.15.0'?'source':'source-'+sourceVersion)+'/node_modules/@getpaseo/server/dist/server/server/agent');
 const arg=process.argv.indexOf('--rules-source');if(arg>=0){const value=process.argv[arg+1];if(!value||!path.isAbsolute(value))throw Error('--rules-source requires an absolute agent source directory');source=value;}
 const agentPath=path.join(source,'providers/claude/agent.js'),agent=fs.readFileSync(agentPath,'utf8');
 // Balanced extraction is bounded by the next declaration at the same indent.
 const section=(start,end)=>{const a=agent.indexOf(start),b=agent.indexOf(end,a+start.length);if(a<0||b<0)throw Error('Upstream rule boundary changed: '+start);return agent.slice(a,b).trimEnd();};
 const usage=['constructor(initialContextWindowMaxTokens)','streamUsedTokens()','createUsageUpdatedEvent(contextWindowUsedTokens)','buildCompactionUsageEvent(postTokens)'].map(start=>{
  const a=agent.indexOf('    '+start,agent.indexOf('class ClaudeContextUsageState {'));if(a<0)throw Error('Missing '+start);const end=agent.indexOf('\n    }',a)+6;if(end<6)throw Error('Missing method boundary');return agent.slice(a,end);
 }).join('\n');
 const thinking=section('function isClaudeThinkingEffort(value) {','const MAX_RECENT_STDERR_CHARS');
 const setter=section('    async setThinkingOption(thinkingOptionId) {','    async applyOptions(').replace('    async setThinkingOption(', 'export async function setThinkingOption(');
 const metadata=section('function readCompactionMetadata(source) {','function normalizeHistoryBlocks(');
 const func=name=>{const a=agent.indexOf('function '+name+'(');if(a<0)throw Error('Missing pure helper '+name);return agent.slice(a,agent.indexOf('\n}',a)+2);};
 const toObject=func('isObjectRecord')+'\n'+func('toObjectRecord');
 const total=section('function readUsageTokenTotal(usage) {','function readActiveUsageTokens(');
 const added={
  'claude-usage-rules.mjs':toObject+'\n'+total+'\n'+metadata+'\nexport class ClaudeContextUsageState {\n'+usage+'\n}\nexport {readUsageTokenTotal,readCompactionMetadata};\n',
  'claude-thinking-rules.mjs':'import {CLAUDE_DISABLED_THINKING_OPTION_ID,CLAUDE_ULTRACODE_THINKING_OPTION_ID,resolveClaudeDisabledThinkingForModel} from "./claude-model-manifest.mjs";\nimport {THINKING_APPLIES_NEXT_TURN_NOTICE} from "./provider-notices.mjs";\n'+thinking+'\n'+setter+'\nexport {isClaudeThinkingEffort,isClaudeThinkingOption};\n',
  'provider-notices.mjs':fs.readFileSync(path.join(source,'provider-notices.js')),
  'task-state.mjs':fs.readFileSync(path.join(source,'providers/claude/task-state.js')),
  'LICENSE':fs.readFileSync(path.join(destination,'LICENSE')),
 };
 const versionFile=path.join(targetDirectory,'VERSION.json'),manifest=JSON.parse(fs.readFileSync(versionFile,'utf8'));
 const sourceManifest=fs.readFileSync(path.join(source,'providers/claude/model-manifest.js'));
 const pinned=path.join(targetDirectory,'claude-model-manifest.mjs');
 // The pinned vendor manifest is the offline fallback when the installed Paseo
 // app.asar cannot be read. Keep the equality check so a fallback change is an
 // explicit, reviewed upgrade rather than silently following the source tree.
 if(fs.existsSync(pinned)&&!sourceManifest.equals(fs.readFileSync(pinned)))throw Error('Pinned model manifest differs; review upgrade before syncing');
 if(!fs.existsSync(pinned))added['claude-model-manifest.mjs']=sourceManifest;
 manifest.pureRules={source:'Paseo '+sourceVersion+' read-only source',sourceAgentSha256:createHash('sha256').update(agent).digest('hex'),modelManifestSha256:createHash('sha256').update(sourceManifest).digest('hex'),entries:Object.keys(added).filter(n=>n.endsWith('.mjs'))};
 for(const [name,content]of Object.entries(added)){const target=path.join(targetDirectory,name);fs.writeFileSync(target,content);manifest.files[name]=createHash('sha256').update(content).digest('hex');}
 const notice='Paseo '+sourceVersion+' — Copyright Mohamed Boudra. Apache-2.0, see LICENSE.\nPure task-state and provider-notices copied byte-for-byte; usage/compaction and thinking validation/setter extracted verbatim from claude/agent.js via vendor-sync.mjs --rules-only.\nNo provider, query, process startup or API code is included. Source hashes and files are pinned in VERSION.json. Existing claude-model-manifest.mjs is unchanged.\n';
 fs.writeFileSync(path.join(targetDirectory,'NOTICE'),notice);manifest.files.NOTICE=createHash('sha256').update(notice).digest('hex');
 fs.writeFileSync(versionFile,JSON.stringify(manifest,null,2)+'\n');console.log(JSON.stringify({added:Object.keys(added),pureRules:manifest.pureRules}));
}
