import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {noLinks} from './engine.mjs';
import {fail, ps, sha} from './platform.mjs';
import {migrationReviewHash} from './plugin-migration.mjs';

export const MAINTENANCE_MARKER_KIND = 'terminal-chat-maintenance';
export const maintenanceMarkerFile = spec => path.join(spec.stateRoot,'terminal-chat-maintenance.json');

function readBytes(file){
  noLinks(file);
  try {
    if(!fs.lstatSync(file).isFile())fail('NON_REGULAR_FILE');
    return fs.readFileSync(file);
  } catch(error){
    if(error.code==='ENOENT')return null;
    throw error;
  }
}

export function readOrdinary(file){
  const bytes=readBytes(file);
  if(bytes){
    const prefix=bytes.subarray(0,4).toString('hex');
    if(['efbbbf','fffe','feff','0000feff'].some(bom=>prefix.startsWith(bom)))fail('BOM_FORBIDDEN');
  }
  return bytes;
}

function objectPath(spec,digest){
  if(typeof digest!=='string'||!/^[0-9a-f]{64}$/.test(digest))fail('BACKUP_CORRUPT');
  return path.join(spec.backup,'objects',digest+'.bin');
}

export function loadObject(spec,digest){
  const bytes=readBytes(objectPath(spec,digest));
  if(bytes===null||sha(bytes)!==digest)fail('BACKUP_CORRUPT');
  return bytes;
}

export function storeObject(spec,bytes){
  const digest=sha(bytes),file=objectPath(spec,digest);
  const existing=readBytes(file);
  if(existing!==null){
    if(sha(existing)!==digest)fail('BACKUP_CORRUPT');
    return digest;
  }
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const temp=file+'.'+randomUUID()+'.tmp';
  try{
    fs.writeFileSync(temp,bytes,{flag:'wx',mode:0o600});
    const current=readBytes(file);
    if(current===null){
      ps(`try{[IO.File]::Move($v.from,$v.to)}catch{
        if(($_.Exception.GetBaseException().HResult -band 65535) -notin @(80,183)){throw}
      }
      @{ok=$true}|ConvertTo-Json`,{from:temp,to:file});
    }else if(sha(current)!==digest)fail('BACKUP_CORRUPT');
  }finally{fs.rmSync(temp,{force:true});}
  loadObject(spec,digest);
  return digest;
}

export function casWrite(file,bytesOrNull,{before,after,code}){
  const digest=value=>value===null?null:sha(value);
  if(digest(bytesOrNull)!==after)fail(code);
  const check=()=>{
    const current=digest(readOrdinary(file));
    if(current===after)return 'already';
    if(current!==before)fail(code);
    return 'write';
  };
  if(check()==='already')return 'already';
  if(bytesOrNull===null){
    fs.unlinkSync(file);
  }else{
    fs.mkdirSync(path.dirname(file),{recursive:true});
    const temp=file+'.'+randomUUID()+'.tmp';
    try{
      fs.writeFileSync(temp,bytesOrNull,{flag:'wx',mode:0o600});
      if(check()==='already')return 'already';
      fs.renameSync(temp,file);
    }finally{fs.rmSync(temp,{force:true});}
  }
  return 'written';
}

export async function requireDaemon(deps,expected){
  const localDaemon=(await deps.pluginCli.daemonStatus())?.localDaemon;
  if(localDaemon!==expected){
    const pause=expected==='stopped'?'MIGRATION_DAEMON_RUNNING':'MIGRATION_DAEMON_NOT_RUNNING';
    throw Object.assign(new Error('MIGRATION_DAEMON_STATE'),{pause});
  }
}

export function reviewedInputs(spec){
  try{
    const read=name=>JSON.parse(readOrdinary(path.join(spec.evidence,name)));
    const preview=read('migration-preview.json'),tx=read('migration-transaction.json');
    if(preview.inputs&&preview.reviewHash===tx.reviewHash&&preview.reviewHash===migrationReviewHash(preview.inputs))return preview.inputs;
  }catch(error){
    throw Object.assign(new Error('MIGRATION_REVIEWED_INPUTS_MISSING'),{code:'MIGRATION_REVIEWED_INPUTS_MISSING',detail:error.code??null});
  }
  fail('MIGRATION_REVIEWED_INPUTS_MISSING');
}
