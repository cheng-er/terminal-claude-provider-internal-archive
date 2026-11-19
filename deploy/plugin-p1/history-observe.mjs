import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {ts} from './scan.mjs';

const fixtures={H2:'actual SDK entry emits synthetic marker; manifest digest removed',H8a:'C:/Test Private/SyntheticProof.pem',H8b:'SyntheticProof.pem',H8:'SyntheticProof.pem',H9:'prior checkpoint 12 pendingStart 10; next pendingStart 9/10/11',H7a:'0.16.0-beta.2|0.16.1',H7b:'0.16.1|0.16.2'};
export const inputDigest=id=>createHash('sha256').update(fixtures[id]??id).digest('hex');
export async function observe(id,root){
  const product=path.join(root,'stage/terminal-chat');
  if(id==='H2'){
    const dir=fs.mkdtempSync(path.join(path.dirname(root),'h2-')),manifest=JSON.parse(fs.readFileSync(path.join(product,'sdk/manifest.json')));
    const victim='node_modules/@getpaseo/client/dist/daemon-client.js';
    fs.cpSync(path.join(product,'sdk'),path.join(dir,'sdk'),{recursive:true});
    for(const name of ['sdk.mjs','vendor-version.mjs','package-lock.json'])fs.copyFileSync(path.join(product,name),path.join(dir,name));
    fs.appendFileSync(path.join(dir,'sdk',victim),"\nconsole.log('P1_FIXTURE_MODULE_EXECUTED');\n");
    delete manifest.files[victim];fs.writeFileSync(path.join(dir,'sdk/manifest.json'),JSON.stringify(manifest));
    const proc=spawnSync(process.execPath,[path.join(dir,'sdk.mjs')],{cwd:dir,encoding:'utf8',windowsHide:true,timeout:20000,env:{SystemRoot:process.env.SystemRoot,TEMP:dir,TMP:dir,NODE_OPTIONS:''}});
    if(proc.error||proc.status===null)throw Error('H2 fixture error');
    const executed=proc.stdout.includes('P1_FIXTURE_MODULE_EXECUTED'),rejected=proc.stderr.includes('manifest anchor mismatch');
    if(!executed && !rejected)throw Error('not an artifact validation failure');
    return {passed:!executed&&proc.status!==0&&rejected,executed,moduleExit:proc.status};
  }
  if(id==='H9'){
    const {shutdownChanges}=await import(pathToFileURL(path.join(root,'deploy/active-baseline.mjs')));
    const name='streams/mapping-runA.json',reg='bindings.json';
    const bindings=Buffer.from(JSON.stringify({v:1,bindings:{termA:{agentId:'agentA',runId:'runA',terminalId:'termA'}}}));
    const data=offset=>Buffer.from(JSON.stringify({v:2,mapping:{abc:'xyz'},checkpoint:12,pendingStart:offset}));
    const digest=buf=>createHash('sha256').update(buf).digest('hex');
    const change=offset=>{
      const prior=data(10),next=data(offset);
      return shutdownChanges({}, {[name]:digest(prior),[reg]:digest(bindings)},{[name]:digest(next),[reg]:digest(bindings)},file=>file===reg?bindings:prior,file=>file===reg?bindings:next,{}).length;
    };
    const rollback=change(9),equal=change(10),advance=change(11);
    if(equal!==0||advance!==0)throw Error('invalid positive H9 control');
    return {passed:rollback===1,rollback,equal,advance};
  }
  if(id==='H7a'||id==='H7b'){
    const [vendor,daemon]=fixtures[id].split('|');
    const mod=await import(pathToFileURL(path.join(product,'vendor-version.mjs')));
    if(mod.vendorVersion()!==vendor)throw Error('wrong product SDK');
    const check=version=>mod.compareVersions({getLastServerInfoMessage:()=>({version})},()=>{});
    if(check(vendor)!==true)throw Error('incorrect paired control');
    return {passed:check(daemon),paired:true,vendor,daemon};
  }
  if(['H8a','H8b','H8'].includes(id)){
    const source=ts.createSourceFile('host-settings.ts',fs.readFileSync(path.join(product,'server/host-settings.ts'),'utf8'),ts.ScriptTarget.Latest,true);
    const names=new Set(['ERROR_CLASS_NAMES','PATH_TOKEN','PROTECTED_SEGMENT','PROTECTED_PATH_PLACEHOLDER','HIDDEN_PATH_PLACEHOLDER','errorClassName','redactText','escapeRegExp','pathSegments','isProtectedPathValue','describeError']);
    const taken=source.statements.filter(stmt=>ts.isFunctionDeclaration(stmt)?names.has(stmt.name?.text):ts.isVariableStatement(stmt)&&stmt.declarationList.declarations.some(decl=>names.has(decl.name.text))).map(stmt=>stmt.getText(source)).join('\n');
    const js=ts.transpileModule(taken,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
    const check=`const marker='SyntheticProof.pem';const unsafe='C:/Test Private/'+marker;
      if(typeof errorClassName==='function' && ${id==='H8a'}){
        const out=errorClassName(new Error(unsafe));({passed:out==='Error',leaked:out.includes(marker)});
      }else if(typeof errorClassName==='function'){
        const error=new TypeError(unsafe);let count=0;Object.defineProperty(error,'name',{get(){return ++count===1?'TypeError':marker;}});
        const out=errorClassName(error);({passed:out==='TypeError'&&count===1,reads:count,leaked:out===marker});
      }else{const out=redactText(unsafe,'C:/SyntheticHome');({passed:!out.includes(marker),leaked:out.includes(marker)});}`;
    return vm.runInNewContext(js+'\n'+check,{process:{env:{USERNAME:'example'}},os:{userInfo:()=>({username:'example'})}},{timeout:1000});
  }
  return null;
}
