import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const identifierPattern=/^[a-zA-Z0-9_-]{1,128}$/;
const digestPattern=/^[a-f0-9]{64}$/;

function ordinary(file,{directory=false}={}){
  const resolved=path.resolve(file);
  if(fs.realpathSync.native(resolved).toLowerCase()!==resolved.toLowerCase())return null;
  const stat=fs.lstatSync(resolved);
  if(stat.isSymbolicLink())return null;
  if(directory){
    if(!stat.isDirectory())return null;
  }else if(!stat.isFile()||stat.nlink!==1){
    return null;
  }
  return stat;
}

function safeJson(file,maxBytes=1024*1024){
  try{
    const stat=ordinary(file);
    if(!stat||stat.size>maxBytes)return null;
    const raw=fs.readFileSync(file,'utf8');
    return JSON.parse(raw);
  }catch{
    return null;
  }
}

function inside(parent,child){
  const relative=path.relative(path.resolve(parent),path.resolve(child));
  return relative===''||!relative.startsWith('..')&&!path.isAbsolute(relative);
}

function validMeta(meta,runDir,id){
  if(!meta||typeof meta!=='object'||Array.isArray(meta))return null;
  const keys=Object.keys(meta).sort();
  if(keys.join(',')!==['actionCount','backupDir','cleanedCount','completedAt','id','mode','reviewHash','v'].join(','))return null;
  if(meta.v!==1||meta.id!==id||!identifierPattern.test(meta.id))return null;
  if(!Number.isSafeInteger(meta.completedAt)||meta.completedAt<0)return null;
  if(!Number.isSafeInteger(meta.cleanedCount)||meta.cleanedCount<0)return null;
  if(!Number.isSafeInteger(meta.actionCount)||meta.actionCount<0)return null;
  if(!digestPattern.test(meta.reviewHash??''))return null;
  if(typeof meta.backupDir!=='string'||!path.isAbsolute(meta.backupDir))return null;
  if(!['online-running','online-stopped'].includes(meta.mode))return null;
  if(path.resolve(meta.backupDir)!==path.resolve(path.join(runDir,'backup')))return null;
  if(!inside(runDir,meta.backupDir))return null;
  return {
    id:meta.id,
    completedAt:meta.completedAt,
    cleanedCount:meta.cleanedCount,
    backupPath:meta.backupDir,
    status:'done'
  };
}

function validPartial(runDir,id){
  const partial=safeJson(path.join(runDir,'partial.json'));
  if(!partial||typeof partial!=='object'||Array.isArray(partial))return null;
  if(Object.keys(partial).sort().join(',')!=='backupPath,cleanedKeys,completedAt,id,remainingKeys,v')return null;
  if(partial.v!==1||partial.id!==id||!Number.isSafeInteger(partial.completedAt)||partial.completedAt<0)return null;
  if(!Array.isArray(partial.cleanedKeys)||!Array.isArray(partial.remainingKeys)||
     ![...partial.cleanedKeys,...partial.remainingKeys].every(key=>digestPattern.test(key)))return null;
  if(partial.backupPath!==path.join(runDir,'backup'))return null;
  return {id,completedAt:partial.completedAt,cleanedCount:partial.cleanedKeys.length,backupPath:partial.backupPath,status:'partial'};
}

function actionKey(action){
  const relative=action.action==='end-run-current'?action.summary?.sameAs??action.path:action.path;
  return JSON.stringify([action.class,relative,action.id]);
}

function preparedActionLanded(registry,backupPath,entry,action){
  if(!registry||typeof entry.path!=='string'||!/^[a-zA-Z0-9_./-]+$/.test(entry.path)||entry.path.includes('..')||
     path.isAbsolute(entry.path)||!digestPattern.test(entry.beforeSha256??'')||
     (entry.afterSha256!==null&&!digestPattern.test(entry.afterSha256??''))||
     entry.beforeSha256===entry.afterSha256)return false;
  try{
    if(!ordinary(path.join(backupPath,'objects',entry.beforeSha256+'.bin')))return false;
    const target=path.join(registry,entry.path);
    if(!ordinary(path.dirname(target),{directory:true}))return false;
    try{fs.lstatSync(target);}catch(error){return error?.code==='ENOENT'&&entry.afterSha256===null;}
    const stat=ordinary(target);
    return stat&&stat.size<=1024*1024&&entry.afterSha256!==null&&
      createHash('sha256').update(fs.readFileSync(target)).digest('hex')===entry.afterSha256;
  }catch{
    return false;
  }
}

