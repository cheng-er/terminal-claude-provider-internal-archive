import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const bridge=new URL('../../stage/terminal-chat/bridge.mjs',import.meta.url);
const evidence=process.env.T3B2B_TEST_EVIDENCE;
const scenarios=[
  ['normal','transport-closed'],
  ['exception','uncaught-exception'],
  ['rejection','unhandled-rejection'],
  ['stderr','uncaught-exception'],
  ['diagnostic-throws','uncaught-exception'],
];
for(const [scenario,reason] of scenarios)test('C3/C5 bridge '+scenario,async t=>{
  const dir=await fs.mkdtemp(path.join(evidence||os.tmpdir(),scenario+'-'));
  if(!evidence)t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const runtime=path.join(dir,'runtime.json');
  await fs.writeFile(runtime,JSON.stringify({registry:dir,paseoInstallRoot:dir,hiddenTerminal:true}));
  const env=Object.fromEntries(['SystemRoot','WINDIR','ComSpec','PATHEXT','PATH'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  Object.assign(env,{HOME:dir,USERPROFILE:dir,PASEO_HOME:dir,CLAUDE_CONFIG_DIR:dir,
    TERMINAL_CHAT_RUNTIME:runtime,TERMINAL_CHAT_PASEO_CONFIG:runtime,TERMINAL_CHAT_LOG_DIR:scenario==='stderr'?'':dir});
  // Only the test child loads this preload. The bridge is its main entry.
  const preload=path.join(dir,'preload.mjs');
  await fs.writeFile(preload,`
    import {writeFileSync} from 'node:fs';
    const scenario=process.env.BRIDGE_TEST_SCENARIO;
    if(scenario==='diagnostic-throws'){
      process.stderr.write=line=>{
        writeFileSync('attempted-diagnostic.json',line);
        throw Error('diagnostic writer failed');
      };
    }
    process.on('newListener',function onListener(event){
      if(event!=='unhandledRejection')return;
      process.off('newListener',onListener);
      setImmediate(()=>{
        process.send('ready');
        if(scenario==='rejection')Promise.reject(new TypeError('Private Marker'));
        else if(scenario!=='normal')setImmediate(()=>{throw new TypeError('Private Marker')});
      });
    });
  `);
  env.BRIDGE_TEST_SCENARIO=scenario;
  const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,fileURLToPath(bridge),'--terminal-chat-direct-mcp'],{env,cwd:dir,stdio:['pipe','pipe','pipe','ipc'],windowsHide:true});
  const timer=setTimeout(()=>child.kill(),15000);
  t.after(()=>{clearTimeout(timer);if(child.exitCode===null && child.signalCode===null)child.kill()});
  let stderr='',stdout='',start;
  child.stderr.setEncoding('utf8').on('data',s=>stderr+=s);
  child.stdout.setEncoding('utf8').on('data',s=>stdout+=s);
  child.on('message',msg=>{
    if(msg==='ready'){start=performance.now();if(scenario==='normal')child.stdin.end();}
  });
  const [code,signal]=await once(child,'close');
  const elapsedMs=Math.round(performance.now()-start);
  if(evidence)await fs.writeFile(path.join(dir,'result.json'),JSON.stringify({code,signal,elapsedMs,stdout,stderr},null,2));
  assert.ok(Number.isFinite(elapsedMs),stderr);
  assert.equal(signal,null);
  assert.equal(code,scenario==='normal'?0:1);
  assert.equal(stdout,'');
  const diagnostic={code:'TYPE',message:'Invalid input'};
  const line=JSON.stringify({event:'terminal-chat-diagnostic',...diagnostic})+'\n';
  if(scenario==='diagnostic-throws'){
    assert.equal(await fs.readFile(path.join(dir,'attempted-diagnostic.json'),'utf8'),line);
    assert.equal(stderr,'');
    return;
  }
  assert.equal(stderr,scenario==='normal'?'':line);
  if(scenario==='stderr'){
    assert.equal((await fs.readdir(dir)).filter(f=>f.endsWith('.ndjson')).length,0);
    return;
  }
  const raw=await fs.readFile(path.join(dir,'terminal-chat-bridge-unbound-'+child.pid+'.ndjson'),'utf8');
  assert.doesNotMatch(raw,/Private Marker/);
  const rows=raw.trim().split(/\r?\n/).map(JSON.parse);
  const payloads=event=>rows.filter(r=>r.event===event).map(r=>r.message);
  assert.deepEqual(payloads('bridge-exit'),[{code,reason}]);
  assert.deepEqual(payloads('terminal-chat-diagnostic'),[]);
  if(scenario==='normal'){t.diagnostic('stdin close to process close: '+elapsedMs+' ms');assert.ok(elapsedMs<1000);}
});
