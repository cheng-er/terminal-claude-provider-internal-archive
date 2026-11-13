// Read-only evidence generation; never invokes Electron or the Claude binary.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {readAsarFile} from '../stage/terminal-chat/managed-contract.mjs';
import {OPENSSL,OPENSSL_HASH,assertOpenSsl} from './platform.mjs';
const root=path.resolve(import.meta.dirname,'..'),out=process.argv[2];
if(!out||!path.isAbsolute(out))throw Error('Explicit absolute evidence output required');
const cliFile=path.join(root,'artifacts/m6/integrated-ebb9/reviewed-cli.json'),cli=JSON.parse(fs.readFileSync(cliFile)),sha=b=>createHash('sha256').update(b).digest('hex');
const files=cli.admissionPin.files.map(f=>({path:f.path,expectedSha256:f.sha256,actualSha256:sha(fs.readFileSync(f.path))}));
for(const f of files)if(f.expectedSha256!==f.actualSha256)throw Error('Installed official CLI changed');
const local={observer:'native-cli-admission.mjs',runGuard:'native-run-guard.mjs',lease:'terminal-lease.mjs'};
const localHashes=Object.fromEntries(Object.entries(local).map(([k,f])=>[k,sha(fs.readFileSync(path.join(root,'stage/terminal-chat',f)))]));
for(const [k,h]of Object.entries(localHashes))if(h!==(k==='observer'?cli.admissionPin.observerSha256:cli.admissionPin.adapterSha256[k]))throw Error('Local pin mismatch');
assertOpenSsl();
const asar=files.find(f=>f.path.endsWith('app.asar')).path;
const evidence=[];
for(const [file,ranges]of [['node_modules/@getpaseo/server/dist/server/server/config.js',[[346,352]]],['node_modules/@getpaseo/server/dist/server/server/bootstrap.js',[[1187,1194],[1325,1334]]]]){
  const b=readAsarFile(asar,file),lines=b.toString('utf8').split('\n');evidence.push({file,sha256:sha(b),excerpts:ranges.map(([from,to])=>({from,to,text:lines.slice(from-1,to).join('\n')}))});
}
const result={base:'9cbac6f62a4a5660bec87dccdd1e4ee7316909dd',reviewedCliSha256:sha(fs.readFileSync(cliFile)),officialFiles:files,localHashes,openssl:{path:OPENSSL,sha256:OPENSSL_HASH},enabledDefault:true,injectDefault:false,productionObservationSource:'D1 task adjudication: enabled unset, injectIntoAgents true',productionWouldInject:true,readOnly:true,noProcessesStarted:true,evidence};
fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({officialFiles:files.length,localFiles:Object.keys(localHashes).length,matched:true,productionWouldInject:true}));
