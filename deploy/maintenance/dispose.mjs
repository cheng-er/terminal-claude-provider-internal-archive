import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {withRegistryLock} from '../platform.mjs';
import {disposeApply as disposeApplyCore,disposePlanFor,disposePreviewDetailed} from '../../stage/terminal-chat/maintenance/dispose-core.mjs';

const actionOrder=['RUN_NOT_ENDED','STALE_INTENT_CONFLICT','ORPHAN_DELIVERY_LEDGER','ATTACHMENT_RETIRED_UNVERIFIED',
  'MCP_CONTROL_UNAVAILABLE_NOTICE','CLEAR_RECEIPT_RESIDUE','UNPROVEN_BINDINGS','CORRUPT_BINDINGS_EVIDENCE'];

function classifyInChild({registry,agentsRoot}){
  const entry=fileURLToPath(new URL('./dispose-child.mjs',import.meta.url));
  return new Promise((resolve,reject)=>{
    execFile(process.execPath,[entry,registry,agentsRoot],{windowsHide:true,encoding:'utf8',maxBuffer:256*1024*1024,timeout:600000},(error,stdout)=>{
      const failure=Object.assign(Error('DISPOSE_CLASSIFY_FAILED'),{code:'DISPOSE_CLASSIFY_FAILED',detail:{}});
      if(error){reject(failure);return;}
      try{resolve(JSON.parse(stdout));}catch{reject(failure);}
    });
  });
}

export async function disposePreview({registry,agentsRoot}={}){
  return (await disposePreviewDetailed({registry,agentsRoot,classify:classifyInChild})).preview;
}

export {disposePlanFor};

export async function disposeApply(options={}){
  return disposeApplyCore({...options,classify:classifyInChild,
    withLock:(registry,run)=>withRegistryLock({registry},run)});
}
