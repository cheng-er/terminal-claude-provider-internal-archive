import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const bridge=new URL('../../stage/terminal-chat/bridge.mjs',import.meta.url);
const logging=new URL('./logging.mjs',bridge);
const evidence=process.env.T3B2B_TEST_EVIDENCE;
const scenarios=[
  ['normal','transport-closed'],
  ['exception','uncaught-exception'],
  ['rejection','unhandled-rejection'],
  ['stderr','uncaught-exception'],
  ['flush-throws','uncaught-exception'],
];
for(const [scenario,reason] of scenarios)test('C3/C5 bridge '+scenario,async t=>{
  const dir=await fs.mkdtemp(path.join(evidence||os.tmpdir(),scenario+'-'));
  if(!evidence)t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const runtime=path.join(dir,'runtime.json');
  await fs.writeFile(runtime,JSON.stringify({registry:dir,paseoInstallRoot:dir}));
  const env=Object.fromEntries(['SystemRoot','WINDIR','ComSpec','PATHEXT','PATH'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  Object.assign(env,{HOME:dir,USERPROFILE:dir,PASEO_HOME:dir,CLAUDE_CONFIG_DIR:dir,
    TERMINAL_CHAT_RUNTIME:runtime,TERMINAL_CHAT_PASEO_CONFIG:runtime,TERMINAL_CHAT_LOG_DIR:scenario==='stderr'?'':dir});
  // This entry exists only in the test child. Keep stdin open during fatal events.
  const script=`
    await import(`+JSON.stringify(bridge.href)+`);
    const scenario=process.argv[1];
    if(scenario==='flush-throws'){
      const log=(await import(`+JSON.stringify(logging.href)+`)).processDiagnosticSink();
      const flush=log.flush;
      log.flush=async()=>{await flush();process.send('flush threw');throw Error('flush marker')};
    }
    process.send('ready');
    if(scenario==='rejection')Promise.reject(new TypeError('Private Marker'));
    else if(scenario!=='normal')setImmediate(()=>{throw new TypeError('Private Marker')});
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',script,scenario],{env,cwd:dir,stdio:['pipe','pipe','pipe','ipc'],windowsHide:true});
  const timer=setTimeout(()=>child.kill(),15000);
  t.after(()=>{clearTimeout(timer);if(child.exitCode===null && child.signalCode===null)child.kill()});
  let stderr='',stdout='',start,flushThrew=false;
  child.stderr.setEncoding('utf8').on('data',s=>stderr+=s);
  child.stdout.setEncoding('utf8').on('data',s=>stdout+=s);
  child.on('message',msg=>{
    if(msg==='flush threw')flushThrew=true;
    if(msg==='ready'){start=performance.now();if(scenario==='normal')child.stdin.end();}
  });
  const [code,signal]=await once(child,'close');
  const elapsedMs=Math.round(performance.now()-start);
  if(evidence)await fs.writeFile(path.join(dir,'result.json'),JSON.stringify({code,signal,elapsedMs,stdout,stderr,flushThrew},null,2));
  assert.ok(Number.isFinite(elapsedMs),stderr);
  assert.equal(signal,null);
  assert.equal(code,scenario==='normal'?0:1);
  assert.equal(stdout,'');
  const diagnostic={code:'TYPE',message:'Invalid input'};
  if(scenario==='stderr'){
    assert.equal(stderr,JSON.stringify({event:'terminal-chat-diagnostic',...diagnostic})+'\n');
    assert.equal((await fs.readdir(dir)).filter(f=>f.endsWith('.ndjson')).length,0);
    return;
  }
  assert.equal(stderr,'');
  const raw=await fs.readFile(path.join(dir,'terminal-chat-bridge-unbound-'+child.pid+'.ndjson'),'utf8');
  assert.doesNotMatch(raw,/Private Marker|flush marker/);
  const rows=raw.trim().split(/\r?\n/).map(JSON.parse);
  const payloads=event=>rows.filter(r=>r.event===event).map(r=>r.message);
  assert.deepEqual(payloads('bridge-exit'),[{code,reason}]);
  assert.deepEqual(payloads('terminal-chat-diagnostic'),scenario==='normal'?[]:[diagnostic]);
  if(scenario==='flush-throws')assert.ok(flushThrew);
  if(scenario==='normal'){t.diagnostic('stdin close to process close: '+elapsedMs+' ms');assert.ok(elapsedMs<1000);}
});
