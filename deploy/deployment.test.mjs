import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {ownRoot,fixture,options,repo} from './test-support.mjs';

const moduleFile = new URL('./engine.mjs', import.meta.url);
test('D1 部署入口存在且提供离线事务接口', async () => {
  assert.ok(fs.existsSync(moduleFile), '缺少部署事务引擎');
  const m = await import(moduleFile);
  for (const name of ['preflight','preview','apply','verify','rollback']) assert.equal(typeof m[name], 'function');
});
test('F6 online verify requires current generation 0.16.1 vendor and daemon log events',async()=>{
  const m=await import(moduleFile);assert.equal(typeof m.onlineLogReady,'function');
  const row=(event,at='2026-11-13T01:00:01Z',extra={})=>JSON.stringify({event,at,pid:42,...extra});
  const matching=row('vendor-version-match',undefined,{vendor:'0.16.1',daemon:'0.16.1'});
  const listening=row('mcp-listening',undefined,{tlsRef:'current-ref'}),created='2026-11-13T01:00:00Z';
  assert.equal(m.onlineLogReady(matching+'\n'+listening,42,created,'current-ref'),true);
  assert.equal(m.onlineLogReady(row('vendor-version-match',undefined,{vendor:'0.16.0-beta.2',daemon:'0.16.1'})+'\n'+listening,42,created,'current-ref'),false);
  assert.equal(m.onlineLogReady(row('vendor-version-match',undefined,{vendor:'0.16.1',daemon:'0.16.0-beta.2'})+'\n'+listening,42,created,'current-ref'),false);
  assert.equal(m.onlineLogReady(row('vendor-version-match','2026-11-12T01:00:00Z')+'\n'+listening,42,created,'current-ref'),false);
  assert.equal(m.onlineLogReady(matching+'\n'+listening+'\n'+row('vendor-version-mismatch'),42,created,'current-ref'),false);
  assert.equal(m.onlineLogReady(matching+'\n'+row('mcp-listening',undefined,{tlsRef:'old-ref'}),42,created,'current-ref'),false);
});

