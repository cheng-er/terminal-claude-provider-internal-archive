import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {noLinks} from './engine.mjs';
import {fail, sha} from './platform.mjs';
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

function verifyPublishedObject(spec,digest,file){
  const dir=path.dirname(file);
  noLinks(dir);
  const target=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
  if(!target)return false;
  if(target.isFile()&&target.nlink>1n&&target.ino!==0n){
    const prefix=path.basename(file)+'.';
    const uuidTemp=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/;
    for(const name of fs.readdirSync(dir)){
      if(!name.startsWith(prefix)||!uuidTemp.test(name.slice(prefix.length)))continue;
      const temp=path.join(dir,name);
      const stat=fs.lstatSync(temp,{bigint:true,throwIfNoEntry:false});
      if(stat?.isFile()&&stat.dev===target.dev&&stat.ino===target.ino)fs.rmSync(temp,{force:true});
    }
  }
  loadObject(spec,digest);
  return true;
}

export function storeObject(spec,bytes){
  const digest=sha(bytes),file=objectPath(spec,digest);
  if(verifyPublishedObject(spec,digest,file))return digest;
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const temp=file+'.'+randomUUID()+'.tmp';
  const fd=fs.openSync(temp,'wx',0o600);
  try{
    try{
      fs.writeFileSync(fd,bytes);
      fs.fsyncSync(fd);
    }finally{fs.closeSync(fd);}
    noLinks(path.dirname(file));
    try{fs.linkSync(temp,file);}
    catch(error){if(error.code!=='EEXIST')throw error;}
  }finally{fs.rmSync(temp,{force:true});}
  if(!verifyPublishedObject(spec,digest,file))fail('BACKUP_CORRUPT');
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
