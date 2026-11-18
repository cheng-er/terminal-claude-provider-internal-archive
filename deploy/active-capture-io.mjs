import fs from 'node:fs';
import path from 'node:path';
import {noLinks} from './engine.mjs';
import {fail} from './platform.mjs';

const settleMs=2000;
const waitSlot=new Int32Array(new SharedArrayBuffer(4));
const uuid='[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const streamTemporary=new RegExp('^(streams/mapping-[A-Za-z0-9_-]{1,128}\\.json)\\.'+uuid+'\\.tmp$');
const localOutput=new RegExp('^([a-f0-9]{64}\\.json)(?:\\.'+uuid+'\\.tmp)?$');
const bridge=/^terminal-chat-bridge-[A-Za-z0-9_-]{1,8}-\d+\.ndjson$/;
const sharing=new Set(['EBUSY','EACCES','EPERM']);
const stat=file=>fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
const sameFile=(a,b)=>a?.isFile()&&b?.isFile()&&a.ino!==0n&&a.dev===b.dev&&a.ino===b.ino;
const relative=(root,file)=>path.relative(root,file).split(path.sep).join('/');

function settle(probe,onTimeout){
  const deadline=performance.now()+settleMs;
  for(;;){
    const result=probe();
    if(result!==null)return result;
    const remaining=deadline-performance.now();
    if(remaining<=0)return onTimeout();
    Atomics.wait(waitSlot,0,0,Math.min(25,Math.ceil(remaining)));
  }
}

export function retiredCaptureDirectory(registry,dir){
  return /^(?:notifications|interactions)\/[A-Za-z0-9_-]{1,128}$/.test(relative(registry,dir));
}

export function checkCaptureEntry(registry,file){
  const [directory,leaf,extra]=relative(registry,file).split('/');
  const name=directory==='local-command-output'&&extra===undefined&&localOutput.exec(leaf??'');
  if(name){
    const parent=path.dirname(file),observed=stat(file);
    if(observed?.isFile()&&observed.nlink===2n){
      noLinks(parent);
      const pair=fs.readdirSync(parent).some(sibling=>{
        if(sibling===leaf||localOutput.exec(sibling)?.[1]!==name[1]||
           (sibling===name[1])===(leaf===name[1]))return false;
        const peer=stat(path.join(parent,sibling));
        return peer?.nlink===2n&&sameFile(observed,peer);
      });
      if(pair)settle(()=>{
        const current=stat(file);
        if(!current)return true;
        if(!sameFile(observed,current))fail('LINK_FORBIDDEN');
        return current.nlink===1n?true:null;
      },()=>fail('LINK_FORBIDDEN'));
    }
  }
  noLinks(file);
}

export function readCapturePrivate(file,read){
  let conflict;
  return settle(()=>{
    try{
      noLinks(file);
      const bytes=read(file);
      if(bytes===null&&conflict)throw conflict;
      return {bytes};
    }
    catch(error){
      if(!sharing.has(error.code))throw error;
      conflict??=error;
      return null;
    }
  },()=>{throw conflict;}).bytes;
}

export function awaitStreamPublication(registry,name,file,read){
  const match=streamTemporary.exec(name);
  if(!match)return undefined;
  const temporary=stat(file);
  // The entry can disappear after readdir but before any bytes are sampled.
  if(!temporary)return null;
  if(!temporary.isFile()||temporary.nlink!==1n)fail('ACTIVE_CAPTURE_STREAM_PENDING');
  const target=path.join(registry,match[1]);
  return settle(()=>{
    if(stat(file))return null;
    noLinks(target);
    if(!sameFile(temporary,stat(target)))return null;
    const data=read(target);
    if(data===null||!sameFile(temporary,stat(target)))return null;
    return {name:match[1],data};
  },()=>fail('ACTIVE_CAPTURE_STREAM_PENDING'));
}

export function isPendingBridgeLog(name,data){
  return data?.length===0&&bridge.test(name);
}

export function awaitFirstBridgeRecord(file,read){
  const initial=stat(file);
  return settle(()=>{
    noLinks(file);
    if(!sameFile(initial,stat(file)))fail('ACTIVE_CAPTURE_BRIDGE_PENDING');
    const data=read(file);
    return data?.length&&sameFile(initial,stat(file))?data:null;
  },()=>fail('ACTIVE_CAPTURE_BRIDGE_PENDING'));
}