// Boundaries alone are injected: OS inventory/ports. Real file operations,
// pinned OpenSSL and the unchanged product ACL/TLS provision run in the fixture.
test('D1 synthetic deployment and rollback', async t => {
  assert.ok(fs.existsSync(moduleFile), '缺少部署事务引擎');
  const m = await import(moduleFile);
  const repo = path.resolve(import.meta.dirname, '..');
  const root = ownRoot(t);
  const s = Object.fromEntries(['home','state','registry','install','backup','evidence','privateRoot','paseoInstallRoot'].map(k => [k,path.join(root,k)]));
  for (const k of ['home','state','registry','install','evidence','paseoInstallRoot']) fs.mkdirSync(s[k],{recursive:true});
  Object.assign(s,{source:path.join(repo,'stage/terminal-chat'),oldRuntime:path.join(s.state,'terminal-chat-runtime.json'),settings:path.join(s.home,'settings.json'),config:path.join(s.home,'config.json'),legacyManifest:path.join(s.state,'backup-manifest.json'),reviewedCli:path.join(root,'reviewed-cli.json'),nodePath:process.execPath,claudePath:process.execPath,claudeMinVersion:'2.1.323',httpsPort:28470,rehearsalRoot:root});
  fs.writeFileSync(path.join(s.install,'bridge.mjs'),'old code\r\n');
  const originalRuntime = {registry:s.registry,url:'ws://127.0.0.1:29660/ws',hookPort:28468,managedEnabled:true,hiddenTerminal:true,claudePath:process.execPath};
  fs.writeFileSync(s.oldRuntime,JSON.stringify(originalRuntime));
  const command=`"${process.execPath}" "${path.join(s.install,'hook/register.mjs')}" --runtime "${s.oldRuntime}" --terminal-chat-owned-v1`;
  fs.writeFileSync(s.settings,JSON.stringify({hooks:{...Object.fromEntries(['SessionStart','UserPromptSubmit','SessionEnd'].map(e=>[e,[{hooks:[{type:'command',command,timeout:1}]}]])),...Object.fromEntries(['MessageDisplay','Stop','StopFailure'].map(e=>[e,[{hooks:[{type:'http',url:`http://127.0.0.1:28468/terminal-chat/${e}`,timeout:1}]}]]))},untouched:'settings secret sentinel'}));
  const provider={extends:'acp',command:[process.execPath,path.join(s.install,'bridge.mjs')],env:{TERMINAL_CHAT_RUNTIME:s.oldRuntime}};
  fs.writeFileSync(s.config,JSON.stringify({daemon:{mcp:{injectIntoAgents:true}},agents:{providers:{'terminal-claude':provider}},pluginsEnabled:true,plugins:{'better-paseo':{enabled:true}},unrelated:'config secret sentinel'}));
  fs.writeFileSync(s.legacyManifest,JSON.stringify({v:1,status:'active',targets:[s.settings,s.config,s.oldRuntime],owned:{command,provider},original:['sensitive legacy bytes']}));
  fs.writeFileSync(path.join(s.registry,'bindings.json'),JSON.stringify({v:1,bindings:{}}));
  const official=JSON.parse(fs.readFileSync(path.join(repo,'artifacts/m6/integrated-ebb9/reviewed-cli.json')));
  fs.writeFileSync(s.reviewedCli,JSON.stringify(official));
  const options={rehearsal:true,existingServerNames:[],boundaries:{inventory:()=>[],ports:()=>({listening:[],reserved:[]})}};
  // Official pin validation is real; synthetic Paseo install uses the explicitly
  // reviewed executable, never starts it. Root is only for process inventory.
  s.paseoInstallRoot='C:/Program Files/Paseo';
  const oldFiles = [s.config,s.settings,s.oldRuntime,s.legacyManifest].map(f=>fs.readFileSync(f));
  let p, result;
  await t.test('preflight/preview do not change application bytes',async()=>{
    const before=m.tree(s.install); const pf=await m.preflight(s,options);assert.equal(pf.ok,true);
    p=await m.preview(s,options);assert.equal(p.daemonMcp.enabled,true);assert.equal(p.daemonMcp.write,false);
    assert.deepEqual(m.tree(s.install),before);oldFiles.forEach((b,i)=>assert.deepEqual(fs.readFileSync([s.config,s.settings,s.oldRuntime,s.legacyManifest][i]),b));
  });
  await t.test('PowerShell single entry defaults apply phase to preview',()=>{
    const spec=path.join(root,'spec.json'),names=path.join(root,'names.json');fs.writeFileSync(spec,JSON.stringify(s));fs.writeFileSync(names,'[]');
    const output=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File',path.join(repo,'deploy/terminal-chat-deploy.ps1'),'-Phase','apply','-Spec',spec,'-ExistingServerNames',names,'-Node',process.execPath,'-Rehearsal'],{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:4*1024*1024});
    assert.match(output,/review-hash=/);assert.equal(fs.existsSync(s.backup),false);assert.deepEqual(fs.readFileSync(s.config),oldFiles[0]);
  });
  await t.test('review hash is mandatory',async()=>assert.rejects(m.apply(s,options),/REVIEW_REQUIRED/));
  await t.test('write-before hash mismatch refuses before mutation',async()=>{
    fs.appendFileSync(s.config,' ');await assert.rejects(m.apply(s,{...options,reviewHash:p.reviewHash}),/STALE/);fs.writeFileSync(s.config,oldFiles[0]);
  });
  await t.test('missing and invalid legacy runtime refuse',async()=>{
    fs.unlinkSync(s.oldRuntime);await assert.rejects(m.preflight(s,options),/OLD_RUNTIME/);
    fs.writeFileSync(s.oldRuntime,JSON.stringify({...originalRuntime,registry:s.state}));await assert.rejects(m.preflight(s,options),/RUNTIME_SHAPE/);fs.writeFileSync(s.oldRuntime,oldFiles[2]);
  });
  await t.test('active managed conversations and close-timeout block',async()=>{
    fs.mkdirSync(path.join(s.registry,'managed'));const f=path.join(s.registry,'managed/terminal-active.json');
    for(const state of ['running','close-timeout']){fs.writeFileSync(f,JSON.stringify({state,acpSessionId:'terminal-active',agentId:'agent'}));const pf=await m.preflight(s,options);assert.equal(pf.ok,false);if(state==='running'){assert.ok(pf.blockers.includes('ACTIVE_CONVERSATIONS'));assert.ok(pf.active.some(x=>x.sessionId==='terminal-active'));}else{assert.ok(pf.blockers.some(x=>x.startsWith('ROLLBACK_GATE_BLOCKED')));assert.equal(pf.rollbackGate.closeTimeout,1);}}
    fs.unlinkSync(f);await m.preflight(s,options);p=await m.preview(s,options);
  });
  await t.test('production paths and MCP collision fail closed',async()=>{
    await assert.rejects(m.preflight({...s,registry:'D:/CCSwitch/RemoteAgent/terminal-chat-state/terminal-chat-registry'},options),/REHEARSAL/);
    await assert.rejects(m.preflight({...s,home:process.env.USERPROFILE},options),/REHEARSAL/);
    await assert.rejects(m.preflight(s,{...options,existingServerNames:['paseo']}),/SERVER_COLLISION/);
  });
  await t.test('OpenSSL mismatch and official pin tamper fail closed',async()=>{
    assert.throws(()=>m.assertOpenSsl('0'.repeat(64)),/OPENSSL/);
    const raw=fs.readFileSync(s.reviewedCli);const pin=JSON.parse(raw);pin.admissionPin.files[0].sha256='0'.repeat(64);fs.writeFileSync(s.reviewedCli,JSON.stringify(pin));await assert.rejects(m.preflight(s,options),/CLI_PIN/);fs.writeFileSync(s.reviewedCli,raw);
  });
  await t.test('busy and excluded ports, live daemon refuse',async()=>{
    for (const ports of [{listening:[28470],reserved:[]},{listening:[],reserved:[[28460,28480]]}]) assert.equal((await m.preflight(s,{...options,boundaries:{...options.boundaries,ports:()=>ports}})).ok,false);
    assert.equal((await m.preflight(s,{...options,boundaries:{...options.boundaries,inventory:()=>[{pid:123,kind:'daemon',createdAt:'now'}]}})).ok,false);
    await m.preflight(s,options);p=await m.preview(s,options);
  });
  await t.test('apply migrates runtime, provider, three hooks, manifest and vendor',async()=>{
    result=await m.apply(s,{...options,reviewHash:p.reviewHash});assert.equal(result.ok,true);
    assert.equal(fs.existsSync(s.oldRuntime),false);const runtime=JSON.parse(fs.readFileSync(path.join(s.registry,'terminal-chat-runtime.json')));
    assert.equal(runtime.registry,s.registry);assert.ok(runtime.paseoCli.admissionPin);assert.equal(runtime.nativeMcpExistingServerNames.length,0);
    assert.equal(runtime.nativeMcpTlsVerification.maxValidityMs,365*86400000);
    const config=JSON.parse(fs.readFileSync(s.config));assert.equal(config.agents.providers['terminal-claude'].extends,undefined);assert.deepEqual(config.daemon,{mcp:{injectIntoAgents:true}});assert.equal(config.plugins['better-paseo'].enabled,true);
    assert.equal(JSON.parse(fs.readFileSync(s.legacyManifest)).v,2);
    const st=JSON.parse(fs.readFileSync(s.settings));for(const e of ['SessionStart','UserPromptSubmit','SessionEnd'])assert.ok(st.hooks[e][0].hooks[0].command.includes(path.join(s.registry,'terminal-chat-runtime.json')));for(const e of ['MessageDisplay','Stop','StopFailure'])assert.deepEqual(st.hooks[e],JSON.parse(oldFiles[1]).hooks[e]);
    assert.deepEqual(m.tree(s.install),m.tree(s.source));
  });
  await t.test('offline verify reads product TLS trust and expiry',async()=>{
    const v=await m.verify(s,options);assert.equal(v.ok,true);assert.ok(Date.parse(v.certificateNotAfter)>Date.now()+364*86400000);assert.equal(v.onlineVerified,false);
  });
  await t.test('C1 product rejects old runtime alias and passes registry path to missing-ref verification',async()=>{
    const {verifiedNativeMcpLaunchConfig}=await import('../stage/terminal-chat/native-mcp-private-config.mjs');
    const runtimeFile=path.join(s.registry,'terminal-chat-runtime.json'),ref={version:1,kind:'run-config',id:randomUUID(),generation:'config:1'},sid='terminal-c1';
    const managed=path.join(s.registry,'managed',sid+'.json');fs.writeFileSync(managed,JSON.stringify({state:'archived',nativeMcpLaunchContext:{version:1,runConfig:ref,openGeneration:'formal:1'}}));fs.copyFileSync(runtimeFile,s.oldRuntime);
    const job={registry:s.registry,acpSessionId:sid,agentId:'agent-c1',runId:'run-c1',epoch:1,nativeMcpRunConfig:ref,nativeMcpOpenGeneration:'formal:1',runtimeFile:s.oldRuntime};
    try{await assert.rejects(verifiedNativeMcpLaunchConfig(job,()=> 'current'),{code:'MCP_PRIVATE_RUNTIME_UNSUPPORTED'});job.runtimeFile=runtimeFile;await assert.rejects(verifiedNativeMcpLaunchConfig(job,()=> 'current'),e=>{assert.equal(e.code,'MCP_PRIVATE_ACL_FAILED');assert.match(e.stack,/verifyRunConfig/);return true;});}finally{fs.unlinkSync(managed);fs.unlinkSync(s.oldRuntime);}
  });
  await t.test('lock heartbeat refreshes during a blocking provision window',async()=>{
    await m.withRegistryLock(s,async assertOwner=>{const f=path.join(s.registry,'coordinator.lock');const a=fs.statSync(f).mtimeMs;execFileSync(process.execPath,['-e','const t=Date.now()+2600;while(Date.now()<t){}']);assert.ok(fs.statSync(f).mtimeMs>a);assert.equal(await assertOwner(),true);});
  });
  await t.test('rollback preview keeps code intact; unknown receipts block',async()=>{
    const f=path.join(s.registry,'native-send-receipts/terminal-test/a.json');fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify({phase:'unknown'}));await assert.rejects(m.rollback(s,options),/UNRESOLVED/);fs.unlinkSync(f);
    const r=await m.rollback(s,options);assert.equal(r.dryRun,true);assert.deepEqual(m.tree(s.install),m.tree(s.source));
  });
  await t.test('owned field edits and stale rollback review refuse without overwriting',async()=>{
    const raw=fs.readFileSync(s.config),c=JSON.parse(raw);c.agents.providers['terminal-claude'].command=['different'];fs.writeFileSync(s.config,JSON.stringify(c));
    await assert.rejects(m.rollback(s,options),/OWNED/);assert.deepEqual(JSON.parse(fs.readFileSync(s.config)).agents.providers['terminal-claude'].command,['different']);fs.writeFileSync(s.config,raw);
    const r=await m.rollback(s,options);fs.appendFileSync(s.config,' ');await assert.rejects(m.rollback(s,{...options,apply:true,reviewHash:r.reviewHash}),/STALE/);fs.writeFileSync(s.config,raw);
  });
  await t.test('rollback preserves unrelated concurrent edits and raw original bytes',async()=>{
    const c=JSON.parse(fs.readFileSync(s.config));c.addedAfter='keep me';fs.writeFileSync(s.config,JSON.stringify(c));
    const st=JSON.parse(fs.readFileSync(s.settings));st.hooks.SessionStart[0].hooks.push({type:'command',command:'echo keep'});fs.writeFileSync(s.settings,JSON.stringify(st));
    const r=await m.rollback(s,options);const done=await m.rollback(s,{...options,apply:true,reviewHash:r.reviewHash});assert.equal(done.ok,true);
    const restored=JSON.parse(fs.readFileSync(s.config));assert.equal(restored.addedAfter,'keep me');assert.deepEqual(restored.agents.providers['terminal-claude'],provider);assert.equal(restored.plugins['terminal-claude-provider'],undefined);
    assert.equal(JSON.parse(fs.readFileSync(s.settings)).hooks.SessionStart[0].hooks[1].command,'echo keep');
    assert.deepEqual(fs.readFileSync(s.oldRuntime),oldFiles[2]);assert.deepEqual(fs.readFileSync(s.legacyManifest),oldFiles[3]);assert.equal(fs.readFileSync(path.join(s.install,'bridge.mjs'),'utf8'),'old code\r\n');assert.equal(fs.existsSync(path.join(s.registry,'terminal-chat-runtime.json')),false);
  });
  await t.test('logs and public manifests exclude raw secrets, PEM and lock token',()=>{
    for(const dir of [s.evidence])for(const name of fs.readdirSync(dir)){const text=fs.readFileSync(path.join(dir,name),'utf8');assert.doesNotMatch(text,/config secret sentinel|settings secret sentinel|sensitive legacy bytes|BEGIN .*PRIVATE KEY|"token"/);}
    assert.deepEqual(fs.readdirSync(s.privateRoot).filter(n=>n.startsWith('signing-')),[]);
  });
  await t.test('each mutation stage can be rolled back after interruption',async tt=>{
    for(const label of ['suspend-hooks','code','new-runtime','old-runtime','config','final-hooks','legacy-manifest','concurrent-settings'])await tt.test(label,async st=>{
      const nextRoot=ownRoot(st);
      const n=Object.fromEntries(Object.entries(s).map(([k,v])=>[k,typeof v==='string'?v.replace(root,nextRoot):v]));
      for(const k of ['home','state','registry','install','evidence'])fs.mkdirSync(n[k],{recursive:true});
      for(const [i,k]of ['config','settings','oldRuntime','legacyManifest'].entries()){
        const value=JSON.parse(oldFiles[i]);
        function remap(v){if(typeof v==='string')return v.replaceAll(root,nextRoot);if(Array.isArray(v))return v.map(remap);if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,remap(x)]));return v;}
        fs.writeFileSync(n[k],JSON.stringify(remap(value)));
      }
      fs.copyFileSync(s.reviewedCli,n.reviewedCli);fs.writeFileSync(path.join(n.install,'bridge.mjs'),'original\r\n');fs.writeFileSync(path.join(n.registry,'bindings.json'),JSON.stringify({v:1,bindings:{}}));
      const originals=['config','settings','oldRuntime','legacyManifest'].map(k=>fs.readFileSync(n[k]));
      const mockCoordinator={pid:987654,createdAt:'2026-11-13T00:00:00.000Z',kind:'coordinator',command:`node "${path.join(n.install,'coordinator.mjs')}" --registry "${n.registry}"`};
      const lock=path.join(n.registry,'coordinator.lock');let sawStop=false;
      const localOptions=label==='new-runtime'?{...options,boundaries:{...options.boundaries,inventory:()=>{
        if(sawStop)return [];
        if(!fs.existsSync(lock))return [];
        if(fs.existsSync(path.join(n.registry,'stop-request.json'))){assert.equal(fs.readFileSync(path.join(n.install,'bridge.mjs'),'utf8'),'original\r\n');assert.equal(JSON.parse(fs.readFileSync(n.settings)).hooks.SessionStart[0].hooks.length,0);fs.unlinkSync(lock);sawStop=true;return [];}
        return [mockCoordinator];
      }}}:options;
      if(label==='new-runtime')fs.writeFileSync(lock,JSON.stringify({pid:mockCoordinator.pid,token:'synthetic-lock-secret',startedAt:mockCoordinator.createdAt}));
      await m.preflight(n,localOptions);const p=await m.preview(n,localOptions);let edited=false;
      await assert.rejects(m.apply(n,{...localOptions,reviewHash:p.reviewHash,boundaries:{...localOptions.boundaries,afterWrite:op=>{
        if(label==='concurrent-settings'&&op.label==='code'&&!edited){edited=true;const st=JSON.parse(fs.readFileSync(n.settings));st.thirdParty='keep';fs.writeFileSync(n.settings,JSON.stringify(st));}
        if(op.label===label)throw Error('INJECTED_INTERRUPTION');
      }}}),label==='concurrent-settings'?/STALE_WRITE/:/INJECTED/);
      if(label==='new-runtime')assert.equal(sawStop,true);
      const r=await m.rollback(n,options);assert.equal((await m.rollback(n,{...options,apply:true,reviewHash:r.reviewHash})).ok,true);
      ['config','settings','oldRuntime','legacyManifest'].forEach((k,i)=>{if(label==='concurrent-settings'&&k==='settings'){const st=JSON.parse(fs.readFileSync(n.settings));assert.equal(st.thirdParty,'keep');delete st.thirdParty;assert.deepEqual(st,JSON.parse(originals[i]));}else assert.deepEqual(fs.readFileSync(n[k]),originals[i]);});assert.equal(fs.readFileSync(path.join(n.install,'bridge.mjs'),'utf8'),'original\r\n');assert.equal(fs.existsSync(path.join(n.registry,'terminal-chat-runtime.json')),false);
    });
  });
  if(process.env.M6_D1_EVIDENCE_ROOT){
    if(!path.isAbsolute(process.env.M6_D1_EVIDENCE_ROOT))throw Error('ABSOLUTE_EVIDENCE_REQUIRED');
    const evidenceOut=path.join(process.env.M6_D1_EVIDENCE_ROOT,'synthetic-evidence',process.versions.node);fs.mkdirSync(evidenceOut,{recursive:true});
    for(const name of fs.readdirSync(s.evidence))fs.copyFileSync(path.join(s.evidence,name),path.join(evidenceOut,name));
  }
});

