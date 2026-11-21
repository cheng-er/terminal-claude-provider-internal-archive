import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

export const fail=(code,cause)=>{const error=Error(code);error.code=code;if(cause!==undefined)error.cause=cause;return error;};
const versionPattern=/^\d+(?:\.\d+){1,3}$/;

export function powershell(script,timeoutMs){
 const exe=path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 return spawnSync(exe,['-NoProfile','-NonInteractive','-Command',script],{timeout:timeoutMs,windowsHide:true,encoding:'utf8',maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']});
}
export function powershellFailure(result,timeoutMs){
 if(result?.error?.code==='ETIMEDOUT'||result?.signal)throw fail('MCP_LAUNCH_SIGNATURE_TIMEOUT',{timeoutMs});
 if(result?.error)throw fail('MCP_LAUNCH_SIGNATURE_CHECK_FAILED',{code:result.error.code});
 if(result?.status!==0)throw fail('MCP_LAUNCH_SIGNATURE_CHECK_FAILED',{status:result?.status??null});
 return String(result.stdout??'').trim();
}
export function parseVersion(value,{maxComponent=65535}={}){
 if(typeof value!=='string')return null;
 const text=value;
 if(!versionPattern.test(text))return null;
 const parts=text.split('.').map(Number);
 if(parts.some(part=>!Number.isSafeInteger(part)||part<0||part>maxComponent))return null;
 return {text:parts.join('.'),parts};
}
export function readClaudeFileVersion(file,{fileVersionReader,timeoutMs=5000}={}){
 if(fileVersionReader)return parseVersion(fileVersionReader(file))?.text??null;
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
