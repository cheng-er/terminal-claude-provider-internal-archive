import fs from 'node:fs';
import path from 'node:path';
import {noLinks} from './engine.mjs';
import {fail} from './platform.mjs';

const settleMs=2000;
const waitSlot=new Int32Array(new SharedArrayBuffer(4));
const uuid='[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const streamTemporary=new RegExp('^(streams/mapping-[A-Za-z0-9_-]{1,128}\\.json)\\.'+uuid+'\\.tmp$');
const localOutput=new RegExp('^(local-command-output/[a-f0-9]{64}\\.json)(?:\\.'+uuid+'\\.tmp)?$');
const bridge=/^terminal-chat-bridge-[A-Za-z0-9_-]{1,8}-\d+\.ndjson$/;
const sharing=new Set(['EBUSY','EACCES','EPERM']);
const stat=file=>fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
const sameFile=(a,b)=>a?.isFile()&&b?.isFile()&&a.ino!==0n&&a.dev===b.dev&&a.ino===b.ino;
const sameVersion=(a,b)=>sameFile(a,b)&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
const relative=(root,file)=>path.relative(root,file).split(path.sep).join('/');

function ordinaryFile(file,maxLinks=1n){
  const observed=stat(file);
  if(observed&&(!observed.isFile()||observed.ino===0n||observed.nlink<1n||observed.nlink>maxLinks))fail('LINK_FORBIDDEN');
  return observed;
}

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

export function checkCaptureEntry(registry,file,entry){
  // Capture owns the link checks for these regular directory entries through the read.
  noLinks(entry.isFile()&&localOutput.test(relative(registry,file))?path.dirname(file):file);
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

function awaitStreamPublication(registry,name,file,read){
  const match=streamTemporary.exec(name);
  if(!match)return undefined;
  const target=path.join(registry,match[1]);
  const previous=ordinaryFile(target);
  const temporary=ordinaryFile(file);
  // The entry can disappear after readdir but before any bytes are sampled.
  if(!temporary)return null;
  const parent=path.dirname(target);
  return settle(()=>{
    noLinks(parent);
    const pending=ordinaryFile(file);
    if(pending){
      if(!sameFile(temporary,pending))fail('ACTIVE_CAPTURE_STREAM_PENDING');
      return null;
    }
    // A subsequent rename may already have replaced the inode we saw at the temporary name.
    const current=ordinaryFile(target);
    if(!current||(!sameFile(temporary,current)&&sameFile(previous,current)))return null;
    const data=read(target);
    if(data===null||!sameVersion(current,ordinaryFile(target)))return null;
    return {name:match[1],data,verify:'ACTIVE_CAPTURE_STREAM_PENDING'};
  },()=>fail('ACTIVE_CAPTURE_STREAM_PENDING'));
}

function pairedLocalTemporary(target,name,official){
  const parent=path.dirname(target),leaf=path.basename(target);
  for(const sibling of fs.readdirSync(parent)){
    if(sibling===leaf||localOutput.exec('local-command-output/'+sibling)?.[1]!==name)continue;
    const file=path.join(parent,sibling),temporary=stat(file);
    if(temporary?.nlink===2n&&sameFile(official,temporary))return file;
  }
  fail('LINK_FORBIDDEN');
}

function awaitLocalPublication(name,temporary,target,initial,sampled,read){
  let linked=initial.nlink===2n;
  const parent=path.dirname(target);
  const pending='ACTIVE_CAPTURE_LOCAL_OUTPUT_PENDING';
  return settle(()=>{
    noLinks(parent);
    const staged=ordinaryFile(temporary,2n);
    if(staged&&!sameFile(initial,staged))fail('LINK_FORBIDDEN');
    const official=ordinaryFile(target,2n);
    if(staged){
      if(staged.nlink===2n){
        linked=true;
        if(!sameFile(staged,official)&&ordinaryFile(temporary,2n)?.nlink===2n)fail('LINK_FORBIDDEN');
      }
      return null;
    }
    if(!official)return null;
    if(!sameFile(initial,official)||official.nlink!==1n)fail('LINK_FORBIDDEN');
    const data=read(target),latest=ordinaryFile(target);
    if(data===null||!sameVersion(official,latest))return null;
    if(sampled!==null&&!data.equals(sampled))fail('ACTIVE_CAPTURE_LOCAL_OUTPUT_CHANGED');
    return {name,data,verify:pending};
  },()=>fail(linked?'LINK_FORBIDDEN':pending));
}

function readLocalOutput(registry,name,file,read){
  const match=localOutput.exec(name);
  if(!match)return undefined;
  const initial=ordinaryFile(file,2n);
  if(!initial)return null;
  const canonical=match[1],target=path.join(registry,canonical);
  if(name!==canonical){
    return awaitLocalPublication(canonical,file,target,initial,read(file),read);
  }
  if(initial.nlink===2n){
    const peer=pairedLocalTemporary(target,canonical,initial);
    return awaitLocalPublication(canonical,peer,target,initial,read(file),read);
  }
  const data=read(file),current=ordinaryFile(file,2n);
  if(!sameFile(initial,current))fail('LINK_FORBIDDEN');
  if(current.nlink===1n){
    if(data===null||!sameVersion(initial,current))fail('ACTIVE_CAPTURE_LOCAL_OUTPUT_CHANGED');
    return {name,data};
  }
  const peer=pairedLocalTemporary(target,canonical,current);
  return awaitLocalPublication(canonical,peer,target,current,data,read);
}

export function readCapturePublication(registry,name,file,read){
  const stream=awaitStreamPublication(registry,name,file,read);
  return stream===undefined?readLocalOutput(registry,name,file,read):stream;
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
