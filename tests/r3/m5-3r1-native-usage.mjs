// Reviewer repro: compare stage usage.mjs against native Paseo 0.15.0 functions extracted
// verbatim (by line range) from probe/source claude/agent.js + models.js. Read-only.
import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';
const m5=path.resolve(import.meta.dirname,'../..');
const prov=path.join(m5,'probe/source/node_modules/@getpaseo/server/dist/server/server/agent/providers/claude');
const L=fs.readFileSync(path.join(prov,'agent.js'),'utf8').split('\n');
const take=(a,b)=>L.slice(a-1,b).join('\n');
const src=[take(164,169),take(624,630),take(1449,1526),take(1550,1675),take(5020,5043),'return {readUsageTokenTotal,readCompactionMetadata,ClaudeContextUsageState};'].join('\n');
const N=new Function(src)();
const {getClaudeContextWindowMaxTokens}=await import(pathToFileURL(path.join(prov,'models.js')));
const {UsageMapper,modelCapacity}=await import(pathToFileURL(path.join(m5,'stage/terminal-chat/usage.mjs')));
const rows=[];const cmp=(name,ours,native)=>{const ok=JSON.stringify(ours)===JSON.stringify(native);rows.push({name,ok,ours,native});};
// Native stream path for one request: message_start(input usage) then message_delta(output + optional input).
const nativeStream=(model,usage)=>{const s=new N.ClaudeContextUsageState(getClaudeContextWindowMaxTokens(model));s.beginTurn();const {output_tokens,...input}=usage;let e=s.buildStreamUsageEvent({type:'message_start',message:{usage:input}});const e2=s.buildStreamUsageEvent({type:'message_delta',usage:{output_tokens}});e=e2??e;return e?{used:e.usage.contextWindowUsedTokens,size:e.usage.contextWindowMaxTokens}:null;};
const ours=(model,usage,startModel)=>{const m=new UsageMapper({getModel:()=>startModel});const u=m.observe({type:'assistant',uuid:'u1',message:{id:'msg_1',model,usage}});return u?{used:u.used,size:u.size}:null;};
const full={input_tokens:1200,cache_creation_input_tokens:300,cache_read_input_tokens:45000,output_tokens:800};
for(const model of ['claude-opus-4-6','claude-opus-4-6[1m]','claude-sonnet-4-6','claude-sonnet-4-6[1m]','claude-opus-5','claude-haiku-4-5','claude-haiku-4-5-20251001','claude-sonnet-4-5[1m]','claude-sonnet-4-5-20250929[1m]','claude-opus-4-5[1m]','opus[1m]','claude-3-7-sonnet-20250219','unknown-model'])
 cmp('full/'+model,ours(model,full),nativeStream(model,full));
cmp('capacity table: opus-4-6[1m]',modelCapacity('claude-opus-4-6[1m]'),getClaudeContextWindowMaxTokens('claude-opus-4-6[1m]'));
for(const [k,u] of Object.entries({noCacheCreate:{input_tokens:10,cache_read_input_tokens:20,output_tokens:5},noCacheRead:{input_tokens:10,cache_creation_input_tokens:20,output_tokens:5},noOutput:{input_tokens:10,cache_creation_input_tokens:1,cache_read_input_tokens:2},noInput:{cache_read_input_tokens:20,output_tokens:5},allZero:{input_tokens:0,cache_creation_input_tokens:0,cache_read_input_tokens:0,output_tokens:0}}))
 cmp('missing/'+k,ours('claude-opus-4-6',u),nativeStream('claude-opus-4-6',{output_tokens:undefined,...u}));
// Start-option model precedence: ours uses launch model first; native uses config.model at start.
cmp('startModel 1m wins over record model',ours('claude-opus-4-6',full,'claude-opus-4-6[1m]'),nativeStream('claude-opus-4-6[1m]',full));
// Compaction before/after.
const compactRec=post=>({type:'system',subtype:'compact_boundary',uuid:'c-'+String(post),compactMetadata:{trigger:'auto',preTokens:180000,...(post===undefined?{}:{postTokens:post})}});
for(const post of [21000,0,undefined]){
 const m=new UsageMapper({getModel:()=> 'claude-opus-4-6'});const before=m.observe({type:'assistant',uuid:'a',message:{id:'msg_a',usage:full}});const after=m.observe(compactRec(post));
 const s=new N.ClaudeContextUsageState(getClaudeContextWindowMaxTokens('claude-opus-4-6'));s.beginTurn();s.buildStreamUsageEvent({type:'message_start',message:{usage:{input_tokens:1200,cache_creation_input_tokens:300,cache_read_input_tokens:45000}}});const nb=s.buildStreamUsageEvent({type:'message_delta',usage:{output_tokens:800}});
 const na=s.buildCompactionUsageEvent(N.readCompactionMetadata(compactRec(post))?.postTokens);
 cmp('compact before post='+post,{used:before.used,size:before.size},{used:nb.usage.contextWindowUsedTokens,size:nb.usage.contextWindowMaxTokens});
 cmp('compact after post='+post,after?{used:after.used,size:after.size}:'NO_UPDATE',na.usage.contextWindowUsedTokens===undefined?{size:na.usage.contextWindowMaxTokens,used:'(absent: native clears used)'}:{used:na.usage.contextWindowUsedTokens,size:na.usage.contextWindowMaxTokens});
}
const out=path.join(m5,'logs/m5-3r1-native-usage.json');fs.writeFileSync(out,JSON.stringify({at:new Date().toISOString(),pass:rows.filter(r=>r.ok).length,fail:rows.filter(r=>!r.ok).length,rows},null,1));
for(const r of rows)console.log((r.ok?'OK  ':'DIFF')+' '+r.name+' ours='+JSON.stringify(r.ours)+' native='+JSON.stringify(r.native));
console.log('pass',rows.filter(r=>r.ok).length,'diff',rows.filter(r=>!r.ok).length,'->',out);
