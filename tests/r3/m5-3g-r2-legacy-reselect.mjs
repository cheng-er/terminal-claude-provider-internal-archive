// Read-only import of register(); all writes go to a temp registry under this folder.
import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';
const [codeRoot,label]=process.argv.slice(2);
const {register}=await import(pathToFileURL(path.join(codeRoot,'hook','register.mjs')).href);
const base=path.join(import.meta.dirname,'tmp-'+label);fs.rmSync(base,{recursive:true,force:true});
const seq=async(name,steps)=>{const dir=path.join(base,name,'registry');fs.mkdirSync(dir,{recursive:true});const tr=id=>path.join(base,name,id+'.jsonl');
 const env={PASEO_TERMINAL_ID:'t1',PASEO_WORKSPACE_ID:'w1',TERMINAL_MIRROR_REGISTRY:dir};const out=[];
 for(const [ev,id,extra] of steps){fs.appendFileSync(tr(id),'{"x":1}\n');const r=await register(JSON.stringify({hook_event_name:ev,session_id:id,transcript_path:tr(id),cwd:base,...extra}),env);
  const reg=JSON.parse(fs.readFileSync(path.join(dir,'t1.json'),'utf8'));out.push(`${ev}(${id}${extra.source?',source='+extra.source:''}${extra.reason?',reason='+extra.reason:''}) -> written=${r.written}${r.pending?' pending':''} | reg.sessionId=${reg.sessionId} ended=${reg.ended} endReason=${reg.endReason} run=${reg.runId.slice(0,8)} pending=${reg.pendingSessionStart?.sessionId??'-'}`);}
 console.log('['+label+'] '+name);for(const l of out)console.log('   '+l);};
const A='aaaaaaaa-0000-4000-8000-000000000001',B='bbbbbbbb-0000-4000-8000-000000000002';
await seq('in-process-clear-then-resume-back',[['SessionStart',A,{source:'startup'}],['UserPromptSubmit',A,{}],['SessionEnd',A,{reason:'clear'}],['SessionStart',B,{source:'clear'}],['UserPromptSubmit',B,{}],['SessionEnd',B,{reason:'resume'}],['SessionStart',A,{source:'resume'}],['UserPromptSubmit',A,{}]]);
await seq('exit-then-new-process-resume-old',[['SessionStart',A,{source:'startup'}],['UserPromptSubmit',A,{}],['SessionEnd',A,{reason:'clear'}],['SessionStart',B,{source:'clear'}],['UserPromptSubmit',B,{}],['SessionEnd',B,{reason:'prompt_input_exit'}],['SessionStart',A,{source:'resume'}],['UserPromptSubmit',A,{}]]);
