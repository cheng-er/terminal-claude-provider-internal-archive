import fs from 'node:fs';
import path from 'node:path';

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

function journalFallback(runDir,id){
  const journal=safeJson(path.join(runDir,'journal.json'));
  if(!journal||typeof journal!=='object'||Array.isArray(journal))return null;
  if(Object.keys(journal).some(key=>!['version','reviewHash','status','entries'].includes(key)))return null;
  if(journal.version!==1||journal.status!=='done'||!digestPattern.test(journal.reviewHash??''))return null;
  if(!Array.isArray(journal.entries))return null;
  const preview=safeJson(path.join(runDir,'backup','preview.json'));
  if(!preview||preview.version!==1||preview.reviewHash!==journal.reviewHash||!Array.isArray(preview.actions))return null;
  if(!preview.actions.every(action=>action&&typeof action==='object'&&!Array.isArray(action)))return null;
  const unique=new Set(preview.actions.map(action=>[action.class??'',action.path??'',action.id??''].join('|')));
  let completedAt;
  try{completedAt=Math.trunc(fs.lstatSync(path.join(runDir,'journal.json')).mtimeMs);}catch{return null;}
  return {id,completedAt,cleanedCount:unique.size,backupPath:path.join(runDir,'backup'),status:'done'};
}

export function readCleanupHistory(stateRoot,{limit=20}={}){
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
      entry=validMeta(safeJson(path.join(runDir,'meta.json')),runDir,name)??journalFallback(runDir,name)??validPartial(runDir,name);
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
