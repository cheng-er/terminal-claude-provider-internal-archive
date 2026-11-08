import fs from 'node:fs';
import path from 'node:path';
import {sha256} from './support/manifest.mjs';
const start='\x1b[200~',end='\x1b[201~';
const rows=file=>fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
// Evidence is derived from the original boundary calls and raw OS chunks, with
// source line/byte offsets retained. It does not infer submission from receipts.
export function inputUnitProof(m){
 const root=path.dirname(m.manifestFile),failures=[],units=[],sources=[],nonDeliveryControls=[];
 const terminals=m.transportAnalysis?.terminals??[],calls=[];
 for(const name of fs.readdirSync(root).filter(n=>/^boundary-\d+\.ndjson$/.test(n))){
  const file=path.join(root,name);sources.push({file:name,sha256:sha256(fs.readFileSync(file))});
  rows(file).forEach((e,i)=>{if(e.type==='transport'&&e.method==='sendTerminalInput')calls.push({...e,trace:name,line:i+1});});
 }
 calls.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
 const nonFake=calls.filter(c=>!terminals.some(t=>t.terminalId===c.args[0]));
 if(nonFake.length){
  const scene=m.runs.find(r=>r.file==='m5-3f-rv-e2e.mjs'),file=scene?.sceneEvidence&&path.join(root,'evidence',path.basename(scene.sceneEvidence));
  const evidence=file&&fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):null;
  const valid=scene?.exitCode===0&&scene.proof?.checked.includes('viewer input not forwarded')&&sha256(fs.readFileSync(file))===scene.sceneHash&&m.transportAnalysis.createdTerminalIds.includes(evidence?.facts?.viewer?.id)&&nonFake.every(c=>c.args[0]===evidence.facts.viewer.id&&Date.parse(c.at)>=Date.parse(scene.start)&&Date.parse(c.at)<=Date.parse(scene.end))&&JSON.stringify(nonFake.map(c=>c.args[1]?.data))===JSON.stringify(['typed-in-viewer','\r','\x1b']);
  if(valid)for(const c of nonFake)nonDeliveryControls.push({kind:'fixture-readonly-viewer-probe',terminalId:c.args[0],data:c.args[1].data,trace:c.trace,line:c.line,evidence:path.relative(root,file),evidenceHash:scene.sceneHash,proof:scene.proof});
  else failures.push('Unproven SDK input outside owned fake PTY');
 }
 for(const c of calls)if((c.args[1]?.data??'').startsWith(start)&&!terminals.some(t=>t.terminalId===c.args[0]))failures.push('SDK paste has no owned fake trace '+c.args[0]);
 for(const terminal of terminals){
  const file=path.join(root,terminal.fakeTrace),events=rows(file),chunks=events.filter(e=>e.event==='input');
  const raw=chunks.map(e=>e.data).join(''),received=[];let offset=0;
  while((offset=raw.indexOf(start,offset))>=0){
   const stop=raw.indexOf(end,offset+start.length);
   if(stop<0){failures.push(terminal.key+' incomplete raw paste');break;}
   let enterCount=0;while(raw[stop+end.length+enterCount]==='\r')enterCount++;
   received.push({frame:raw.slice(offset,stop+end.length),offset,enterOffset:stop+end.length,enterCount,Enter:enterCount>=1});offset=stop+end.length;
  }
  const sent=calls.filter(c=>c.args[0]===terminal.terminalId),usedEnters=new Set(),draftRecoveryOffsets=new Set(),unitReceivers=[];let nextReceived=0;
  for(let i=0;i<sent.length;i++){
   const c=sent[i],data=c.args[1]?.data??'';if(!data.startsWith(start))continue;
   const stop=data.indexOf(end),frame=stop<0?data:data.slice(0,stop+end.length),tail=data.slice(frame.length);
   const scene=m.runs.find(r=>r.caseId===terminal.caseId);
   const manualExitFiles=['m5-3g-r2-takeover-scenes.mjs','m5-3g-r2-visible-timeout.mjs','m5-3g-r2-notice-scenes.mjs'];
   const combined=data==='\x1b[200~/exit\x1b[201~\r'&&manualExitFiles.includes(scene?.file),complete=stop>=0&&(tail===''||combined);
   const enter=combined?c:sent[i+1],oneEnter=combined||tail===''&&enter?.args[1]?.data==='\r';
   if(oneEnter)usedEnters.add(combined?i:i+1);
   const found=received[nextReceived]?.frame===frame?nextReceived:-1;
   const receiver=received[found];if(found>=0)nextReceived=found+1;
   let body=frame.slice(start.length,-end.length),canonical=body.replace(/[A-Z]:[^\r\n]*?[/\\]attachments[/\\][^\r\n]*?\.png/g,'<attachment.png>');
   const resume=body.match(/^\/resume ([a-f0-9-]{36})$/);
   if(resume){const receipt=events.find(e=>e.event==='session-switched'&&e.sessionId===resume[1]&&e.at>=Date.parse(c.at));if(receipt)canonical='/resume <confirmed-switch>';else failures.push(terminal.key+' resume receipt missing');}
   const pass=complete&&oneEnter&&!!receiver?.Enter;
   if(!pass)failures.push(terminal.key+' unit '+units.length+' frame/order/Enter mismatch');
   units.push({terminalKey:terminal.key,ordinal:units.filter(u=>u.terminalKey===terminal.key).length+1,origin:combined?'existing-fixture-combined-exit':'separate-SDK-writes',fixtureSource:combined?scene.file:null,combined,bodyHash:sha256(body),canonicalBodyHash:sha256(canonical),queuedTakeover:body==='F queued before takeover',frameBytes:Buffer.byteLength(frame),sdkPaste:{trace:c.trace,line:c.line,at:c.at},sdkEnter:oneEnter?{trace:enter.trace,line:enter.line,at:enter.at}:null,rawTrace:terminal.fakeTrace,rawHash:sha256(fs.readFileSync(file)),rawPasteByteOffset:receiver?Buffer.byteLength(raw.slice(0,receiver.offset)):null,rawEnterByteOffset:receiver?Buffer.byteLength(raw.slice(0,receiver.enterOffset)):null,rawEnterCount:receiver?.enterCount??0,EnterCount:oneEnter&&receiver?.Enter?1:0,pass});
   unitReceivers.push({unit:units.at(-1),receiver});
  }
  sent.forEach((c,i)=>{if(c.args[1]?.data!=='\r'||usedEnters.has(i))return;
   const scene=m.runs.find(r=>r.caseId===terminal.caseId),at=Date.parse(c.at),raw=events.find(e=>e.event==='input'&&e.data==='\r'&&e.at>=at&&e.at-at<1000);
   const recovery=scene?.file==='m5-3g-r2-exitdraft.mjs'&&scene.exitCode===0&&scene.proof?.checked.includes('draft recovery sends Enter only')&&scene.proof?.checked.includes('exit submitted once')&&!sent.some(s=>(s.args[1]?.data??'').includes(start+'/exit'+end))&&raw;
   if(recovery){const bodyHash=sha256('/exit'),offset=chunks.slice(0,chunks.indexOf(raw)).reduce((n,e)=>n+e.data.length,0);if(draftRecoveryOffsets.size!==0){failures.push(terminal.key+' more than one draft recovery Enter');return;}draftRecoveryOffsets.add(offset);units.push({terminalKey:terminal.key,ordinal:units.filter(u=>u.terminalKey===terminal.key).length+1,origin:'preexisting-draft-recovery',fixtureSource:scene.file,bodyHash,canonicalBodyHash:bodyHash,queuedTakeover:false,frameBytes:0,sdkPaste:null,sdkEnter:{trace:c.trace,line:c.line,at:c.at},rawTrace:terminal.fakeTrace,rawHash:sha256(fs.readFileSync(file)),rawEnterEvent:events.indexOf(raw)+1,rawEnterByteOffset:Buffer.byteLength(chunks.slice(0,chunks.indexOf(raw)).map(e=>e.data).join('')),EnterCount:1,pass:true,proof:scene.proof});}
   else failures.push(terminal.key+' extra/unpaired SDK Enter '+c.trace+':'+c.line);
  });
  // A fixture can insert a preexisting /exit draft without new OS input. Its
  // later, independently proven Enter remains adjacent in the concatenation;
  // assign that exact raw byte to the recovery unit, not the earlier paste.
  for(const {unit,receiver}of unitReceivers){if(!receiver)continue;const separate=[];let count=0;for(let i=0;i<receiver.enterCount;i++){const at=receiver.enterOffset+i;if(draftRecoveryOffsets.has(at))separate.push(Buffer.byteLength(raw.slice(0,at)));else count++;}unit.rawFollowingEnterCount=receiver.enterCount;unit.independentDraftRecoveryByteOffsets=separate;unit.rawEnterCount=count;if(count!==1){unit.pass=false;unit.EnterCount=0;failures.push(terminal.key+' raw Enter count '+count+' after paste');}}
  if(nextReceived!==received.length)failures.push(terminal.key+' unmatched raw PTY paste frames');
  sent.forEach(c=>{const data=c.args[1]?.data??'';if(!data.startsWith(start)&&data!=='\r'&&data.includes('\r'))failures.push(terminal.key+' unframed SDK Enter bytes '+c.trace+':'+c.line);});
 }
 for(const c of calls.filter(c=>terminals.some(t=>t.terminalId===c.args[0])&&c.args[1]?.data==='\x1b'))nonDeliveryControls.push({kind:'escape',terminalId:c.args[0],data:'\x1b',trace:c.trace,line:c.line});
 const key=c=>c.trace+':'+c.line,accounted=new Set([...units.flatMap(u=>[u.sdkPaste,u.sdkEnter].filter(Boolean)),...nonDeliveryControls].map(key));
 for(const c of calls)if(!accounted.has(key(c)))failures.push('Unaccounted SDK input '+key(c));
 const sdkEnter=calls.reduce((n,c)=>n+(c.args[1]?.data?.split('\r').length-1||0),0),unitEnter=units.reduce((n,u)=>n+u.EnterCount,0),probeEnter=nonDeliveryControls.reduce((n,c)=>n+c.data.split('\r').length-1,0),enterAccounting={sdk:sdkEnter,deliveryAndRecovery:unitEnter,readonlyProbe:probeEnter,pass:sdkEnter===unitEnter+probeEnter};
 if(!enterAccounting.pass)failures.push('SDK Enter total not fully assigned to units/verified readonly probe');
 return {manifest:m.manifestFile,sources,units,nonDeliveryControls,enterAccounting,failures,passed:failures.length===0,scope:'Every SDK input call is assigned to a complete paste/Enter unit, a proven preexisting draft recovery, an Escape, or the exact fixture readonly-viewer negative probe. Product frames and their single Enter are traced into raw fake PTY OS input. Browser input remains separate.'};
}
