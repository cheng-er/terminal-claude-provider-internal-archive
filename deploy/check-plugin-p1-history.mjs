import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {inputDigest,observe} from './plugin-p1/history-observe.mjs';
import {run} from './plugin-p1/check.mjs';

const work=path.resolve(import.meta.dirname,'..');
const args=process.argv.slice(2);
if(args.length && (args.length!==2 || args[0]!=='--output-dir' || !args[1]))throw Error('expected --output-dir PATH');
const parent=path.resolve(work,'../runs');
fs.mkdirSync(parent,{recursive:true});
const base=args.length?path.resolve(args[1]):fs.mkdtempSync(path.join(parent,'p1-history-'));
function execute(program,args,options={}){
  const result=spawnSync(program,args,{cwd:work,encoding:'utf8',windowsHide:true,...options});
  if(result.error||result.status!==0)throw Error(program+' failed');
  return result.stdout.trim();
}
const checker=execute('git',['rev-parse','HEAD']);
if(execute('git',['status','--porcelain','--untracked-files=no','--','deploy/plugin-p1','deploy/check-plugin-p1.mjs','deploy/check-plugin-p1-history.mjs']))throw Error('commit checker before recording historical evidence');
const cases=[
  ['H1','30472c9','A1','stage/terminal-chat/index.client.tsx','BUNDLE_BOUNDARY'],['H1','23ce16a','A1'],
  ['H2','3927911','S1','stage/terminal-chat/sdk.mjs','LOAD_BEFORE_VERIFY'],['H2','9da5ae7','S1'],
  ['H8a','50081b1','S3','stage/terminal-chat/server/host-settings.ts','RAW_EXCEPTION',248],
  ['H8b','21e409b','S3','stage/terminal-chat/server/host-settings.ts','UNTRUSTED_ERROR_NAME',57],
  ['H8a','b64b9ca','S3'],['H8b','b64b9ca','S3'],
  ['H9','bf891f4','S4','deploy/active-baseline.mjs','OFFSET_REGRESSION_UNGUARDED'],['H9','7eaff84','S4'],
  ['H7a','d5e11f8','S2','stage/terminal-chat/vendor-version.mjs','EXACT_HOST_SDK_COUPLING'],['H7b','debca2e','S2','stage/terminal-chat/vendor-version.mjs','EXACT_HOST_SDK_COUPLING'],
  ['H11','3927911','S5','stage/terminal-chat/sdk.mjs','FIRST_PARTY_COMMENT']
];
const archives=new Map();
fs.mkdirSync(base,{recursive:true});
for(const [id,ref,rule,file,reason,line] of cases){
  const product=execute('git',['rev-parse','--verify',ref+'^{commit}']);
  let root=archives.get(product);
  if(!root){
    const parent=path.join(base,product);
    fs.mkdirSync(parent,{recursive:true});
    root=fs.mkdtempSync(path.join(parent,'snapshot-'));
    const tar=root+'.tar';
    const selection=['stage/terminal-chat','deploy'];
    execute('git',['archive','--format=tar','-o',tar,product,'--',...selection]);
    execute('tar',['-xf','../'+path.basename(tar)],{cwd:root});
    const expected=execute('git',['ls-tree','-r','--name-only','-z',product,'--',...selection]).split('\0').filter(Boolean);
    for(const name of expected)if(!fs.statSync(path.join(root,name)).isFile())throw Error('archive incomplete');
    fs.unlinkSync(tar);archives.set(product,root);
  }
  const result=id==='H9'?{exit:null,rows:[{covered:0}],findings:[]}:run(root,rule,{historical:true});
  const h8=rule==='S3';
  const witness=result.findings.filter(row=>row.file===file&&row.reason===reason&&(!line||row.line===line));
  const observation=await observe(id,root);
  const staticExit=file||h8?1:0;
  const repairedLoader=id==='H2' && !file;
  const cliOnly=row=>row.file==='stage/terminal-chat/native-cli-admission.mjs' && row.line===34 && row.reason==='UNRESOLVED_LOAD_TARGET';
  const staticOk=repairedLoader?(result.exit===0 || result.exit===1) && result.rows[0].covered>0 && result.findings.every(cliOnly):result.exit===staticExit&&result.rows[0].covered>0&&(!file||witness.length>0);
  const offsetOk=id==='H9' && observation.cases.some(row=>row.name==='back' && row.ok===!file) &&
    observation.cases.filter(row=>['equal','advance'].includes(row.name)).every(row=>row.ok);
  const ok=(id==='H9'?offsetOk:staticOk) && (!observation || observation.passed===!file);
  const evidence=h8||repairedLoader?result.findings:witness;
  console.log(JSON.stringify({id,checker,product,node:process.version,rule,expectedStaticExit:id==='H9'?null:repairedLoader?'0 or CLI-only':staticExit,exit:result.exit,expectedBehavior:observation?(file?'red':'green'):null,coverage:result.rows[0].covered,violations:result.findings.length,witness:evidence.map(row=>({file:row.file,line:row.line,reason:row.reason,site:row.site})),input:inputDigest(id),observation,ok}));
  if(!ok)process.exitCode=1;
}
