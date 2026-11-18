import fs from 'node:fs';
import path from 'node:path';
import {canonicalPath,sha} from './platform.mjs';

const empty=sha(Buffer.alloc(0));
const namePattern=/^terminal-chat-bridge-([a-f0-9]{8})-(\d+)\.ndjson$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const epochTicks=621355968000000000n;
// Windows birthtime rounded down to milliseconds can still lead Date.now() by 1 ms.
const observedAtToleranceMs=1;

export function auditedEmptyBridge(spec,tx,b2,registry,name,prior,next,read){
  const match=namePattern.exec(name);
  if(!match||prior!==null||next!==empty)return false;
  try{
    const audit=path.join(spec.backup,'bridge-audit');
    const arm=read(path.join(audit,'arm.json')),owner=read(path.join(spec.evidence,'online-smoke-owner.json'));
    const matchesCycle=row=>row?.version===1&&row.specHash===b2.specHash&&row.transactionId===tx.transactionId&&row.onlineAt===b2.recordedAt;
    if(!matchesCycle(arm)||!matchesCycle(owner)||!uuid.test(owner.agentId??'')||owner.agentId.slice(0,8)!==match[1]||
       !/^更新自检 [a-f0-9]{32}$/.test(owner.title??'')||canonicalPath(arm.bridge)!==canonicalPath(path.join(spec.install,'bridge.mjs'))||
       canonicalPath(arm.nodePath)!==canonicalPath(spec.nodePath)||canonicalPath(arm.registry)!==canonicalPath(spec.registry))return false;
    const sessions=Object.keys(registry).filter(file=>/^managed\/terminal-[a-f0-9-]{36}\.json$/.test(file)&&!Object.hasOwn(b2.files,file))
      .map(file=>({file,row:read(path.join(spec.registry,file))})).filter(({row})=>row?.agentId===owner.agentId);
    if(sessions.length!==1||sessions[0].row.state!=='archived'||sessions[0].file!=='managed/'+sessions[0].row.acpSessionId+'.json')return false;
    const stat=fs.lstatSync(path.join(spec.registry,name),{bigint:true}),pid=Number(match[2]);
    if(!stat.isFile()||stat.nlink!==1n||stat.size!==0n||stat.ino===0n||!Number.isSafeInteger(pid)||pid<1)return false;
    const onlineAt=BigInt(Date.parse(b2.recordedAt))*1000000n;
    const receiptName=new RegExp('^'+match[2]+'-(\\d+)(?:-[1-9]\\d*)?\\.json$');
    const candidates=fs.readdirSync(audit).filter(file=>{
      const receipt=receiptName.exec(file);
      if(!receipt)return false;
      let evidence;
      try{evidence=read(path.join(audit,file));}
      catch(error){if(error instanceof SyntaxError)return false;throw error;}
      if(evidence?.birthNs!==String(stat.birthtimeNs)||evidence.inode!==String(stat.ino)||evidence.device!==String(stat.dev)||
         evidence.transactionId!==tx.transactionId||evidence.agentId!==owner.agentId||evidence.name!==name||
         evidence.pid!==pid||evidence.startedTicks!==receipt[1]||typeof evidence.bridge!=='string'||
         canonicalPath(evidence.bridge)!==canonicalPath(arm.bridge))return false;
      const processBorn=(BigInt(evidence.startedTicks)-epochTicks)*100n;
      return processBorn>onlineAt&&stat.birthtimeNs>=processBorn&&Number.isSafeInteger(evidence.observedAt)&&
        Number(stat.birthtimeNs/1000000n)<=evidence.observedAt+observedAtToleranceMs&&evidence.observedAt<=Date.now();
    });
    return candidates.length===1;
  }catch{return false;}
}
