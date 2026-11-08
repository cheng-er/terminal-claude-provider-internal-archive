import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {sha256} from './manifest.mjs';
export function checkedBranch(contract,branch){assert(contract.allowed.includes(branch),'Branch outside allowed set: '+branch);return branch;}
const lines=file=>fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
export function transportAnalysis(root,receipt){
 const events=[],traces=[];for(const name of fs.readdirSync(root).filter(n=>/^boundary-\d+\.ndjson$/.test(n))){const file=path.join(root,name);traces.push({path:name,sha256:sha256(fs.readFileSync(file))});events.push(...lines(file).map((e,i)=>({...e,trace:name,line:i+1})));}
 events.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
 const created=new Set(events.filter(e=>e.type==='terminal-created'&&e.terminalId).map(e=>e.terminalId)),kills=events.filter(e=>e.type==='transport'&&e.method==='killTerminal'),fakes=[];
 const dir=path.join(root,'evidence/test-logs');if(fs.existsSync(dir))for(const name of fs.readdirSync(dir).filter(n=>/^fake-.*\.ndjson$/.test(n))){const ev=lines(path.join(dir,name)),ready=ev.find(e=>e.event==='ready');if(!ready)continue;const scene=receipt.runs.find(r=>ready.at>=Date.parse(r.start)&&ready.at<=Date.parse(r.end)),exit=ev.find(e=>e.event==='exit');fakes.push({terminalId:ready.terminalId,readyAt:ready.at,caseId:scene?.caseId??path.basename(scene?.log??'environment'),fakeTrace:'evidence/test-logs/'+name,fakeHash:sha256(fs.readFileSync(path.join(dir,name))),exitAt:exit?.at??null,firstSubmit:ev.find(e=>e.event==='submit'&&e.text!=='/exit')?.text??null,submits:ev.filter(e=>e.event==='submit').map(e=>({text:e.text,at:e.at}))});}
 for(const fake of fakes){const name=path.basename(fake.fakeTrace).replace(/^fake-/,'').replace(/\.ndjson$/,''),file=path.join(root,'evidence/registry/launch',name+'.exit.json');fake.fakeExitAt=fake.exitAt;fake.exitAt=null;if(fs.existsSync(file)){const exit=JSON.parse(fs.readFileSync(file,'utf8'));fake.exitReceipt={path:path.relative(root,file),sha256:sha256(fs.readFileSync(file)),...exit};if(exit.code===0&&fake.fakeExitAt!==null)fake.exitAt=Date.parse(exit.exitedAt);}}
 fakes.sort((a,b)=>a.readyAt-b.readyAt);const seq={};for(const f of fakes){f.key=f.caseId+':'+(seq[f.caseId]=(seq[f.caseId]??0)+1);f.kills=kills.filter(e=>e.args[0]===f.terminalId).map(e=>({at:Date.parse(e.at),trace:e.trace,line:e.line,stack:e.stack??null}));f.cleanupBranch=f.kills.length?(f.exitAt!==null&&f.exitAt<=f.kills[0].at?'natural-exit-conditional-kill':'forced-kill'):(f.exitAt!==null?'natural-exit-no-kill':'no-kill');}
 const repeated=[...new Set(kills.map(e=>e.args[0]))].filter(id=>kills.filter(e=>e.args[0]===id).length>1),unowned=kills.filter(e=>!created.has(e.args[0])).map(e=>({terminalId:e.args[0],trace:e.trace,line:e.line}));
 return {schemaVersion:1,traces,createdTerminalIds:[...created],kills:kills.map(e=>({terminalId:e.args[0],at:Date.parse(e.at),trace:e.trace,line:e.line,stack:e.stack??null})),terminals:fakes,checks:{noRepeatedKill:{pass:repeated.length===0,failures:repeated},allKillsOwned:{pass:unowned.length===0,failures:unowned}},ok:repeated.length===0&&unowned.length===0};
}
export function branchEvidence(root,receipt,catalog,transport){
 const records=[];for(const r of receipt.runs){const contract=catalog.branchContracts?.[r.caseId];if(!contract)continue;assert(r.sceneEvidence,'Branch evidence missing '+r.caseId);const file=path.join(root,'evidence',path.basename(r.sceneEvidence)),data=JSON.parse(fs.readFileSync(file,'utf8'));
  if(contract.kind==='queued-takeover'){
   const branch=checkedBranch(contract,data.facts?.migratedQueued?.state),submits=transport.terminals.flatMap(t=>t.submits).filter(s=>s.text==='F queued before takeover').length;assert.equal(submits,branch==='delivered'?1:0,'Queued branch/raw submit mismatch');records.push({caseId:r.caseId,kind:contract.kind,allowed:contract.allowed,branch,submitCount:submits,evidence:path.relative(root,file),sha256:sha256(fs.readFileSync(file))});
  }else if(contract.kind==='composer-interjection')for(const c of data.facts?.cases??[]){const branch=checkedBranch(contract,c.neededCardAnswer?'card-pending-manual-answer':c.autoDelivered?'auto-delivered':'settled-before-delivery');assert(!c.neededCardAnswer||!c.autoDelivered);records.push({caseId:r.caseId,kind:c.kind,allowed:contract.allowed,branch,neededCardAnswer:c.neededCardAnswer,autoDelivered:c.autoDelivered,finalState:c.finalState,evidence:path.relative(root,file),sha256:sha256(fs.readFileSync(file))});}
 }
 const cleanupContract=catalog.cleanupBranchContract;assert(cleanupContract?.allowed?.length);for(const t of transport.terminals)records.push({caseId:t.caseId,terminalKey:t.key,terminalId:t.terminalId,kind:'terminal-cleanup',allowed:cleanupContract.allowed,branch:checkedBranch(cleanupContract,t.cleanupBranch),exitAt:t.exitAt,kills:t.kills,evidence:t.fakeTrace,sha256:t.fakeHash});
 return {ok:true,records};
}
