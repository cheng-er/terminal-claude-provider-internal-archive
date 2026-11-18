import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual,parseArgs} from 'node:util';
import {preflight,tree,validate} from './engine.mjs';
import {canonicalPath,fail,sha} from './platform.mjs';

const json=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const specFingerprint=s=>sha(Buffer.from(JSON.stringify(s)));
function fileHash(file){
  try{return sha(fs.readFileSync(file));}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}
const snapshot=s=>({config:fileHash(s.config),settings:fileHash(s.settings),install:tree(s.install),
  state:tree(s.state),registry:tree(s.registry),oldRuntime:fileHash(s.oldRuntime),legacyManifest:fileHash(s.legacyManifest)});
async function pausedGate(s,o){
  const lock=path.join(s.registry,'coordinator.lock');
  if(fs.existsSync(lock)&&json(lock).tool==='m6-d1')fail('PAUSED_TOOL_LOCK_PRESENT');
  const source={...s,evidence:path.join(s.evidence,'paused-gate')};
  const tool=path.join(s.evidence,'recovery-code','tool');
  if(canonicalPath(import.meta.dirname)===canonicalPath(path.join(tool,'deploy'))){
    source.source=path.join(tool,'stage','terminal-chat');
    const original=path.resolve(s.source,'../..');
    const originalPin=path.join(original,'artifacts','m6','integrated-ebb9','reviewed-cli.json');
    if(canonicalPath(s.reviewedCli)===canonicalPath(originalPin))
      source.reviewedCli=path.join(tool,path.relative(original,originalPin));
  }
  const gate=await preflight(source,o);
  if(!Array.isArray(gate.processes)||gate.processes.length||!Array.isArray(gate.blockers)||gate.globalHooks?.state!=='absent')fail('PAUSED_OFFLINE_GATE');
  const config=json(s.config);
  if(Object.hasOwn(config.agents?.providers??{},'terminal-claude')||
      Object.hasOwn(config.plugins??{},'terminal-claude-provider'))fail('PAUSED_CONFIG_NOT_RESTORED');
  return {blockers:gate.blockers,active:gate.active,rollbackGate:gate.rollbackGate,daemonMcp:gate.daemonMcp,globalHooks:gate.globalHooks.state};
}
async function main(){
  const {values,positionals}=parseArgs({allowPositionals:true,options:{spec:{type:'string'},names:{type:'string'},rehearsal:{type:'boolean'}}});
  const [mode]=positionals;
  if(positionals.length!==1||!['save','verify','check-spec'].includes(mode)||
      !path.isAbsolute(values.spec??'')||(mode!=='check-spec'&&!path.isAbsolute(values.names??'')))fail('PAUSED_BASELINE_USAGE');
  const s=json(values.spec);
  if(mode==='check-spec'){
    const expected=json(path.join(s.evidence,'paused-baseline.json'));
    if(expected?.version!==1||expected.fingerprint!==specFingerprint(s)||!expected.snapshot||!expected.gate)fail('PAUSED_BASELINE_SPEC_MISMATCH');
    console.log(JSON.stringify({ok:true,phase:'paused-spec-matched'}));
    return;
  }
  const o={rehearsal:values.rehearsal,existingServerNames:json(values.names)};
  validate(s,o);
  const fingerprint=specFingerprint(s), file=path.join(s.evidence,'paused-baseline.json');
  const current=snapshot(s);
  if(mode==='verify'){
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
}

try{await main();}catch(error){
  console.error(JSON.stringify({ok:false,code:/^[A-Z][A-Z_0-9]+$/.test(error.code??'')?error.code:'PAUSED_BASELINE_FAILED'}));
  process.exitCode=1;
}
