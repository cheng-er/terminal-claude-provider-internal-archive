import fs from 'node:fs';import path from 'node:path';
const m=path.resolve(import.meta.dirname,'..'),file='C:/Users/程环宇/.claude/projects/D--CCSwitch/b52a4b6c-f3b5-4cf2-b889-00fd39479bb2.jsonl';
const input=fs.readFileSync(file,'utf8').split('\n').slice(2792,2799).map(JSON.parse);
if(input.length!==7||input[0].message?.content!=='/compact'||input[2].subtype!=='compact_boundary')throw Error('Requested source lines changed');
const records=input.map((r,i)=>{
 const out={type:r.type,uuid:'compact-real-'+i,sessionId:'compact-session',timestamp:new Date(Date.UTC(2026,0,1,0,0,i)).toISOString()};
 for(const k of ['subtype','isMeta','isCompactSummary','isSidechain','isVisibleInTranscriptOnly'])if(k in r)out[k]=r[k];
 if(r.compactMetadata)out.compactMetadata={trigger:r.compactMetadata.trigger,preTokens:r.compactMetadata.preTokens,postTokens:r.compactMetadata.postTokens};
 let content=i===0?'/compact':r.subtype==='compact_boundary'?'Conversation compacted':r.isCompactSummary?'placeholder compact summary':r.isMeta?'<local-command-caveat>placeholder caveat</local-command-caveat>':i===5?'<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>':i===6?'<local-command-stdout>\u001b[2mCompacted (ctrl+o to see full summary)\u001b[22m</local-command-stdout>':undefined;
 if(r.message)out.message={role:r.message.role,content};else if(content!==undefined)out.content=content;
 return out;
});
fs.writeFileSync(path.join(m,'tests/r3/fixtures/m5-5b-real-compact.json'),JSON.stringify(records,null,2));fs.writeFileSync(path.join(m,'logs/m5-5b-real-compact-origin.json'),JSON.stringify({source:'requested main transcript lines 2793-2799',recordTypes:records.map(r=>[r.type,r.subtype??null]),redaction:'Only parser-relevant structural fields retained; UUID/session/time normalized and all private text replaced.',preTokens:records[2].compactMetadata.preTokens},null,2));console.log(JSON.stringify({records:records.length,preTokens:records[2].compactMetadata.preTokens}));
