import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
import {UsageMapper,modelCapacity} from '../../stage/terminal-chat/usage.mjs';
import {readUsageTokenTotal,ClaudeContextUsageState} from '../../stage/terminal-chat/vendor/claude-usage-rules.mjs';
import {getClaudeManifestModels} from '../../stage/terminal-chat/vendor/claude-model-manifest.mjs';
import {setThinkingOption,isClaudeThinkingEffort} from '../../stage/terminal-chat/vendor/claude-thinking-rules.mjs';
import {THINKING_APPLIES_NEXT_TURN_NOTICE} from '../../stage/terminal-chat/vendor/provider-notices.mjs';
import {ManagedBridge} from '../../stage/terminal-chat/managed-bridge.mjs';
import {ManagedOwner,managedPath} from '../../stage/terminal-chat/managed-owner.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {loadPaseoUpstreamFixture,upstreamServer} from '../helpers/paseo-upstream-fixture.mjs';
import {TranscriptReader} from '../../stage/terminal-chat/plugin/server/reader.mjs';
import {hookSettings} from '../../stage/terminal-chat/hook-settings.mjs';
const tmp=()=>fs.mkdtempSync(path.join(import.meta.dirname,'tmp/m5-3-rules-'));
const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v));};
test('usage samples equal both vendored native algorithms, including output and missing counters',()=>{
 for(const counts of [{input_tokens:2,cache_creation_input_tokens:10,cache_read_input_tokens:20,output_tokens:99},{input_tokens:0,output_tokens:0},{input_tokens:17,output_tokens:4},{input_tokens:0,cache_creation_input_tokens:11,cache_read_input_tokens:100,output_tokens:3}]){
  const native=new ClaudeContextUsageState(200000);native.streamRequestInputUsage={inputTokens:counts.input_tokens??0,cacheCreationInputTokens:counts.cache_creation_input_tokens??0,cacheReadInputTokens:counts.cache_read_input_tokens??0};native.streamRequestOutputTokens=counts.output_tokens??0;
  assert.equal(native.streamUsedTokens(),readUsageTokenTotal(counts));const m=new UsageMapper({model:'claude-opus-4-6'});assert.equal(m.observe({type:'assistant',message:{id:'a',usage:counts}})?.used,native.streamUsedTokens());
 }
 for(const model of getClaudeManifestModels())assert.equal(modelCapacity(model.id),model.contextWindowMaxTokens);
 assert.equal(modelCapacity('unknown-model'),undefined);assert.equal(modelCapacity('claude-opus-4-6[1m]'),1000000);
});
test('compact metadata uses native parser and post-compaction count; missing post count never guessed',()=>{
 const m=new UsageMapper({model:'claude-opus-4-6'});const r={type:'system',subtype:'compact_boundary',uuid:'compact',compactMetadata:{preTokens:99999,postTokens:1530}};
 assert.equal(m.observe(r).used,new ClaudeContextUsageState(200000).buildCompactionUsageEvent(1530).usage.contextWindowUsedTokens);assert.equal(m.observe(r),null);
 assert.equal(m.observe({...r,uuid:'no-post',compactMetadata:{preTokens:99999}}),null);assert.equal(m.snapshot().usage.contextWindowUsedTokens,1530);
});
test('vendor source hashes and extracted bodies remain equal to read-only upstream',()=>{
 const dir=path.resolve(import.meta.dirname,'../../stage/terminal-chat/vendor'),v=JSON.parse(fs.readFileSync(dir+'/VERSION.json')),source=fs.readFileSync(loadPaseoUpstreamFixture().file(upstreamServer+'dist/server/server/agent/providers/claude/agent.js'),'utf8');
 assert.equal(createHash('sha256').update(source).digest('hex'),v.pureRules.sourceAgentSha256);
 for(const name of ['claude-usage-rules.mjs','claude-thinking-rules.mjs']){const copied=fs.readFileSync(dir+'/'+name,'utf8');assert.doesNotMatch(copied,/spawn\(|\.query\(|@anthropic|class ClaudeAgentSession/);}
 for(const name of ['streamUsedTokens','buildCompactionUsageEvent']){const start=source.indexOf('    '+name+'('),end=source.indexOf('\n    }',start)+6;assert(fs.readFileSync(dir+'/claude-usage-rules.mjs','utf8').includes(source.slice(start,end)));}
});
test('native thinking validation and next-turn notice are reused',async()=>{
 for(const level of ['low','medium','high','xhigh','max']){assert(isClaudeThinkingEffort(level));const ctx={config:{model:'claude-opus-4-6',providerOptions:{}},applyEffortToRunningQuery:()=>false,activeForegroundTurnId:'active'};assert.deepEqual(await setThinkingOption.call(ctx,level),THINKING_APPLIES_NEXT_TURN_NOTICE);assert.equal(ctx.config.thinkingOptionId,level);assert.equal(ctx.queryRestartNeeded,true);}
 await assert.rejects(setThinkingOption.call({config:{}},'invalid'),/Unknown thinking option/);
});
test('probe-only opens leave no recovery-access orphan (N-5)',async()=>{
 const directory=tmp();put(directory+'/runtime.json',{managedEnabled:true});const b=new ManagedBridge({directory,runtimeFile:directory+'/runtime.json',log(){}});await b.open('terminal-probe',directory,false);assert(!fs.existsSync(directory+'/recovery-access/terminal-probe.json'));
});
test('reader refuses missing transcript after terminal user input (N-7)',async()=>{
 const directory=tmp(),reader=new TranscriptReader();try{await assert.rejects(reader.poll({sessionId:'s',transcriptPath:directory+'/missing.jsonl',awaitingTranscript:true,userPromptSeen:true}),{code:'ENOENT'});}finally{await reader.close();}
});
test('cleanup lease failure is isolated per recovery item and leaves the owner usable (N-6)',async()=>{
 const directory=tmp(),logs=[];
 for(const suffix of ['first','second'])put(directory+'/managed/terminal-'+suffix+'.json',{state:'archived',terminalAt:'2025-01-01T00:00:00Z'});
 const o=new ManagedOwner({directory,runtime:{},log:(event,data)=>logs.push({event,...data})});
 const open=fs.openSync;fs.openSync=(file,...args)=>{if(String(file).includes('recovery-terminal-'))throw Object.assign(Error('injected recovery lease EACCES'),{code:'EACCES'});return open(file,...args);};
 try{await o.cleanup({bindings:{}},async()=>{});
  assert.equal(logs.filter(r=>r.event==='managed-cleanup-skipped').length,2);
  assert(fs.existsSync(directory+'/managed/terminal-second.json'));
  await o.tick({},[],{bindings:{}},async()=>{});assert(logs.length>=4);
 }finally{fs.openSync=open;}
});
test('managed hook settings are process-only; interaction timeout is exactly 1800s',()=>{
 const s=hookSettings({port:18460,runtimeFile:'D:/test/runtime.json'});assert.equal(s.hooks.PermissionRequest[0].hooks[0].timeout,1800);assert.equal(s.hooks.PreToolUse[0].hooks[0].timeout,1800);assert.equal(s.hooks.PreToolUse[0].matcher,'AskUserQuestion');assert.match(s.hooks.SessionStart[0].hooks[0].command,/register.mjs/);
});
test('explicit running restart exits old terminal then resumes with old Claude session and new effort',async()=>{
 const directory=tmp(),sid='terminal-restart',session='11111111-1111-4111-8111-111111111111',options={...defaults(),effort:'low'};
 const intent={agentId:'a',acpSessionId:sid,pendingOptions:options,activateRequest:'activate',resumeRequest:'resume',restartRequest:'resume'};
 put(directory+'/intents/'+sid+'.json',intent);put(managedPath(directory,sid),{agentId:'a',acpSessionId:sid,cwd:directory,workspaceId:'w',terminalId:'t',runId:'old',state:'running',epoch:1,effectiveOptions:{...options,effort:'high'}});put(directory+'/t.json',{sessionId:session,managedAgentId:'a',managedSessionId:sid,runId:'old'});
 const order=[],o=new ManagedOwner({directory,runtime:{claudePath:process.execPath},log(){}}),state={bindings:{}};
 o.stop=async(_c,b)=>{order.push('exit');b.state='archived';};o.start=async(_c,b)=>{order.push('start');assert.equal(b.claudeSessionId,session);assert.equal(b.pendingOptions.effort,'low');b.state='starting';};
 const c={listTerminals:async()=>({terminals:order.includes('exit')?[]:[{id:'t',workspaceId:'w'}]}),fetchAgent:async()=>({agent:{id:'a',provider:'terminal-claude',persistence:{sessionId:sid},cwd:directory,workspaceId:'w'}})};
 await o.tick(c,[{id:'t',workspaceId:'w'}],state,async()=>{});await o.drain();await o.tick(c,[],state,async()=>{});assert.deepEqual(order,['exit','start']);
});
