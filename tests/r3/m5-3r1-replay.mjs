// Read live ledger/transcripts; temporary copies remain in tests/r3/tmp.
import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';import {pathToFileURL} from 'node:url';
const root=path.resolve(import.meta.dirname,'../..'),live='D:/CCSwitch/RemoteAgent/terminal-chat-state/terminal-chat-registry';
const modules={baseline:'D:/CCSwitch/RemoteAgent/terminal-chat/streaming.mjs',before:import.meta.dirname+'/m5-3r1-before-streaming.mjs',after:root+'/stage/terminal-chat/streaming.mjs'},impls={};for(const [name,file]of Object.entries(modules))impls[name]=(await import(pathToFileURL(file))).Streaming;
const rows=[];
for(const name of fs.readdirSync(live+'/streams').filter(n=>/^[^.]+\.[^.]+\.ndjson$/.test(n))){
 const [terminalId,runId]=name.replace(/\.ndjson$/,'').split('.');let reg;for(const file of [live+'/runs/'+terminalId+'.'+runId+'.json',live+'/'+terminalId+'.json']){try{const r=JSON.parse(fs.readFileSync(file));if(r.runId===runId){reg=r;break;}}catch{}}
 if(!reg)continue;const events=fs.readFileSync(live+'/streams/'+name,'utf8'),records=(reg.sessions??[]).flatMap(s=>{try{return fs.readFileSync(s.transcriptPath,'utf8').split('\n').flatMap(l=>{try{return[JSON.parse(l)];}catch{return[];}});}catch{return[];}}),firstAt=Math.min(...events.split('\n').flatMap(l=>{try{const r=JSON.parse(l);return r.hook_event_name==='MessageDisplay'?[r.receivedAt]:[];}catch{return[];}}));
 const ledgerChunks=new Map();for(const l of events.split('\n')){let e;try{e=JSON.parse(l);}catch{continue;}if(e.hook_event_name==='MessageDisplay'){const k=e.session_id+':'+e.turn_id+':'+e.message_id;if(!ledgerChunks.has(k))ledgerChunks.set(k,new Map());ledgerChunks.get(k).set(e.index,e.delta);}}
 const ledgerText=new Map([...ledgerChunks].map(([k,chunks])=>[k,[...chunks].sort((a,b)=>a[0]-b[0]).map(([,text])=>text).join('')]));
 const row={run:runId.slice(0,8)};
 for(const [label,Streaming]of Object.entries(impls))for(const order of ['stream-first','transcript-first']){
  const tmp=path.join(import.meta.dirname,'tmp','m5-3r1-replay-'+randomUUID());fs.mkdirSync(tmp+'/streams',{recursive:true});const file=tmp+'/streams/'+name;fs.writeFileSync(file,order==='stream-first'?events:'');
  const output=[],s=new Streaming({directory:tmp,terminalId,runId,emit:u=>output.push(u),activity:{hook(){}}});s.poll();let unmatched=0,matched=0;const relevant=records.filter(r=>r.type==='assistant'&&!r.isSidechain&&Array.isArray(r.message?.content)&&r.message.content.some(b=>b.type==='text'&&b.text)&&Date.parse(r.timestamp)>=firstAt-1000);
  const diagnostics=[];for(const r of relevant){if(s.transcript(r))matched++;else{unmatched++;if(order==='stream-first'){const text=r.message.content.filter(b=>b.type==='text').map(b=>b.text??'').join('');diagnostics.push({length:text.length,sameApiRecords:relevant.filter(x=>x.message.id===r.message.id).length,sameUuidRecords:relevant.filter(x=>x.uuid===r.uuid).length,hasIdenticalStream:[...ledgerText.values()].includes(text)});}}}
  if(order==='transcript-first'){fs.writeFileSync(file,events);s.poll();}
  const canonical= relevant.map(r=>r.message.content.filter(b=>b.type==='text').map(b=>b.text??'').join(''));
  const emittedByMessage=new Map();for(const u of output)emittedByMessage.set(u.messageId,(emittedByMessage.get(u.messageId)??'')+u.content.text);
  const duplicates=order==='stream-first'?diagnostics.length?diagnostics.filter(r=>r.hasIdenticalStream).length:0:[...emittedByMessage.values()].filter(t=>canonical.includes(t)).length;
  const mismapped=relevant.filter(r=>s.mapping[r.uuid]&&ledgerText.has(s.mapping[r.uuid])&&ledgerText.get(s.mapping[r.uuid])!==r.message.content.filter(b=>b.type==='text').map(b=>b.text??'').join('')).length;
  row[label+'/'+order]={records:relevant.length,matched,publishedAlongsideStream:order==='stream-first'?unmatched:output.length,duplicateMessages:duplicates,mismapped,unconfirmed:s.messages.size,...(label==='after'&&diagnostics.length?{diagnostics}:{})};
  const target=fs.realpathSync(tmp),parent=fs.realpathSync(path.join(import.meta.dirname,'tmp'));if(!target.startsWith(parent+path.sep))throw Error('Unsafe temp cleanup');fs.rmSync(target,{recursive:true});
 }
 rows.push(row);
}
fs.writeFileSync(root+'/logs/m5-3r1-replay.json',JSON.stringify({rows},null,2));console.log(JSON.stringify(rows));
if(rows.some(r=>r['after/stream-first'].duplicateMessages||r['after/transcript-first'].duplicateMessages||r['after/stream-first'].mismapped||r['after/transcript-first'].mismapped))process.exitCode=1;
