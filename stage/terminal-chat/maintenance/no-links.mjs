import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

export const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

export function noLinks(file,verifiedDirs){
  const resolved=path.resolve(file);
  let at=resolved;
  const newlyVerified=[];
  let leaf=true;
  let leafStat=null;
  while(true){
    const key=verifiedDirs?at.toLowerCase():null;
    if(!leaf&&verifiedDirs&&verifiedDirs.has(key))break;
    const stat=fs.lstatSync(at,{throwIfNoEntry:false});
    if(stat){
      if(stat.isSymbolicLink()||stat.isFile()&&stat.nlink!==1){
        throw Object.assign(Error('LINK_FORBIDDEN'),{code:'LINK_FORBIDDEN'});
      }
      if(leaf)leafStat=stat;
      else if(verifiedDirs&&stat.isDirectory())newlyVerified.push(key);
    }
    leaf=false;
    const parent=path.dirname(at);
    if(parent===at)break;
    at=parent;
  }
  if(verifiedDirs)for(const key of newlyVerified)verifiedDirs.add(key);
  return leafStat;
}

export function createMaintenanceIo(){
  const verifiedDirs=new Set();
  const scans=new Map();
  const bytes=new Map();
  const jsons=new Map();
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  const compareText=(a,b)=>a<b?-1:a>b?1:0;
  function parseStrictJson(raw){
    if(raw.length>=3&&raw[0]===0xef&&raw[1]===0xbb&&raw[2]===0xbf)return {ok:false,reason:'UTF8_BOM'};
    let source,value;
    try{source=decoder.decode(raw);}catch{return {ok:false,reason:'INVALID_UTF8'};}
    if(source.startsWith('\uFEFF'))return {ok:false,reason:'UTF8_BOM'};
    try{value=JSON.parse(source);}catch{return {ok:false,reason:'INVALID_JSON'};}
    const len=source.length;
    let i=0;
    const ws=()=>{while(i<len){const c=source.charCodeAt(i);if(c===32||c===9||c===10||c===13)i++;else break;}};
    const readStr=()=>{
      const start=i;i++;
      let hasEsc=false;
      while(i<len){
        const c=source.charCodeAt(i);
        if(c===92){hasEsc=true;i+=2;continue;}
        if(c===34){const end=i++;return hasEsc?JSON.parse(source.slice(start,end+1)):source.slice(start+1,end);}
        i++;
      }
      throw SyntaxError('unterminated');
    };
    const skipStr=()=>{
      i++;
      while(i<len){
        const c=source.charCodeAt(i);
        if(c===92){i+=2;continue;}
        if(c===34){i++;return;}
        i++;
      }
      throw SyntaxError('unterminated');
    };
    function checkNode(){
      ws();
      if(i>=len)return false;
      const c=source.charCodeAt(i);
      if(c===123){
        i++;ws();
        if(source.charCodeAt(i)===125){i++;return true;}
        const seen=new Set();
        for(;;){
          ws();
          const key=readStr();
          if(seen.has(key))return false;
          seen.add(key);
          ws();i++;
          if(!checkNode())return false;
          ws();
          if(source.charCodeAt(i)===44){i++;continue;}
          i++;return true;
        }
      }
      if(c===91){
        i++;ws();
        if(source.charCodeAt(i)===93){i++;return true;}
        for(;;){
          if(!checkNode())return false;
          ws();
          if(source.charCodeAt(i)===44){i++;continue;}
          i++;return true;
        }
      }
      if(c===34){skipStr();return true;}
      while(i<len){
        const ch=source.charCodeAt(i);
        if(ch===32||ch===9||ch===10||ch===13||ch===44||ch===93||ch===125)break;
        i++;
      }
      return true;
    }
    try{if(!checkNode())return {ok:false,reason:'DUPLICATE_JSON_KEY'};}
    catch{return {ok:false,reason:'INVALID_JSON'};}
    return {ok:true,value};
  }
  function safeScan(dir){
    const key=path.resolve(dir).toLowerCase();
    if(scans.has(key))return scans.get(key);
    let result;
    try{
      noLinks(dir,verifiedDirs);
      const entries=fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>compareText(a.name,b.name));
      verifiedDirs.add(key);
      result={ok:true,entries};
    }catch(error){
      if(error?.code==='ENOENT')result={ok:true,entries:[]};
      else result={ok:false,reason:error?.code==='LINK_FORBIDDEN'?'LINK_FORBIDDEN':'DIR_READ_ERROR'};
    }
    scans.set(key,result);
    return result;
  }
  function safeReadBytes(file){
    const key=path.resolve(file).toLowerCase();
    if(bytes.has(key))return bytes.get(key);
    let result;
    try{
      const stat=noLinks(file,verifiedDirs);
      if(!stat)result={ok:true,missing:true,raw:null,size:0,sha256:null};
      else if(!stat.isFile())result={ok:false,missing:false,reason:'NON_REGULAR_FILE'};
      else{
        const raw=fs.readFileSync(file);
        let digest;
        result={ok:true,missing:false,raw,size:stat.size,get sha256(){if(digest===undefined)digest=sha(raw);return digest;}};
      }
    }catch(error){
      if(error?.code==='ENOENT')result={ok:true,missing:true,raw:null,size:0,sha256:null};
      else result={ok:false,missing:false,reason:error?.code==='LINK_FORBIDDEN'?'LINK_FORBIDDEN':'FILE_READ_ERROR'};
    }
    bytes.set(key,result);
    return result;
  }
  function safeReadJson(file){
    const key=path.resolve(file).toLowerCase();
    if(jsons.has(key))return jsons.get(key);
    const bytesRes=safeReadBytes(file);
    let result;
    if(!bytesRes.ok||bytesRes.missing)result={...bytesRes,value:null};
    else{
      const parsed=parseStrictJson(bytesRes.raw);
      result=parsed.ok
        ?{ok:true,missing:false,raw:bytesRes.raw,value:parsed.value,get sha256(){return bytesRes.sha256;}}
        :{ok:false,missing:false,reason:parsed.reason,get sha256(){return bytesRes.sha256;},value:null};
    }
    jsons.set(key,result);
    return result;
  }
  return {verifiedDirs,safeScan,safeReadBytes,safeReadJson};
}
