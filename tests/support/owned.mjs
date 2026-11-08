import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {inside,sha256} from './manifest.mjs';
export function ownedDirectory(parent,prefix) {
  if(!path.isAbsolute(parent))throw Error('Absolute fixture parent required');
  fs.mkdirSync(parent,{recursive:true});
  const directory=fs.mkdtempSync(path.join(parent,prefix)),token=randomUUID(),marker=path.join(directory,'.s1t-owner.json');
  fs.writeFileSync(marker,JSON.stringify({token,directory}));
  const report={created:[directory],deleted:[],remaining:[directory],diagnostics:[],ok:false};
  function cleanup({error,diagnosticRoot=parent}={}) {
    if(error){fs.mkdirSync(diagnosticRoot,{recursive:true});const file=path.join(diagnosticRoot,'diagnostic-'+path.basename(directory)+'.json');const value={directory,error:String(error.stack??error).slice(0,8192),files:fs.readdirSync(directory).slice(0,40)};fs.writeFileSync(file,JSON.stringify(value,null,2));report.diagnostics.push({path:file,sha256:sha256(fs.readFileSync(file))});}
    if(!path.isAbsolute(directory)||!inside(parent,directory)||fs.realpathSync(parent)!==path.dirname(fs.realpathSync(directory)))throw Error('Unsafe cleanup boundary');
    const st=fs.lstatSync(directory);
    if(st.isSymbolicLink()||!st.isDirectory()||JSON.parse(fs.readFileSync(marker)).token!==token)throw Error('Cleanup ownership mismatch');
    function check(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){if(e.isSymbolicLink())throw Error('Cleanup refuses nested link: '+path.join(d,e.name));if(e.isDirectory())check(path.join(d,e.name));}}
    check(directory);
    fs.rmSync(directory,{recursive:true});
    report.deleted.push(directory);report.remaining=[];report.ok=true;
    return report;
  }
  return {directory,token,report,cleanup};
}
