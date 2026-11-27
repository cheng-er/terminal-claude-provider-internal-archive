import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';


const installRoot = process.env.P3_HOST_COMPAT_ROOT;
if (!installRoot) throw new Error('USE_HOST_COMPAT_RUNNER');
const fixtures = path.resolve(process.env.PLUGIN_P1_TEST_ROOT ??
  path.join(import.meta.dirname,'../../runs/t3c1/fixtures'));
const stage = path.resolve(import.meta.dirname,'../../stage/terminal-chat');

if (!process.versions.electron) {
  test('compiled provider regressions run under Paseo 0.16.2', async () => {
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^NODE_TEST_|^NODE_CHANNEL_/.test(key)));
    const result=await promisify(execFile)(path.join(installRoot, 'Paseo.exe'),
      ['--test','--test-reporter=tap',import.meta.filename], {
        env:{...env,ELECTRON_RUN_AS_NODE:'1',PLUGIN_P1_TEST_ROOT:fixtures,NODE_OPTIONS:''},windowsHide:true,timeout:50000,
      }).catch(error=>{throw Error(error.stdout+error.stderr);});
    assert.match(result.stdout,/# pass 2\b/);
  });
} else {
  const compiler = path.join(installRoot, "resources/app.asar/node_modules/@getpaseo/server/dist/server/server/plugins");
  const {compileDirectoryPlugin}=await import(pathToFileURL(path.join(compiler,'compiler-build.js')));
  const {evaluateBundle}=await import(pathToFileURL(path.join(compiler,'bundle-evaluator.js')));
  const {stagePlugin}=await import('../../stage/terminal-chat/tools/stage-plugin.mjs');
  const {writeTrustedRootsLocator}=await import('../../deploy/write-trusted-roots.mjs');

  async function until(fn,label) {
    const end=Date.now()+10000;
    while(Date.now()<end){const found=fn();if(found)return found;await delay(20);}
    assert.fail(label);
  }

  async function fixture(t,available) {
    await fs.mkdir(fixtures,{recursive:true});
    const root=await fs.mkdtemp(path.join(fixtures,'provider-'));
    const script=path.join(root,'bridge.mjs'), trace=path.join(root,'trace');
    await fs.writeFile(script,`
      import readline from 'node:readline';
      import fs from 'node:fs';
      const native='native-fixture';
      const record=event=>fs.appendFileSync(process.env.APPROVAL_TRACE,JSON.stringify({event,pid:process.pid,runtime:process.env.TERMINAL_CHAT_RUNTIME})+'\\n');
      const send=row=>console.log(JSON.stringify({jsonrpc:'2.0',...row}));
      const r=readline.createInterface({input:process.stdin});
      r.on('close',()=>record('exit'));
      r.on('line',line=>{
        const m=JSON.parse(line);
        if(m.method==='initialize')send({id:m.id,result:{protocolVersion:1,agentCapabilities:{loadSession:true,promptCapabilities:{image:true}}}});
        if(m.method==='session/new'){
          record('open');
          send({id:m.id,result:{sessionId:native}});
          const binding={sessionId:native,runId:'run-a'};
          send({method:'_terminal_chat/permission_bind',params:binding});
          for(const requestId of ['first','second'])send({method:'_terminal_chat/permission_requested',params:{...binding,requestId,questionIndex:0,toolCall:{title:'Fixture'},options:[{optionId:'allow',kind:'allow_once',name:'Allow'}]}});
        }
        if(m.method==='session/close')setTimeout(()=>send({id:m.id,result:{}}),40);
        if(m.method==='_terminal_chat/permission_reply')record('reply');
      });`);
    const runtime=path.join(root,'runtime.json'), plugin=path.join(root,'plugin');
    const runtimeBody=JSON.stringify({hiddenTerminal:true,managedEnabled:true,url:'ws://127.0.0.1:9',registry:root,nativeMcpPrivateRoot:path.join(root,'private')});
    stagePlugin(stage,plugin);
    await fs.writeFile(runtime,runtimeBody);
    await writeTrustedRootsLocator(plugin,runtime,{stateRoot:path.join(root,'state'),certificateRoot:path.join(root,'cert')});
    if(!available)await fs.unlink(runtime);
    const {serverBundle}=await compileDirectoryPlugin(plugin,'0.16.2');
    let provider,connection;
    t.after(async()=>{
      await connection?.close();
      assert.equal(path.dirname(root),fixtures);
      await fs.rm(root,{recursive:true,force:true});
    });
    evaluateBundle(serverBundle)({
      registerProvider(value){provider=value;},registerSettings(){return {};},handle(){},
    });
    assert.ok(provider,'provider must register even while the trusted runtime is missing');
    connection=await provider.connect({versions:[1],capabilities:['permission','session.configure','session.persistence'],
      launch:{command:process.execPath,args:[script],env:{...process.env,NODE_OPTIONS:'',APPROVAL_TRACE:trace,
        TERMINAL_CHAT_RUNTIME:path.join(root,'wrong.json')}}});
    const events=[];
    connection.onEvent(event=>events.push(event));
    const open=(requestId,sessionId='session')=>connection.send({type:'session.open',requestId,sessionId,history:'skip',
      config:{cwd:root,persist:true,mcpServers:{},settings:{},env:{}}});
    const opened=sessionId=>until(()=>events.find(e=>e.type==='session.ready'&&e.sessionId===sessionId),'session did not open');
    const records=async()=> (await fs.readFile(trace,'utf8')).trim().split('\n').map(JSON.parse);
    return {runtime,runtimeBody,connection,events,open,opened,records,catalogKey:()=>provider.getCatalogCacheKey({scope:'workspace',cwd:root})};
  }

  test('missing roots reject only the open and repaired roots work in the same provider', async t => {
    const {runtime,runtimeBody,connection,events,open,opened,records,catalogKey}=await fixture(t,false);
    const missingKey=await catalogKey();
    await open('missing');
    assert.deepEqual(events.find(e=>e.requestId==='missing')?.error?.code,'TRUSTED_ROOTS_UNAVAILABLE');
    await fs.writeFile(runtime,runtimeBody);
    assert.notEqual(await catalogKey(),missingKey);
    await open('recovered');
    await opened('session');
    const card=await until(()=>events.find(e=>e.type==='session.permission'),'missing card');
    await fs.unlink(runtime);
    await open('missing-again','other');
    assert.equal(events.find(e=>e.requestId==='missing-again')?.error?.code,'TRUSTED_ROOTS_UNAVAILABLE');
    await connection.send({type:'session.permission',sessionId:'session',permissionId:card.request.id,response:{behavior:'allow'}});
    await until(()=>events.find(e=>e.type==='session.permission_resolved'&&e.permissionId===card.request.id),'existing card did not settle');
    await connection.close();
    const trace=await records();
    assert.ok(trace.some(r=>r.event==='reply'&&r.runtime===runtime));
    assert.equal(trace.filter(r=>r.event==='open').length,1);
  });

  test('the root provider closes every card, delivers the SDK acknowledgement, and reopens the session ID', async t => {
    const {connection,events,open,opened,records}=await fixture(t,true);
    await open('initial');
    await opened('session');
    await until(()=>events.filter(e=>e.type==='session.permission').length===2,'initial cards missing');
    await connection.send({type:'session.close',requestId:'close',sessionId:'session'});
    assert.equal(events.filter(e=>e.type==='session.permission_resolved').length,2);
    assert.ok(events.some(e=>e.type==='session.closed'&&e.sessionId==='session'));
    assert.ok(events.some(e=>e.type==='request.completed'&&e.requestId==='close'));
    await open('reopened');
    await until(()=>events.filter(e=>e.type==='session.ready').length===2,'session ID did not reopen');
    await connection.close();
    const trace=await records();
    for(const row of trace.filter(r=>r.event==='open'))await until(()=>{
      try {process.kill(row.pid,0); return false;}
      catch(error){if(error.code==='ESRCH')return true;throw error;}
    },'provider left a bridge process running');
    assert.equal(trace.filter(r=>r.event==='open').length,2);
  });
}