test('candidate manifest rejects old manifest, wrong counts, and tampered source files while accepting integrated candidate', async t => {
  const m = await import(moduleFile);
  const {pathToFileURL} = await import('node:url');
  const s = fixture(t);
  const manifest = JSON.parse(fs.readFileSync(path.join(repo,'deploy/candidate-manifest.json'),'utf8'));
  assert.equal(manifest.base, m.BASE);
  assert.equal(Object.keys(manifest.files).length, m.CANDIDATE_FILE_COUNT);
  assert.equal(m.CANDIDATE_FILE_COUNT, 309);

  // New manifest against integrated tree passes.
  assert.equal((await m.preflight(s,options)).ok, true);

  // Tampering any tracked file or adding/removing a file fails closed.
  const tamperedSource = path.join(s.rehearsalRoot,'tampered-source');
  fs.cpSync(s.source, tamperedSource, {recursive:true});
  const launcher = path.join(tamperedSource,'managed-launcher.mjs');
  const origLauncher = fs.readFileSync(launcher);
  fs.appendFileSync(launcher,' ');
  await assert.rejects(m.preflight({...s,source:tamperedSource},options),/CANDIDATE_HASH/);
  fs.writeFileSync(launcher,origLauncher);

  const icon = path.join(tamperedSource,'provider/icon.svg');
  const origIcon = fs.readFileSync(icon);
  fs.appendFileSync(icon,' ');
  await assert.rejects(m.preflight({...s,source:tamperedSource},options),/CANDIDATE_HASH/);
  fs.unlinkSync(icon);
  await assert.rejects(m.preflight({...s,source:tamperedSource},options),/CANDIDATE_FILES/);
  fs.writeFileSync(icon,origIcon);
  fs.writeFileSync(path.join(tamperedSource,'unlisted.mjs'),'');
  await assert.rejects(m.preflight({...s,source:tamperedSource},options),/CANDIDATE_FILES/);

  // Scratch deploy copy checks both a short current manifest and a previous candidate.
  const scratchDeploy = path.join(s.rehearsalRoot,'scratch-deploy');
  fs.mkdirSync(scratchDeploy,{recursive:true});
  fs.copyFileSync(path.join(repo,'deploy/platform.mjs'),path.join(scratchDeploy,'platform.mjs'));
  const origEngine = fs.readFileSync(path.join(repo,'deploy/engine.mjs'),'utf8');
  fs.writeFileSync(path.join(scratchDeploy,'engine.mjs'),origEngine);
  const oldFiles = structuredClone(manifest.files);
  delete oldFiles['provider/icon.svg'];

  // Empty manifest fails CANDIDATE_MANIFEST.
  fs.writeFileSync(path.join(scratchDeploy,'candidate-manifest.json'),JSON.stringify({base:m.BASE,files:{}}));
  const emptyMod = await import(pathToFileURL(path.join(scratchDeploy,'engine.mjs')).href+'?case=empty');
  await assert.rejects(emptyMod.preflight(s,options),/CANDIDATE_MANIFEST/);

  // A manifest missing one file fails CANDIDATE_MANIFEST.
  fs.writeFileSync(path.join(scratchDeploy,'candidate-manifest.json'),JSON.stringify({base:m.BASE,files:oldFiles}));
  const shortMod = await import(pathToFileURL(path.join(scratchDeploy,'engine.mjs')).href+'?case=short');
  await assert.rejects(shortMod.preflight(s,options),/CANDIDATE_MANIFEST/);

  // A previous manifest accepted by its own count still fails on the new source tree.
  const oldBase = '9cbac6f62a4a5660bec87dccdd1e4ee7316909dd';
  fs.writeFileSync(path.join(scratchDeploy,'engine.mjs'),origEngine.replace(m.BASE,oldBase).replace('CANDIDATE_FILE_COUNT='+m.CANDIDATE_FILE_COUNT,'CANDIDATE_FILE_COUNT='+Object.keys(oldFiles).length));
  fs.writeFileSync(path.join(scratchDeploy,'candidate-manifest.json'),JSON.stringify({base:oldBase,files:oldFiles}));
  const oldMod = await import(pathToFileURL(path.join(scratchDeploy,'engine.mjs')).href+'?case=old');
  await assert.rejects(oldMod.preflight(s,options),/CANDIDATE_FILES/);
});

