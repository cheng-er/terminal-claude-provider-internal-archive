// Pure display-rule refresher for the Paseo-facing vendor directory.
// The Node SDK is no longer extracted from app.asar: sdk/ is built from
// package-lock.json by tools/build-sdk.mjs and committed with the plugin.
// Run with Paseo.exe and ELECTRON_RUN_AS_NODE=1:
//   "C:\Program Files\Paseo\Paseo.exe" vendor-sync.mjs --rules-only
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const asar='C:/Program Files/Paseo/resources/app.asar';
const root=import.meta.dirname,destination=path.join(root,'vendor');
if(!process.argv.includes('--rules-only'))throw Error('SDK extraction retired. Use node tools/build-sdk.mjs to rebuild sdk/ from package-lock.json; vendor-sync.mjs only maintains pure rules with --rules-only.');
if(!process.versions.electron||process.env.ELECTRON_RUN_AS_NODE!=='1')throw Error('Use ELECTRON_RUN_AS_NODE=1 with the installed Paseo.exe');
const version=JSON.parse(fs.readFileSync(path.join(asar,'package.json'),'utf8')).version;
try{syncRules();}catch(e){console.error('PURE_RULE_SYNC_FAILED: '+e.message+'; vendor rules not replaced. Check --rules-source and upstream extraction boundaries.');process.exit(42);}
console.log(JSON.stringify({pureRules:JSON.parse(fs.readFileSync(path.join(destination,'VERSION.json'),'utf8')).pureRules}));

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
 for(const [name,content] of Object.entries(added)){const target=path.join(targetDirectory,name);fs.writeFileSync(target,content);manifest.files[name]=createHash('sha256').update(content).digest('hex');}
 const notice='Paseo '+sourceVersion+' — Copyright Mohamed Boudra. Apache-2.0, see LICENSE.\nPure task-state and provider-notices copied byte-for-byte; usage/compaction and thinking validation/setter extracted verbatim from claude/agent.js via vendor-sync.mjs --rules-only.\nNo provider, query, process startup or API code is included. Source hashes and files are pinned in VERSION.json. Existing claude-model-manifest.mjs is unchanged.\n';
 fs.writeFileSync(path.join(targetDirectory,'NOTICE'),notice);manifest.files.NOTICE=createHash('sha256').update(notice).digest('hex');
 fs.writeFileSync(versionFile,JSON.stringify(manifest,null,2)+'\n');
}
