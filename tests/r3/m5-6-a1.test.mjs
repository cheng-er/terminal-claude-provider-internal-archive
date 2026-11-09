import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {Normalizer} from '../../stage/terminal-chat/plugin/server/parser.mjs';
import {bridgeHarness,waitFor} from './m5-3f-bridge-harness.mjs';
const body=Array.from({length:16},(_,i)=>`第 ${i+1} 行：`+'完整长消息。'.repeat(18)).join('\n');
const wrap=s=>'\n\n<pasted_content id="b079">\n'+s+'\n</pasted_content id="b079">\n';
async function fixture(t){const directory=fs.mkdtempSync(path.join(process.env.TEMP,'m5-6-a1-')),file=directory+'/transcript.jsonl';fs.writeFileSync(file,'');const q=new DeliveryQueue({directory,terminalId:'t',runId:'r',emit(){},inspect(){},write(){}});q.kick=()=>{};t.after(async()=>{await q.close();fs.rmSync(directory,{recursive:true,force:true});});const e={id:'long',display:body,body,sessionId:'s',transcriptPath:file,startOffset:0,state:'verifying'};q.state.entries=[e];return {q,e,file};}
test('M5-6 A1 exact whole pasted wrapper is delivered',async t=>{const {q,e,file}=await fixture(t);fs.writeFileSync(file,JSON.stringify({type:'user',uuid:'receipt',sessionId:'s',message:{content:wrap(body)}})+'\n');assert(q.match(e));assert.equal(e.state,'delivered');});
test('M5-6 A1 different partial mismatched and nested wrappers cannot match',async t=>{const {q,e,file}=await fixture(t);for(const content of [wrap(body+'extra'),'prefix'+wrap(body),wrap(body)+'suffix',wrap(body.slice(1)),wrap(wrap(body)),wrap(body).replace('</pasted_content id="b079">','</pasted_content id="other">')]){fs.writeFileSync(file,JSON.stringify({type:'user',uuid:'receipt',sessionId:'s',message:{content}})+'\n');assert.equal(q.match(e),false);}});
test('M5-6 A1 transcript-only timeline shows original text on live and replay',()=>{const r={type:'user',uuid:'receipt',sessionId:'s',message:{content:wrap(body)}};for(const n of [new Normalizer(),new Normalizer()]){n.accept(r);n.accept(r);assert.equal(n.rows.length,1);assert.equal(n.rows[0].text,body);}});
test('M5-6 A1 actual bridge live and reload emit one unwrapped user bubble',async t=>{
 const h=await bridgeHarness(t,{configure:({dist})=>{const file=dist+'/daemon-client.js';fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('content:this.body','content:"\\n\\n<pasted_content id=\\"b079\\">\\n"+this.body+"\\n</pasted_content id=\\"b079\\">\\n"'));return [];}});
 h.send({jsonrpc:'2.0',id:40,method:'session/prompt',params:{sessionId:h.sid,messageId:'long',prompt:[{type:'text',text:body}]}});
 await waitFor(()=>JSON.parse(fs.readFileSync(h.dir+'/delivery/'+h.reg.runId+'.json','utf8')).entries.some(e=>e.id==='long'&&e.state==='delivered'),8000);assert(!h.messages.some(m=>m.params?.update?.toolCallId==='delivery-long'));
 assert.equal(h.messages.filter(m=>m.params?.update?.sessionUpdate==='user_message_chunk'&&m.params.update.content.text===body).length,0,'native prompt already owns live user bubble');
 const ledger=JSON.parse(fs.readFileSync(h.dir+'/delivery/hidden-run.json','utf8')),receipt=JSON.parse(fs.readFileSync(h.file,'utf8').trim().split('\n').at(-1));
 const cold=await bridgeHarness(t,{configure:({dir})=>{const reg=JSON.parse(fs.readFileSync(dir+'/hidden.json','utf8'));receipt.sessionId=reg.sessionId;ledger.entries.forEach(e=>{e.sessionId=reg.sessionId;e.transcriptPath=dir+'/transcript.jsonl';});fs.mkdirSync(dir+'/delivery',{recursive:true});fs.writeFileSync(dir+'/delivery/hidden-run.json',JSON.stringify(ledger));fs.appendFileSync(dir+'/transcript.jsonl',JSON.stringify(receipt)+'\n');return [];}});
 await waitFor(()=>cold.messages.some(m=>m.params?.update?.messageId==='long'));
 const rows=cold.messages.filter(m=>m.params?.update?.sessionUpdate==='user_message_chunk');assert.deepEqual(rows.map(m=>m.params.update.content.text),[body]);assert(!JSON.stringify(rows).includes('pasted_content'));
});
