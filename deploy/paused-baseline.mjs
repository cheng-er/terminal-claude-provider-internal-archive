import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual,parseArgs} from 'node:util';
import {preflight,tree,validate} from './engine.mjs';
import {fail,sha} from './platform.mjs';

const json=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
function fileHash(file){
  try{return sha(fs.readFileSync(file));}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}
const snapshot=s=>({config:fileHash(s.config),settings:fileHash(s.settings),install:tree(s.install),
  state:tree(s.state),registry:tree(s.registry),oldRuntime:fileHash(s.oldRuntime),legacyManifest:fileHash(s.legacyManifest)});
async function pausedGate(s,o){
  const lock=path.join(s.registry,'coordinator.lock');
  if(fs.existsSync(lock)&&json(lock).tool==='m6-d1')fail('PAUSED_TOOL_LOCK_PRESENT');
  const gate=await preflight({...s,evidence:path.join(s.evidence,'paused-gate')},o);
  if(!Array.isArray(gate.processes)||gate.processes.length||!Array.isArray(gate.blockers)||gate.globalHooks?.state!=='absent')fail('PAUSED_OFFLINE_GATE');
  const config=json(s.config);
  if(Object.hasOwn(config.agents?.providers??{},'terminal-claude')||
      Object.hasOwn(config.plugins??{},'terminal-claude-provider'))fail('PAUSED_CONFIG_NOT_RESTORED');
  return {blockers:gate.blockers,active:gate.active,rollbackGate:gate.rollbackGate,daemonMcp:gate.daemonMcp,globalHooks:gate.globalHooks.state};
}
try{
  const {values,positionals}=parseArgs({allowPositionals:true,options:{spec:{type:'string'},names:{type:'string'},rehearsal:{type:'boolean'}}});
  if(positionals.length!==1||!['save','verify'].includes(positionals[0])||
      !path.isAbsolute(values.spec??'')||!path.isAbsolute(values.names??''))fail('PAUSED_BASELINE_USAGE');
  const s=json(values.spec),o={rehearsal:values.rehearsal,existingServerNames:json(values.names)};
  validate(s,o);
  const fingerprint=sha(Buffer.from(JSON.stringify(s))), file=path.join(s.evidence,'paused-baseline.json');
  const current=snapshot(s);
  if(positionals[0]==='verify'){
    const expected=json(file);
    if(expected.version!==1||expected.fingerprint!==fingerprint||!isDeepStrictEqual(current,expected.snapshot))fail('PAUSED_BASELINE_SHA_MISMATCH');
    const gate=await pausedGate(s,o);
    if(!isDeepStrictEqual(gate,expected.gate)||!isDeepStrictEqual(snapshot(s),current))fail('PAUSED_OFFLINE_GATE_CHANGED');
    console.log(JSON.stringify({ok:true,phase:'paused-restored',gate,hashesMatch:true}));
  }else{
    const gate=await pausedGate(s,o);
    if(!isDeepStrictEqual(snapshot(s),current))fail('PAUSED_BASELINE_CHANGED');
    fs.writeFileSync(file,JSON.stringify({version:1,fingerprint,snapshot:current,gate},null,2)+'\n',{flag:'wx'});
    console.log(JSON.stringify({ok:true,phase:'paused-baseline',gate}));
  }
}catch(error){
  console.error(JSON.stringify({ok:false,code:/^[A-Z][A-Z_0-9]+$/.test(error.code??'')?error.code:'PAUSED_BASELINE_FAILED'}));
  process.exitCode=1;
}
