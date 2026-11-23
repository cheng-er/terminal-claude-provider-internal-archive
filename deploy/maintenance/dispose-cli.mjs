import fs from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {noLinks} from '../engine.mjs';
import {disposeApply,disposePreview} from './dispose.mjs';

const fail=code=>{throw Object.assign(new Error(code),{code});};
const absolute=value=>typeof value==='string'&&path.isAbsolute(value);
function contains(root,file){
  const rel=path.relative(root,file);
  return rel===''||rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);
}

async function main(){
  const {values}=parseArgs({options:{
    spec:{type:'string'},preview:{type:'boolean'},apply:{type:'boolean'},'review-hash':{type:'string'}
  }});
  const reviewHash=values['review-hash'];
  if(values.preview&&values.apply)fail('PREVIEW_APPLY_CONFLICT');
  if(values.apply&&!/^[a-f0-9]{64}$/.test(reviewHash??''))fail('DISPOSE_REVIEW_HASH_REQUIRED');
  if(!values.apply&&reviewHash!==undefined)fail('DISPOSE_REVIEW_HASH_WITHOUT_APPLY');
  if(!absolute(values.spec))fail('ABSOLUTE_SPEC_REQUIRED');
  const spec=JSON.parse(fs.readFileSync(values.spec,'utf8').replace(/^\uFEFF/,''));
  if(![spec?.config,spec?.registry,spec?.backup,spec?.evidence].every(absolute))fail('DISPOSE_SPEC_INVALID');
  const scope={registry:spec.registry,agentsRoot:path.join(path.dirname(spec.config),'agents')};
  const backupDir=path.join(spec.backup,'dispose');
  const previewFile=path.join(spec.evidence,'dispose-preview.json');
  const journalFile=path.join(spec.evidence,'dispose-journal.json');
  for(const target of [backupDir,previewFile,journalFile]){
    for(const root of Object.values(scope)){
      if(contains(root,target)||contains(target,root))fail('DISPOSE_PATH_OVERLAP');
    }
    noLinks(target);
  }
  for(const root of Object.values(scope))noLinks(root);
  const preview=await disposePreview(scope);
  const blocked=preview.untouched.some(item=>item.disposition==='block');
  if(!values.apply||blocked){
    await atomicJson(previewFile,preview);
    console.log(JSON.stringify(preview));
    return blocked?1:0;
  }
  // A resumed journal is bound to the original hash even after some actions have finished.
  if(preview.reviewHash!==reviewHash&&!fs.existsSync(journalFile)){
    console.log(JSON.stringify({ok:false,code:'DISPOSE_REVIEW_HASH_MISMATCH',detail:{reviewHash:preview.reviewHash}}));
    return 1;
  }
  const result=await disposeApply({...scope,reviewHash,backupDir,journalFile});
  console.log(JSON.stringify(result));
  if(result.ok)return 0;
  return ['DISPOSE_REVIEW_HASH_MISMATCH','DISPOSE_JOURNAL_CONFLICT'].includes(result.code)?1:2;
}

try{
  process.exitCode=await main();
}catch(error){
  const code=/^[A-Z][A-Z0-9_]+$/.test(error?.code??'')?error.code:'DISPOSE_CLI_FAILED';
  console.log(JSON.stringify({ok:false,code}));
  process.exitCode=2;
}
