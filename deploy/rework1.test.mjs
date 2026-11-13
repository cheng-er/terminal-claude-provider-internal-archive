import './test-support.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {X509Certificate} from 'node:crypto';
import {fixture,ownRoot,repo,options} from './test-support.mjs';
import * as m from './engine.mjs';
import * as p from './platform.mjs';

test('I-1 fixed issuance clock prevents the one-second boundary overrun',async t=>{
  const s=fixture(t),fixed=Math.floor(Date.now()/1000)*1000-10123;
  const result=await p.withRegistryLock(s,owner=>p.provision(s,owner,{now:()=>fixed}));
  const expectedFrom=Math.floor(fixed/1000)*1000,expectedTo=expectedFrom+365*86400000;
  for(const name of ['ca.pem','cert.pem']){
    const c=new X509Certificate(fs.readFileSync(path.join(s.privateRoot,result.nativeMcpTlsRef.id,name)));
    assert.equal(Date.parse(c.validFrom),expectedFrom);assert.equal(Date.parse(c.validTo),expectedTo);
  }
});
test('I-1 tool rejects CA or leaf one second beyond policy before storing',async t=>{
  assert.equal(typeof p.checkCertificateWindows,'function');
  const s=fixture(t);p.protect(s.privateRoot);const f=n=>path.join(s.privateRoot,n),base=Math.floor(Date.now()/1000)*1000-10000,Y=365*86400000,g=ms=>new Date(ms).toISOString().replace(/[-:T]/g,'').slice(0,14)+'Z';
  const openssl=a=>execFileSync(p.OPENSSL,a,{stdio:['ignore','pipe','pipe'],windowsHide:true});
  openssl(['genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',f('ca.key')]);openssl(['genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',f('leaf.key')]);openssl(['req','-new','-key',f('leaf.key'),'-subj','/CN=127.0.0.1','-out',f('leaf.csr')]);
  fs.writeFileSync(f('leaf.ext'),'[server]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n');
  const {createRegistryTlsNamespace}=await import('../stage/terminal-chat/native-mcp-registry-tls.mjs');
  for(const [caExtra,leafExtra]of [[0,0],[1000,0],[0,1000]]){
    openssl(['req','-new','-x509','-key',f('ca.key'),'-subj','/CN=M6-Registry-CA','-not_before',g(base),'-not_after',g(base+Y+caExtra),'-addext','basicConstraints=critical,CA:TRUE,pathlen:0','-addext','keyUsage=critical,keyCertSign,cRLSign','-addext','subjectKeyIdentifier=hash','-out',f('ca.pem')]);
    openssl(['x509','-req','-in',f('leaf.csr'),'-CA',f('ca.pem'),'-CAkey',f('ca.key'),'-set_serial','0x1234','-not_before',g(base),'-not_after',g(base+Y+leafExtra),'-extfile',f('leaf.ext'),'-extensions','server','-out',f('leaf.pem')]);
    const materials={keyPem:fs.readFileSync(f('leaf.key'),'utf8'),certPem:fs.readFileSync(f('leaf.pem'),'utf8'),caPem:fs.readFileSync(f('ca.pem'),'utf8')},check=()=>p.checkCertificateWindows(new X509Certificate(materials.caPem),new X509Certificate(materials.certPem),Date.now());
    if(caExtra||leafExtra)assert.throws(check,{code:'TLS_WINDOW_INVALID'});else assert.doesNotThrow(check);
    const ns=createRegistryTlsNamespace({directory:s.registry,privateRoot:s.privateRoot,tlsVerification:{opensslPath:p.OPENSSL,opensslSha256:p.OPENSSL_HASH,minRemainingMs:60000,maxValidityMs:Y},windowsAcl:()=>{throw Object.assign(Error('WINDOW_PASSED_REACHED_ACL'),{code:'WINDOW_PASSED_REACHED_ACL'});}});
    await assert.rejects(ns.provision({materials,assertRegistryOwner:async()=>true}),e=>{assert.equal(e.code,caExtra||leafExtra?'MCP_TLS_POLICY_REJECTED':'WINDOW_PASSED_REACHED_ACL');if(caExtra||leafExtra)assert.deepEqual(e.cause,{label:caExtra?'ca':'leaf'});return true;});
  }
});
test('I-1 repeat 24 real issuances retain the exact shared window',async t=>{
  const s=fixture(t);p.protect(s.privateRoot);
  for(let i=0;i<24;i++){let calls=0;const now=Date.now()-10000,materials=p.signMaterials(s.privateRoot,{now:()=>{calls++;return now;}}),ca=new X509Certificate(materials.caPem),leaf=new X509Certificate(materials.certPem);assert.equal(calls,1);assert.equal(ca.validFrom,leaf.validFrom);assert.equal(ca.validTo,leaf.validTo);assert.equal(Date.parse(ca.validTo)-Date.parse(ca.validFrom),365*86400000);p.checkCertificateWindows(ca,leaf,Date.now());}
  assert.deepEqual(fs.readdirSync(s.privateRoot),[]);
});
test('I-2 hard exit during code writes leaves a reclaimable tool lock',async t=>{
  const s=fixture(t),spec=path.join(s.rehearsalRoot,'spec.json');fs.writeFileSync(spec,JSON.stringify(s));
  await m.preflight(s,options);const preview=await m.preview(s,options);
  const child=path.join(s.rehearsalRoot,'crash-worker.mjs');
  fs.writeFileSync(child,`import fs from 'node:fs';import {apply} from ${JSON.stringify(pathToFileURL(path.join(repo,'deploy/engine.mjs')).href)};const s=JSON.parse(fs.readFileSync(process.argv[2]));await apply(s,{rehearsal:true,existingServerNames:[],reviewHash:process.argv[3],boundaries:{inventory:()=>[],ports:()=>({listening:[],reserved:[]}),afterWrite:op=>{if(op.label==='code')process.exit(9);}}});`);
  assert.throws(()=>execFileSync(process.execPath,[child,spec,preview.reviewHash],{stdio:'pipe',windowsHide:true}),e=>e.status===9);
  assert.ok(fs.existsSync(path.join(s.registry,'coordinator.lock')));
  const pf=await m.preflight(s,options);assert.ok(pf.blockers.includes('INTERRUPTED_TRANSACTION_ROLLBACK_REQUIRED'));
  assert.equal(fs.existsSync(path.join(s.registry,'coordinator.lock')),false);
  const r=await m.rollback(s,options);assert.equal((await m.rollback(s,{...options,apply:true,reviewHash:r.reviewHash})).ok,true);
  assert.equal(fs.readFileSync(path.join(s.install,'bridge.mjs'),'utf8'),'old code\r\n');assert.equal(JSON.parse(fs.readFileSync(s.settings)).hooks.SessionStart[0].hooks.length,1);
  assert.deepEqual(Object.keys(m.tree(s.install)),['bridge.mjs']);
});
test('I-2 foreign lock and a living tool owner remain blocked',async t=>{
  assert.equal(typeof m.recoverToolLock,'function');const s=fixture(t);
  fs.writeFileSync(path.join(s.registry,'coordinator.lock'),JSON.stringify({pid:process.pid,token:'test-only-lock'}));
  await assert.rejects(m.recoverToolLock(s,options),/LOCK_RECOVERY_REFUSED/);
  assert.ok(fs.existsSync(path.join(s.registry,'coordinator.lock')));fs.unlinkSync(path.join(s.registry,'coordinator.lock'));
  await m.preflight(s,options);const preview=await m.preview(s,options);
  await assert.rejects(m.apply(s,{...options,reviewHash:preview.reviewHash,boundaries:{...options.boundaries,afterWrite:async op=>{
    if(op.label==='code'){await assert.rejects(m.recoverToolLock(s,options),/LOCK_RECOVERY_REFUSED/);throw Error('TEST_STOP');}
  }}}),/TEST_STOP/);
});
test('I-2 rollback with corrupt or incomplete lock gives manual recovery guidance',async t=>{
  const s=fixture(t),lock=path.join(s.registry,'coordinator.lock');
  for(const raw of ['{',JSON.stringify({}),JSON.stringify({pid:1000001})]){fs.writeFileSync(lock,raw);await assert.rejects(m.rollback(s,options),e=>e.code==='LOCK_RECOVERY_REFUSED'&&typeof e.next==='string');assert.equal(fs.readFileSync(lock,'utf8'),raw);}
});
test('I-2 SIGINT records interrupted and releases the tool lease',async t=>{
  const s=fixture(t);await m.preflight(s,options);const v=await m.preview(s,options),spec=path.join(s.rehearsalRoot,'spec.json');fs.writeFileSync(spec,JSON.stringify(s));
  const script=path.join(s.rehearsalRoot,'signal-worker.mjs');fs.writeFileSync(script,`import fs from 'node:fs';import {apply} from ${JSON.stringify(pathToFileURL(path.join(repo,'deploy/engine.mjs')).href)};await apply(JSON.parse(fs.readFileSync(process.argv[2])),{rehearsal:true,existingServerNames:[],reviewHash:process.argv[3],boundaries:{inventory:()=>[],ports:()=>({listening:[],reserved:[]}),afterWrite:op=>{if(op.label==='code')process.emit('SIGINT');}}});`);
  assert.throws(()=>execFileSync(process.execPath,[script,spec,v.reviewHash],{stdio:'pipe',windowsHide:true}),e=>e.status===130);
  assert.equal(fs.existsSync(path.join(s.registry,'coordinator.lock')),false);assert.equal(JSON.parse(fs.readFileSync(path.join(s.evidence,'transaction.json'))).errorCode,'SIGNAL_SIGINT');const r=await m.rollback(s,options);assert.equal((await m.rollback(s,{...options,apply:true,reviewHash:r.reviewHash})).ok,true);
});
test('I-2 every owner field must match; unknown identity refuses; PID reuse permits recovery',async t=>{
  const s=fixture(t);await m.preflight(s,options);const preview=await m.preview(s,options);
  await assert.rejects(m.apply(s,{...options,reviewHash:preview.reviewHash,boundaries:{...options.boundaries,afterWrite:op=>{if(op.label==='code')throw Error('TEST_STOP');}}}),/TEST_STOP/);
  const journalFile=path.join(s.evidence,'transaction.json'),journal=JSON.parse(fs.readFileSync(journalFile)),token='test-only-recovery',owner={...journal.locks.at(-1),pid:1000001,tokenSha256:p.sha(token),state:'prepared'};journal.locks=[owner];fs.writeFileSync(journalFile,JSON.stringify(journal));
  const lockFile=path.join(s.registry,'coordinator.lock'),lock={...owner,token};delete lock.state;
  const dead={...options,boundaries:{...options.boundaries,processIdentity:()=>null}};
  for(const field of ['transactionId','pid','createdAt','commandSha256','tokenSha256']){fs.writeFileSync(lockFile,JSON.stringify({...lock,[field]:field==='pid'?1000002:'mismatch'}));await assert.rejects(m.recoverToolLock(s,dead),e=>e.code==='LOCK_RECOVERY_REFUSED'&&typeof e.next==='string');assert.ok(fs.existsSync(lockFile));}
  fs.writeFileSync(lockFile,JSON.stringify(lock));await assert.rejects(m.recoverToolLock(s,{...dead,boundaries:{...dead.boundaries,processIdentity:()=>({pid:owner.pid})}}),/LOCK_RECOVERY_REFUSED/);
  assert.equal(await m.recoverToolLock(s,{...dead,boundaries:{...dead.boundaries,processIdentity:()=>({pid:owner.pid,createdAt:'2099-01-01T00:00:00Z',commandSha256:p.sha('new process')})}}),true);assert.equal(fs.existsSync(lockFile),false);assert.equal(JSON.parse(fs.readFileSync(path.join(s.evidence,'lock-recovery.json'))).reason,'pid-reused');
});
test('I-3 real process inventory recognizes all Windows path spellings',async t=>{
  const root=ownRoot(t),install=path.join(root,'install');fs.mkdirSync(install);const script=path.join(install,'inventory-sleeper.mjs');fs.writeFileSync(script,'setTimeout(()=>{},60000);');
  const child=spawn(process.execPath,[script],{stdio:'ignore',windowsHide:true});
  try{
    await once(child,'spawn');
    for(const v of [install.replaceAll('\\','/'),install,install.toUpperCase(),install+'\\.\\',path.join(root,'elsewhere','..','install')]){
      const s={install:v,claudePath:'C:/not-present/claude.exe',nodePath:process.execPath,registry:path.join(root,'registry'),paseoInstallRoot:'C:/not-present-paseo',excludePids:[30336]};
      assert.ok(p.inventory(s).some(r=>r.pid===child.pid&&r.kind==='bridge-launcher-claude'),v);
    }
  }finally{child.kill();await once(child,'exit');}
});
test('I-3 command paths normalize dot segments, slash, case and trailing separators',()=>{
  const s={install:'D:/Synthetic/Install/',registry:'D:/Synthetic/State/Registry',nodePath:'C:/Program Files/nodejs/node.exe',claudePath:'D:/Synthetic/Tools/claude.exe',paseoInstallRoot:'C:/Program Files/Paseo'};
  for(const script of ['D:/synthetic/install/fixture.mjs','d:\\SYNTHETIC\\INSTALL\\.\\fixture.mjs','D:/Synthetic/other/../Install/fixture.mjs'])assert.equal(p.classifyProcesses([{pid:999001,exe:s.nodePath,command:`"${s.nodePath}" "${script}"`}],s)[0]?.kind,'bridge-launcher-claude');
  assert.equal(p.classifyProcesses([{pid:999001,exe:'d:\\SYNTHETIC\\tools\\.\\claude.exe',command:'ignored'}],s)[0]?.kind,'bridge-launcher-claude');
  assert.equal(p.classifyProcesses([{pid:999001,exe:'c:/PROGRAM FILES/paseo/bin/../Paseo.exe',command:'ignored'}],s)[0]?.kind,'daemon-app-plugin');
  const coor={pid:999001,exe:'c:/program files/nodejs/./node.exe',command:'"C:/Program Files/nodejs/node.exe" "D:/Synthetic/Install/tmp/../coordinator.mjs" --registry "d:\\SYNTHETIC\\STATE\\Registry\\."'};
  assert.equal(p.classifyProcesses([coor],s)[0]?.kind,'coordinator');assert.deepEqual(p.classifyProcesses([coor],{...s,excludePids:[999001]}),[]);
});
test('stop budget covers twice the offline loop plus margin',()=>{
  assert.equal(typeof m.stopBudgetMs,'function');assert.ok(m.stopBudgetMs({})>=90000);assert.equal(m.stopBudgetMs({stopTimeoutMs:120000}),120000);assert.throws(()=>m.stopBudgetMs({stopTimeoutMs:1000}),/STOP_TIMEOUT/);
});
test('Minor OpenSSL binary hash branch rejects tampered bytes',()=>{
  assert.throws(()=>p.assertOpenSsl(p.OPENSSL_HASH,()=>Buffer.from('tampered executable')),/OPENSSL_UNTRUSTED/);
});
test('Minor traditional registration has its own active blocker',async t=>{
  const s=fixture(t);fs.writeFileSync(path.join(s.registry,'traditional.json'),JSON.stringify({v:1,terminalId:'traditional',ended:false}));const pf=await m.preflight(s,options);assert.equal(pf.ok,false);assert.ok(pf.blockers.includes('ACTIVE_CONVERSATIONS'));assert.ok(pf.active.some(r=>r.kind==='traditional-registration'&&r.terminalId==='traditional'));
});
test('Minor rollback reports unowned extra installation files',async t=>{
  const s=fixture(t);await m.preflight(s,options);const v=await m.preview(s,options);await m.apply(s,{...options,reviewHash:v.reviewHash});
  fs.writeFileSync(path.join(s.install,'unowned-cache.bin'),'external');const r=await m.rollback(s,options);
  assert.deepEqual(r.installDifferences.unownedExtras,['unowned-cache.bin']);
  await assert.rejects(m.rollback(s,{...options,apply:true,reviewHash:r.reviewHash}),/INSTALL_UNOWNED/);
});
test('D2 online config rule compares owned values semantically',()=>{
  assert.equal(typeof m.ownedConfigMatches,'function');
  const a={pluginsEnabled:true,plugins:{'terminal-claude-provider':{enabled:true,path:'dir',source:'directory'}},agents:{providers:{'terminal-claude':{command:['node','bridge'],env:{TERMINAL_CHAT_RUNTIME:'runtime'}}}}};
  const c=structuredClone(a);c.ui={theme:'new'};assert.equal(m.ownedConfigMatches(a,c),true);c.agents.providers['terminal-claude'].command=['other'];assert.equal(m.ownedConfigMatches(a,c),false);
});
test('Minor preview supplies reviewable target values and is independent of cwd/git env',async t=>{
  const s=fixture(t),r=JSON.parse(fs.readFileSync(s.oldRuntime));r.clientSecret='preview-secret-sentinel';fs.writeFileSync(s.oldRuntime,JSON.stringify(r));await m.preflight(s,options);const before=process.cwd(),old=process.env.GIT_DIR;
  try{process.chdir(s.rehearsalRoot);process.env.GIT_DIR=path.join(s.rehearsalRoot,'not-git');const plan=await m.preview(s,options);assert.deepEqual(plan.targets.provider.command,[s.nodePath,path.join(s.install,'bridge.mjs')]);assert.equal(plan.targets.runtime.nativeMcpHttpsPort,s.httpsPort);assert.match(plan.targets.hooks.SessionStart,/--runtime/);assert.equal(plan.targets.runtime.nativeMcpTlsRef,'已生成/哈希（apply）');assert.doesNotMatch(JSON.stringify(plan),/preview-secret-sentinel/);assert.match(plan.targets.runtimeRetained.clientSecret.sha256,/^[a-f0-9]{64}$/);}
  finally{process.chdir(before);if(old===undefined)delete process.env.GIT_DIR;else process.env.GIT_DIR=old;}
});