for(const drift of ['add','delete','replace','replace during writes','late source addition','late install addition']){
  test('R7-1 rejects '+drift+' after approval',async t=>{
    const m=await import(moduleFile),s=fixture(t);
    const source=path.join(s.rehearsalRoot,'candidate');
    fs.cpSync(s.source,source,{recursive:true});
    s.source=source;
    const receipt='delivery-receipt.mjs',extra='unreviewed.mjs';
    const original=m.tree(s.install),settings=fs.readFileSync(s.settings);
    assert((await m.preflight(s,options)).ok);
    const preview=await m.preview(s,options),approved=preview.inputs.source;
    assert(Object.hasOwn(approved,receipt));
    assert(!Object.hasOwn(approved,extra));
    const late=drift.startsWith('late '),during=drift==='replace during writes';
    const changedRoot=drift==='late install addition'?s.install:s.source;
    const editedFile=path.join(changedRoot,drift==='delete'||drift.startsWith('replace')?receipt:extra);
    let injected=false;
    const afterWrite=op=>{
      if(op.label!==(late?'legacy-manifest':during?'code':'suspend-hooks'))return;
      if(during&&path.basename(op.file)!=='bridge.mjs')return;
      injected=true;
      if(drift==='delete')fs.unlinkSync(editedFile);
      else if(drift.startsWith('replace'))fs.appendFileSync(editedFile,'\n// unapproved bytes\n');
      else fs.writeFileSync(editedFile,'// unapproved file\n',{flag:'wx'});
    };
    const applyOptions={...options,reviewHash:preview.reviewHash,boundaries:{...options.boundaries,afterWrite}};
    const result=await m.apply(s,applyOptions).catch(error=>({error}));
    assert(injected,'test must change the tree after the approval comparison');
    if(result.ok){
      const installed=m.tree(s.install),verified=await m.verify(s,options);
      t.diagnostic(JSON.stringify({drift,apply:result.ok,verify:verified.ok,
        approvedReceiptSha:approved[receipt],installedReceiptSha:installed[receipt]??null,
        extraInstalled:Object.hasOwn(installed,extra)}));
    }
    assert.equal(result.error?.code,drift==='late install addition'?'CODE_READBACK_FAILED':'STALE_SOURCE');
    const tx=JSON.parse(fs.readFileSync(path.join(s.evidence,'transaction.json')));
    assert.equal(tx.status,'interrupted');
    assert(!fs.existsSync(path.join(s.evidence,'apply.json')));
    assert(!tx.ops.some(op=>op.label==='code'&&path.basename(op.file)===extra));
    if(!late&&!during){
      assert.deepEqual(m.tree(s.install),original);
      assert(!tx.ops.some(op=>op.label==='code'));
    }
    if(during){
      assert(tx.ops.some(op=>op.label==='code'&&path.basename(op.file)==='bridge.mjs'));
      assert(!tx.ops.some(op=>op.label==='code'&&path.basename(op.file)===receipt));
      assert(!fs.existsSync(path.join(s.install,receipt)));
    }
    if(drift==='late install addition'){
      assert.equal(fs.readFileSync(editedFile,'utf8'),'// unapproved file\n');
    }else{
      const rollback=await m.rollback(s,options);
      assert((await m.rollback(s,{...options,apply:true,reviewHash:rollback.reviewHash})).ok);
      assert.deepEqual(m.tree(s.install),original);
      assert.deepEqual(fs.readFileSync(s.settings),settings);
    }
  });
}

test('R7-1 verify rejects a journal that records unapproved installed bytes',async t=>{
  const m=await import(moduleFile),s=fixture(t);
  assert((await m.preflight(s,options)).ok);
  const preview=await m.preview(s,options);
  assert((await m.apply(s,{...options,reviewHash:preview.reviewHash})).ok);
  assert((await m.verify(s,options)).ok);
  const extra=path.join(s.install,'unreviewed.mjs');
  fs.writeFileSync(extra,'// unapproved file\n',{flag:'wx'});
  const journal=path.join(s.evidence,'transaction.json'),tx=JSON.parse(fs.readFileSync(journal));
  assert.deepEqual(tx.installed,preview.inputs.source);
  tx.installed=m.tree(s.install);
  fs.writeFileSync(journal,JSON.stringify(tx));
  await assert.rejects(m.verify(s,options),{code:'INSTALLED_TREE_CHANGED'});
  assert.equal(fs.readFileSync(extra,'utf8'),'// unapproved file\n');
});
