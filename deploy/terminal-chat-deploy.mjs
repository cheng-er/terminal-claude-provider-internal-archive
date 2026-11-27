import fs from 'node:fs';
import path from 'node:path';
import * as engine from './engine.mjs';
import {runMigrationPhase} from './plugin-migration-wiring.mjs';
import {reviewedHostPreviewDiagnostic} from './reviewed-paseo.mjs';
const argv=process.argv.slice(2),value=k=>{const i=argv.indexOf('--'+k);return i<0?undefined:argv[i+1];};
const phase=argv[0]?.startsWith('--')?'preview':argv[0]??'preview';
try{
  const knownPhase=['preflight','preview','apply','verify','rollback','resolve-close-timeout','rollback-close-timeout'].includes(phase);
  if(!knownPhase){
    const file=value('spec');
    let migration=false;
    if(file&&path.isAbsolute(file)){
      try{migration=Object.hasOwn(JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')),'operation');}
      catch{throw Error('PHASE_INVALID');}
    }
    throw Error(migration?'MIGRATION_PHASE_NOT_IMPLEMENTED':'PHASE_INVALID');
  }
  for(let i=argv[0]===phase?1:0;i<argv.length;i++){
    if(['--rehearsal','--apply','--preview','--online'].includes(argv[i]))continue;
    if(['--spec','--existing-server-names','--review-hash','--recovery-code-sha256'].includes(argv[i])&&argv[i+1]!==undefined){i++;continue;}
    throw Error('UNKNOWN_ARGUMENT');
  }
  const specFile=value('spec'),namesFile=value('existing-server-names');
  if(!specFile||!path.isAbsolute(specFile)||namesFile!==undefined&&!path.isAbsolute(namesFile))throw Error('ABSOLUTE_SPEC_AND_NAMES_REQUIRED');
  const spec=JSON.parse(fs.readFileSync(specFile,'utf8').replace(/^\uFEFF/,''));
  const options={rehearsal:argv.includes('--rehearsal'),apply:argv.includes('--apply'),online:argv.includes('--online'),existingServerNames:namesFile===undefined?[]:JSON.parse(fs.readFileSync(namesFile,'utf8').replace(/^\uFEFF/,'')),reviewHash:value('review-hash')};
  if(argv.includes('--recovery-code-sha256')){
    const expected=value('recovery-code-sha256');
    if(phase!=='apply'||!options.apply||!/^[a-f0-9]{64}$/.test(expected??''))throw Error('RECOVERY_CODE_USAGE');
    options.recoveryCodeSha256=expected;
  }
  if(argv.includes('--preview')&&options.apply)throw Error('PREVIEW_APPLY_CONFLICT');
  const method=({'resolve-close-timeout':'resolveCloseTimeout','rollback-close-timeout':'rollbackCloseTimeout'})[phase]??(phase==='apply'&&!options.apply?'preview':phase);
  const result=spec&&Object.hasOwn(spec,'operation')?await runMigrationPhase(phase,spec,options):await engine[method](spec,options);
  console.log(`${phase}: ${result.ok===false?'拒绝继续':result.dryRun?'仅预览':'已完成'}${result.reviewHash?'，review-hash='+result.reviewHash:''}`);
  console.log(JSON.stringify(result,null,2));if(result.ok===false)process.exitCode=1;
}catch(e){
  // No raw exception messages from OpenSSL, PowerShell, JSON/config or product
  // modules: these boundaries can contain private content.
  const code=/^[A-Z][A-Z0-9_]{1,100}$/.test(e.code??'')?e.code:/^[A-Z][A-Z0-9_]{1,100}$/.test(e.message??'')?e.message:'DEPLOY_FAILED';
  const diagnostic=!argv.includes('--apply')&&['preview','apply','rollback','resolve-close-timeout','rollback-close-timeout'].includes(phase)?reviewedHostPreviewDiagnostic(e):{};
  const next=diagnostic.next??(['LOCK_RECOVERY_REFUSED','COORDINATOR_STOP_TIMEOUT','MCP_TLS_POLICY_REJECTED','TOOL_PROCESS_IDENTITY_UNAVAILABLE','CT_ROLLBACK_AFTER_DEPLOY_ROLLBACK_REQUIRED'].includes(code)||code.startsWith('GLOBAL_HOOK')?e.next:undefined);
  const file=code.startsWith('CT_')&&typeof e.file==='string'&&!path.isAbsolute(e.file)&&e.file.split(/[\\/]/).every(p=>p&&p!=='.'&&p!=='..')?e.file:undefined;
  console.error(`${phase}: 拒绝继续 (${code})${file?'；file='+JSON.stringify(file):''}${next?'；'+next:''}`);console.error(JSON.stringify({ok:false,phase,code,file,next,...diagnostic}));process.exitCode=2;
}