function journalFallback(runDir,id,registry){
  const journalFile=path.join(runDir,'journal.json');
  const journal=safeJson(journalFile);
  if(!journal||typeof journal!=='object'||Array.isArray(journal))return null;
  if(Object.keys(journal).some(key=>!['version','reviewHash','status','entries'].includes(key)))return null;
  if(journal.version!==1||!['done','applying'].includes(journal.status)||!digestPattern.test(journal.reviewHash??''))return null;
  if(!Array.isArray(journal.entries)||journal.entries.some(entry=>!entry||!['pending','prepared','applied'].includes(entry.state)))return null;
  const backupPath=path.join(runDir,'backup');
  if(!ordinary(backupPath,{directory:true}))return null;
  const preview=safeJson(path.join(backupPath,'preview.json'));
  const actions=preview?.version===1&&preview.reviewHash===journal.reviewHash&&Array.isArray(preview.actions)&&
    preview.actions.every(action=>action&&typeof action==='object'&&!Array.isArray(action))?preview.actions:null;
  const completedAt=Math.trunc(fs.lstatSync(journalFile).mtimeMs);
  if(journal.status==='done'){
    if(!actions)return null;
    return {id,completedAt,cleanedCount:new Set(actions.map(actionKey)).size,backupPath,status:'done'};
  }
  const matched=actions?.length===journal.entries.length&&journal.entries.every((entry,index)=>
    entry.path===actions[index].path&&entry.action===actions[index].action&&
    entry.beforeSha256===actions[index].beforeSha256&&entry.afterSha256===actions[index].afterSha256);
  const groups=new Map();
  const preparedRuns=new Set();
  if(matched){
    for(const [index,entry] of journal.entries.entries()){
      if(entry.action==='end-run'&&entry.state!=='pending')preparedRuns.add(actionKey(actions[index]));
    }
  }
  let anyLanded=false;
  for(const [index,entry] of journal.entries.entries()){
    const action=matched?actions[index]:null;
    const key=action?actionKey(action):entry.path;
    const prepared=action&&(entry.state==='prepared'||entry.action==='end-run-current'&&preparedRuns.has(key));
    const landed=entry.state==='applied'||Boolean(prepared&&preparedActionLanded(registry,backupPath,entry));
    anyLanded||=landed;
    if(!action&&entry.action==='end-run-current')continue;
    groups.set(key,(groups.get(key)??true)&&landed);
  }
  if(!anyLanded)return null;
  return {id,completedAt,cleanedCount:[...groups.values()].filter(Boolean).length,backupPath,status:'partial'};
}

export function readCleanupHistory(stateRoot,{limit=20,registry}={}){
  const runsDir=path.join(stateRoot,'cleanup','runs');
  let names;
  try{
    if(!ordinary(runsDir,{directory:true}))return [];
    names=fs.readdirSync(runsDir);
  }catch{
    return [];
  }
  const entries=[];
  for(const name of names){
    if(!identifierPattern.test(name))continue;
    const runDir=path.join(runsDir,name);
    try{
      if(!ordinary(runDir,{directory:true}))continue;
    }catch{
      continue;
    }
    let entry;
    try{
      entry=validMeta(safeJson(path.join(runDir,'meta.json')),runDir,name)??validPartial(runDir,name)??journalFallback(runDir,name,registry);
    }catch{
      continue;
    }
    if(!entry)continue;
    if(!Number.isSafeInteger(entry.cleanedCount)||entry.cleanedCount<0)continue;
    entries.push(entry);
  }
  entries.sort((left,right)=>right.completedAt-left.completedAt||(left.id<right.id?-1:left.id>right.id?1:0));
  return entries.slice(0,Math.max(0,limit));
}
