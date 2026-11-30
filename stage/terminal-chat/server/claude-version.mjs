import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const fail=(code,cause)=>{const error=Error(code);error.code=code;if(cause!==undefined)error.cause=cause;return error;};
const versionPattern=/^\d+(?:\.\d+){1,3}$/;

function powershell(script,timeoutMs){
 const exe=path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 return spawnSync(exe,['-NoProfile','-NonInteractive','-Command',script],{timeout:timeoutMs,windowsHide:true,encoding:'utf8',maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']});
}
function powershellFailure(result,timeoutMs){
 if(result?.error?.code==='ETIMEDOUT'||result?.signal)throw fail('MCP_LAUNCH_SIGNATURE_TIMEOUT',{timeoutMs});
 if(result?.error)throw fail('MCP_LAUNCH_SIGNATURE_CHECK_FAILED',{code:result.error.code});
 if(result?.status!==0)throw fail('MCP_LAUNCH_SIGNATURE_CHECK_FAILED',{status:result?.status??null});
 return String(result.stdout??'').trim();
}
function parseVersion(value,{maxComponent=65535}={}){
 if(typeof value!=='string')return null;
 const text=value;
 if(!versionPattern.test(text))return null;
 const parts=text.split('.').map(Number);
 if(parts.some(part=>!Number.isSafeInteger(part)||part<0||part>maxComponent))return null;
 return {text:parts.join('.'),parts};
}
const align4=value=>(value+3)&~3;
const PE_MAX_NODES=256;
function readAt(fd,position,length){
 if(position<0||length<=0||!Number.isSafeInteger(position)||!Number.isSafeInteger(length))return null;
 const buffer=Buffer.allocUnsafe(length);
 let offset=0;
 while(offset<length){
  const n=fs.readSync(fd,buffer,offset,length-offset,position+offset);
  if(n<=0)return null;
  offset+=n;
 }
 return buffer;
}
function readVersionNode(data,position,limit,budget){
 if(++budget.nodes>PE_MAX_NODES)return null;
 if(position<0||position+6>limit)return null;
 const length=data.readUInt16LE(position),end=position+length;
 if(length<6||end>limit)return null;
 const type=data.readUInt16LE(position+4);
 if(type!==0&&type!==1)return null;
 let cursor=position+6,key='';
 while(true){
  if(cursor+2>end||key.length>64)return null;
  const unit=data.readUInt16LE(cursor);
  cursor+=2;
  if(!unit)break;
  key+=String.fromCharCode(unit);
 }
 const valueStart=align4(cursor);
 if(valueStart>end)return null;
 return {key,end,type,valueLength:data.readUInt16LE(position+2),valueStart};
}
function readUtf16StringStrict(data,node){
 if(node.type!==1||node.valueLength===0)return null;
 const byteLimit=node.valueStart+node.valueLength*2;
 if(byteLimit>node.end||node.valueLength>256)return null;
 let finish=node.valueStart,terminated=false;
 while(finish+2<=byteLimit){
  if(data.readUInt16LE(finish)===0){terminated=true;break;}
  finish+=2;
 }
 if(!terminated)return null;
 return data.toString('utf16le',node.valueStart,finish);
}
function parsePeVersionInfo(data){
 const budget={nodes:0};
 const root=readVersionNode(data,0,data.length,budget);
 if(!root||root.type!==0||root.key!=='VS_VERSION_INFO'||root.valueLength!==52||root.valueStart+52>root.end)return {done:false};
 if(data.readUInt32LE(root.valueStart)!==0xFEEF04BD)return {done:false};
 const ms=data.readUInt32LE(root.valueStart+8),ls=data.readUInt32LE(root.valueStart+12);
 const parts=[(ms>>>16)&0xffff,ms&0xffff,(ls>>>16)&0xffff,ls&0xffff];
 if(parts.every(part=>part===0))return {done:true,value:null};
 let tableCount=0,fvCount=0,fvText=null;
 let pos=align4(root.valueStart+root.valueLength);
 while(pos+6<=root.end){
  const block=readVersionNode(data,pos,root.end,budget);
  if(!block||block.end<=pos)return {done:false};
  if(block.key==='StringFileInfo'){
   let tPos=align4(block.valueStart+block.valueLength);
   while(tPos+6<=block.end){
    const table=readVersionNode(data,tPos,block.end,budget);
    if(!table||table.end<=tPos||!/^[0-9a-fA-F]{8}$/.test(table.key))return {done:false};
    tableCount++;
    if(tableCount>1)return {done:false};
    let sPos=align4(table.valueStart+table.valueLength);
    while(sPos+6<=table.end){
     const entry=readVersionNode(data,sPos,table.end,budget);
     if(!entry||entry.end<=sPos)return {done:false};
     if(entry.key==='FileVersion'){
      fvCount++;
      if(fvCount>1||entry.type!==1)return {done:false};
      if(entry.valueLength===0){fvText='';}
      else{
       const text=readUtf16StringStrict(data,entry);
       if(text===null)return {done:false};
       fvText=text;
      }
     }
     const nextS=align4(entry.end);
     if(nextS<=sPos)return {done:false};
     sPos=nextS;
    }
    const nextT=align4(table.end);
    if(nextT<=tPos)return {done:false};
    tPos=nextT;
   }
  }
  const nextPos=align4(block.end);
  if(nextPos<=pos)return {done:false};
  pos=nextPos;
 }
 if(tableCount!==1||fvCount!==1)return {done:false};
 if(!fvText||!fvText.trim())return {done:true,value:null};
 return {done:true,value:parseVersion(parts.join('.'))?.text??null};
}
function readResDirEntries(fd,dirOff,rsrcBase,rsrcEnd,budget){
 if(dirOff<rsrcBase||dirOff+16>rsrcEnd)return null;
 const hdr=readAt(fd,dirOff,16);
 if(!hdr)return null;
 const count=hdr.readUInt16LE(12)+hdr.readUInt16LE(14);
 budget.nodes+=1+count;
 if(count>64||budget.nodes>PE_MAX_NODES||dirOff+16+count*8>rsrcEnd)return null;
 if(!count)return [];
 const raw=readAt(fd,dirOff+16,count*8);
 if(!raw)return null;
 const entries=[];
 for(let i=0;i<count;i++){
  const at=i*8,name=raw.readUInt32LE(at),target=raw.readUInt32LE(at+4);
  entries.push({id:name&0x80000000?null:name,dir:Boolean(target&0x80000000),offset:target&0x7fffffff});
 }
 return entries;
}
function readPeFileVersionNative(file){
 let fd;
 try{
  fd=fs.openSync(file,'r');
  const st=fs.fstatSync(fd);
  if(!st.isFile())return {done:true,value:null};
  const size=st.size;
  if(size<64)return {done:true,value:null};
  const dos=readAt(fd,0,64);
  if(!dos||dos[0]!==0x4d||dos[1]!==0x5a)return {done:true,value:null};
  const pe=dos.readUInt32LE(0x3c);
  if(pe<0x40||pe+24>size)return {done:true,value:null};
  const coff=readAt(fd,pe,24);
  if(!coff||coff[0]!==0x50||coff[1]!==0x45||coff[2]!==0||coff[3]!==0)return {done:true,value:null};
  const sections=coff.readUInt16LE(6),optionalSize=coff.readUInt16LE(20);
  if(!sections||sections>96||optionalSize<96||pe+24+optionalSize+sections*40>size)return {done:false};
  const optAndSec=readAt(fd,pe+24,optionalSize+sections*40);
  if(!optAndSec)return {done:false};
  const magic=optAndSec.readUInt16LE(0),countsOff=magic===0x10b?92:magic===0x20b?108:-1;
  if(countsOff<0||countsOff+4>optionalSize)return {done:false};
  const numRva=optAndSec.readUInt32LE(countsOff);
  if(numRva<=2)return {done:true,value:null};
  const resOff=countsOff+4+16;
  if(resOff+8>optionalSize)return {done:false};
  const rsrcRva=optAndSec.readUInt32LE(resOff),rsrcSize=optAndSec.readUInt32LE(resOff+4);
  if(!rsrcRva||!rsrcSize)return {done:true,value:null};
  let rsrcSec=null;
  for(let i=0;i<sections;i++){
   const o=optionalSize+i*40;
   const sec={
    vsize:optAndSec.readUInt32LE(o+8),
    va:optAndSec.readUInt32LE(o+12),
    rawSize:optAndSec.readUInt32LE(o+16),
    ptr:optAndSec.readUInt32LE(o+20),
   };
   if(!rsrcSec&&rsrcRva>=sec.va&&rsrcRva<sec.va+Math.max(sec.vsize,sec.rawSize))rsrcSec=sec;
  }
  if(!rsrcSec||!rsrcSec.rawSize||rsrcSec.ptr>size)return {done:false};
  const rsrcRel=rsrcRva-rsrcSec.va;
  if(rsrcRel<0||rsrcRel>=rsrcSec.rawSize)return {done:false};
  const rsrcBase=rsrcSec.ptr+rsrcRel;
  const secRawEnd=Math.min(size,rsrcSec.ptr+rsrcSec.rawSize);
  const rsrcEnd=Math.min(size,rsrcBase+rsrcSize,secRawEnd);
  if(rsrcBase<0||rsrcBase+16>rsrcEnd)return {done:false};
  const rvaToRsrcOff=(rva,len)=>{
   if(rva<rsrcRva)return -1;
   const rel=rva-rsrcRva;
   if(rel+len>rsrcSize)return -1;
   const off=rsrcBase+rel;
   if(off<rsrcBase||off+len>rsrcEnd)return -1;
   return off;
  };
  const budget={nodes:0};
  const types=readResDirEntries(fd,rsrcBase,rsrcBase,rsrcEnd,budget);
  if(!types)return {done:false};
  const verTypes=types.filter(e=>e.id===16&&e.dir);
  if(!verTypes.length)return {done:true,value:null};
  if(verTypes.length!==1)return {done:false};
  const names=readResDirEntries(fd,rsrcBase+verTypes[0].offset,rsrcBase,rsrcEnd,budget);
  if(!names||names.length!==1||!names[0].dir)return {done:false};
  const langs=readResDirEntries(fd,rsrcBase+names[0].offset,rsrcBase,rsrcEnd,budget);
  if(!langs||langs.length!==1||langs[0].dir)return {done:false};
  const entryOff=rsrcBase+langs[0].offset;
  if(entryOff<rsrcBase||entryOff+16>rsrcEnd)return {done:false};
  const dataEntry=readAt(fd,entryOff,16);
  if(!dataEntry)return {done:false};
  const dataRva=dataEntry.readUInt32LE(0),dataSize=dataEntry.readUInt32LE(4);
  if(!dataSize||dataSize>1024*1024||dataSize>rsrcSize)return {done:false};
  const dataOff=rvaToRsrcOff(dataRva,dataSize);
  if(dataOff<0)return {done:false};
  const info=readAt(fd,dataOff,dataSize);
  if(!info)return {done:false};
  return parsePeVersionInfo(info);
 }catch(error){
  if(error?.code==='ENOENT'||error?.code==='EISDIR')return {done:true,value:null};
  return {done:false};
 }finally{
  if(fd!==undefined)try{fs.closeSync(fd);}catch{}
 }
}
export function readClaudeFileVersion(file,{fileVersionReader,timeoutMs=5000}={}){
 if(fileVersionReader)return parseVersion(fileVersionReader(file))?.text??null;
 const native=readPeFileVersionNative(file);
 if(native.done)return native.value;
 const escaped=String(file).replace(/'/g,"''"),script=`$ErrorActionPreference='Stop';$v=(Get-Item -LiteralPath '${escaped}').VersionInfo;[pscustomobject]@{fileVersion=[string]$v.FileVersion;major=[int]$v.FileMajorPart;minor=[int]$v.FileMinorPart;build=[int]$v.FileBuildPart;revision=[int]$v.FilePrivatePart} | ConvertTo-Json -Compress`;
 try{
  const value=JSON.parse(powershellFailure(powershell(script,timeoutMs),timeoutMs));
  if(typeof value.fileVersion!=='string'||!value.fileVersion.trim())return null;
  const parts=[value.major,value.minor,value.build,value.revision];
  if(parts.some(part=>!Number.isSafeInteger(part)||part<0||part>65535)||parts.every(part=>part===0))return null;
  return parseVersion(parts.join('.'))?.text??null;
 }catch{return null;}
}
export function readClaudePackageVersion(file,{packageVersionReader}={}){
 if(packageVersionReader)return parseVersion(packageVersionReader(file))?.text??null;
 let dir=path.dirname(file);
 for(let depth=0;depth<5;depth++){
  const manifest=path.join(dir,'package.json');
  try{const data=JSON.parse(fs.readFileSync(manifest,'utf8'));if(data?.name==='@anthropic-ai/claude-code')return parseVersion(data.version)?.text??null;}catch(error){if(error?.code!=='ENOENT')return null;}
  const parent=path.dirname(dir);if(parent===dir)break;dir=parent;
 }
 return null;
}
