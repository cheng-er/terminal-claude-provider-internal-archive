import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {UsageMapper} from '../../stage/terminal-chat/usage.mjs';import {ClaudeContextUsageState} from '../../stage/terminal-chat/vendor/claude-usage-rules.mjs';
const root=path.resolve(import.meta.dirname,'../..'),evidence=JSON.parse(fs.readFileSync(root+'/logs/m5-3-compact-evidence.json')),samples=[];
for(const [i,r]of evidence.records.entries()){
 const post=r.tokens.postTokens;if(post===undefined)continue;
 const expected=new ClaudeContextUsageState(200000).buildCompactionUsageEvent(post).usage.contextWindowUsedTokens;
 const actual=new UsageMapper({model:'claude-opus-4-6'}).observe({type:'system',subtype:'compact_boundary',uuid:'real-compact-'+i,compactMetadata:r.tokens}).used;
 assert.equal(actual,expected);samples.push({file:r.file,postTokens:post,expected,actual});
}
assert(samples.length>0);
const lines=fs.readFileSync(root+'/paseo-home-r4/daemon.log','utf8').split('\n').flatMap(l=>{try{return[JSON.parse(l)];}catch{return[];}}),isolation=lines.filter(r=>r.msg==='M5 isolation enforced').at(-1);
assert(isolation);const current=lines.filter(r=>r.pid===isolation.pid),bad=current.filter(r=>r.provider==='claude'||/Loaded plugin/.test(r.msg??'')||r.pluginId==='claude-usage-source'||r.provider==='opencode');assert.equal(bad.length,0);
const config=JSON.parse(fs.readFileSync(root+'/paseo-home-r4/config.json'));assert.equal(config.agents.providers.claude.enabled,false);assert.equal(config.pluginsEnabled,false);assert.equal(config.daemon.usage.enabled,false);
const priorDiscovery=lines.filter(r=>r.module==='agent'&&r.provider==='opencode'&&r.pid===8796).map(r=>({time:r.time,pid:r.pid,port:r.port,msg:r.msg,refCount:r.refCount,code:r.code}));
const result={compactComparisons:samples,isolation,currentDaemonPid:isolation.pid,forbiddenActivity:bad.length,builtinProvidersDisabled:Object.entries(config.agents.providers).filter(([,v])=>v.enabled===false).map(([k])=>k),priorDiscovery};
fs.writeFileSync(root+'/logs/m5-3-final-evidence.json',JSON.stringify(result,null,2));console.log(JSON.stringify({compactComparisons:samples.length,currentDaemonPid:isolation.pid,forbiddenActivity:bad.length,priorDiscovery}));
