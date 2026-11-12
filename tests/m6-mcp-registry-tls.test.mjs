import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync,execFileSync} from 'node:child_process';
import {randomUUID,X509Certificate,createPublicKey,createPrivateKey} from 'node:crypto';
import {createNativeMcpPrivateStore,verifiedNativeMcpLaunchConfig} from '../stage/terminal-chat/native-mcp-private-config.mjs';
import {opensslPath,opensslSha256,tlsVerification,sha256,ensureRunRoot,cleanupRunRoot,writeEvidence,makeCa,makeLeaf,makeKey,makeMaterials,makeStore,aclProof,assertAcl} from './m6-mcp-registry-tls-fixtures.mjs';

after(()=>cleanupRunRoot());
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const runOwner={agentId:'agent-one',sessionId:'terminal-tls-fault',generation:'open:1',runId:'run-one',epoch:1};
const realpath=p=>fs.realpathSync.native?fs.realpathSync.native(p):fs.realpathSync(p);

test('normal provision and reads return exact immutable materials, pinned record digest and registry identity',async t=>{
 const f=await makeStore(),ca=makeCa(f.base),leaf=makeLeaf(ca,f.base),materials=makeMaterials(ca,leaf);
 let calls=0;const owner=()=>{calls++;return true;};
 const ref=await f.store.registryTls.provision({materials,assertRegistryOwner:owner});
 assert.deepEqual(Object.keys(ref).sort(),['id','kind','sha256','version']);assert.equal(ref.version,1);assert.equal(ref.kind,'registry-tls');assert.match(ref.id,uuid);assert.match(ref.sha256,/^[a-f0-9]{64}$/);assert.ok(Object.isFrozen(ref));assert.ok(calls>=2);
 const folder=path.join(f.privateRoot,ref.id),recordRaw=fs.readFileSync(path.join(folder,'record.json'),'utf8'),record=JSON.parse(recordRaw);
 assert.equal(sha256(recordRaw),ref.sha256);assert.equal(record.id,ref.id);assert.equal(record.kind,'registry-tls');assert.equal(record.materials.keySha256,sha256(leaf.keyPem));assert.equal(record.materials.certSha256,sha256(leaf.certPem));assert.equal(record.materials.caSha256,sha256(ca.certPem));
 const caCert=new X509Certificate(ca.certPem),leafCert=new X509Certificate(leaf.certPem),spkiSha=sha256(createPublicKey(createPrivateKey(leaf.keyPem)).export({type:'spki',format:'der'}));
 calls=0;const server=await f.store.registryTls.readServer(ref,{assertRegistryOwner:owner});
 assert.ok(calls>=2);assert.equal(server.keyPem,leaf.keyPem);assert.equal(server.certPem,leaf.certPem);assert.equal(server.caPem,ca.certPem);assert.ok(Object.isFrozen(server));assert.ok(Object.isFrozen(server.identity));
 assert.deepEqual(server.identity,record.identity);assert.equal(server.identity.registryPath,realpath(f.registry));assert.equal(server.identity.leafSpkiSha256,spkiSha);assert.equal(server.identity.caSha256,sha256(ca.certPem));assert.equal(server.identity.leafSha256,sha256(leaf.certPem));assert.equal(server.identity.caNotAfter,new Date(caCert.validTo).toISOString());assert.equal(server.identity.leafNotAfter,new Date(leafCert.validTo).toISOString());
 const stat=fs.statSync(realpath(f.registry),{bigint:true});assert.equal(server.identity.registryDevice,stat.dev.toString());assert.equal(server.identity.registryInode,stat.ino.toString());
 const folderProof=assertAcl(folder),keyProof=assertAcl(path.join(folder,'key.pem')),rootProof=assertAcl(f.privateRoot);assert.equal(server.identity.ownerSid,rootProof.owner);assert.equal(server.identity.ownerSid,folderProof.owner);
 calls=0;const trust=await f.store.registryTls.readTrust(ref,{assertRegistryOwner:owner});
 assert.ok(calls>=2);assert.equal(trust.caPath,path.join(folder,'ca.pem'));assert.equal(trust.caSha256,server.identity.caSha256);assert.equal(trust.leafSpkiSha256,spkiSha);assert.ok(Object.isFrozen(trust));assert.ok(Object.isFrozen(trust.identity));assert.ok(!('keyPem' in trust));assert.ok(!Object.values(trust).some(v=>typeof v==='string'&&/PRIVATE KEY|BEGIN /.test(v)));
 const snapshot=await f.store.createUpstreamSnapshot({owner:{agentId:'agent-one',sessionId:'terminal-tls-old',generation:'open:1'},upstream:{url:'http://127.0.0.1:12345/mcp/agents?callerAgentId=agent-one',headers:{'X-M6-Test':'synthetic-non-credential'}}});
 assert.equal(snapshot.kind,'upstream-open');
 writeEvidence('normal-identity.json',{ref,identity:server.identity,acl:{root:rootProof,folder:folderProof,key:keyProof}});
});

test('forged references, wrong registries and physical registry replacement are rejected without fallback',async()=>{
 const f=await makeStore(),ca=makeCa(f.base),leaf=makeLeaf(ca,f.base),ref=await f.store.registryTls.provision({materials:makeMaterials(ca,leaf),assertRegistryOwner:()=>true});
 const before=fs.readdirSync(f.privateRoot).sort();
 for(const forged of [{...ref,kind:'run-config'},{...ref,version:2},{...ref,id:'../escape'},{...ref,extra:'field'},null,{}])
  await assert.rejects(()=>f.store.registryTls.readServer(forged,{assertRegistryOwner:()=>true}),{code:'MCP_TLS_REF_INVALID'});
 await assert.rejects(()=>f.store.registryTls.readServer({...ref,id:randomUUID()},{assertRegistryOwner:()=>true}),{code:/^(MCP_PRIVATE_(ACL_FAILED|CORRUPT)|MCP_TLS_CORRUPT)$/});
 await assert.rejects(()=>f.store.registryTls.readServer({...ref,sha256:'0'.repeat(64)},{assertRegistryOwner:()=>true}),{code:/^(MCP_TLS_REF_INVALID|MCP_TLS_CORRUPT)$/});
 await assert.rejects(()=>f.store.registryTls.readServer(ref,{assertRegistryOwner:()=>true,extra:'field'}),{code:'MCP_TLS_REQUEST_INVALID'});
 const other=path.join(f.base,'other-registry');fs.mkdirSync(other);
 const otherStore=await createNativeMcpPrivateStore({directory:other,privateRoot:f.privateRoot,tlsVerification});
 await assert.rejects(()=>otherStore.registryTls.readServer(ref,{assertRegistryOwner:()=>true}),{code:'MCP_TLS_REGISTRY_MISMATCH'});
 fs.renameSync(f.registry,f.registry+'-old');fs.mkdirSync(f.registry);
 await assert.rejects(()=>f.store.registryTls.readServer(ref,{assertRegistryOwner:()=>true}),{code:'MCP_TLS_REGISTRY_MISMATCH'});
 await assert.rejects(()=>f.store.registryTls.readTrust(ref,{assertRegistryOwner:()=>true}),{code:'MCP_TLS_REGISTRY_MISMATCH'});
 assert.deepEqual(fs.readdirSync(f.privateRoot).sort(),before);
 writeEvidence('ref-registry-rejections.json',{forged:'MCP_TLS_REF_INVALID',wrongRegistry:'MCP_TLS_REGISTRY_MISMATCH',physicalReplacement:'MCP_TLS_REGISTRY_MISMATCH'});
});

test('invalid key, chain, SAN, purpose and validity materials never publish a reference',async()=>{
 const f=await makeStore(),ca=makeCa(f.base),leaf=makeLeaf(ca,f.base),materials=makeMaterials(ca,leaf),key2=makeLeaf(ca,f.base,{name:'key2'}),ca2=makeCa(f.base),leaf2=makeLeaf(ca2,f.base,{name:'leaf2'}),nonCa=makeCa(f.base,{name:'nonca',ca:false}),nonCaLeaf=makeLeaf(nonCa,f.base,{name:'nonca-leaf'});
 const reject=async(value,code)=>{await assert.rejects(()=>f.store.registryTls.provision({...value,assertRegistryOwner:()=>true}),{code});};
 const rejectMaterials=(value,code)=>reject({materials:value},code);
 await rejectMaterials({keyPem:key2.keyPem,certPem:leaf.certPem,caPem:ca.certPem},'MCP_TLS_KEY_INVALID');
 await rejectMaterials({keyPem:leaf.keyPem,certPem:leaf2.certPem,caPem:ca.certPem},'MCP_TLS_CERT_INVALID');
 await rejectMaterials({keyPem:leaf.keyPem,certPem:leaf.certPem,caPem:ca2.certPem},'MCP_TLS_CERT_INVALID');
 await rejectMaterials({keyPem:leaf.keyPem,certPem:leaf.certPem,caPem:leaf.certPem},'MCP_TLS_CERT_INVALID');
 await rejectMaterials(makeMaterials(nonCa,nonCaLeaf),'MCP_TLS_CERT_INVALID');
 const cnOnly=makeLeaf(ca,f.base,{name:'cn-only',san:null}),wrongIp=makeLeaf(ca,f.base,{name:'wrong-ip',san:'IP:127.0.0.2'}),dnsOnly=makeLeaf(ca,f.base,{name:'dns-only',san:'DNS:localhost'}),client=makeLeaf(ca,f.base,{name:'client',eku:'clientAuth'}),noEku=makeLeaf(ca,f.base,{name:'no-eku',eku:null});
 for(const bad of [cnOnly,wrongIp,dnsOnly,client,noEku])await rejectMaterials(makeMaterials(ca,bad),'MCP_TLS_CERT_INVALID');
 const now=Date.now(),expired=makeLeaf(ca,f.base,{name:'expired',start:now-7200000,end:now-3600000}),future=makeLeaf(ca,f.base,{name:'future',start:now+3600000,end:now+7200000}),short=makeLeaf(ca,f.base,{name:'short',start:now-3600000,end:now+30000}),long=makeLeaf(ca,f.base,{name:'long',start:now-3600000,end:now+259200000});
 for(const bad of [expired,future,short,long])await rejectMaterials(makeMaterials(ca,bad),'MCP_TLS_POLICY_REJECTED');
 const expiredCa=makeCa(f.base,{name:'expired-ca',start:now-7200000,end:now-3600000}),futureCa=makeCa(f.base,{name:'future-ca',start:now+3600000,end:now+7200000}),shortCa=makeCa(f.base,{name:'short-ca',start:now-3600000,end:now+30000});
 for(const badCa of [expiredCa,futureCa,shortCa]){const badLeaf=makeLeaf(badCa,f.base,{name:'leaf-'+badCa.dir.slice(-6)});await rejectMaterials(makeMaterials(badCa,badLeaf),'MCP_TLS_POLICY_REJECTED');}
 const encKey=makeKey(path.join(f.base,'pki','enc'),'enc-key.pem',['genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-aes-256-cbc','-pass','pass:m6-test']);
 await rejectMaterials({keyPem:fs.readFileSync(encKey,'utf8'),certPem:leaf.certPem,caPem:ca.certPem},'MCP_TLS_KEY_INVALID');
 const smallKey=makeKey(path.join(f.base,'pki','small'),'small-key.pem',['genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:1024']),smallLeaf=makeLeaf(ca,f.base,{name:'small',keyPath:smallKey});
 await rejectMaterials(makeMaterials(ca,smallLeaf),'MCP_TLS_KEY_INVALID');
 await assert.rejects(()=>f.store.registryTls.provision({materials:{...materials,extra:'x'},assertRegistryOwner:()=>true}),{code:'MCP_TLS_REQUEST_INVALID'});
 await assert.rejects(()=>f.store.registryTls.provision({materials:{...materials,certPem:leaf.certPem+ca.certPem},assertRegistryOwner:()=>true}),{code:'MCP_TLS_REQUEST_INVALID'});
 await assert.rejects(()=>f.store.registryTls.provision({materials:{...materials,keyPem:'x'.repeat(1048577)},assertRegistryOwner:()=>true}),{code:'MCP_TLS_REQUEST_INVALID'});
 await assert.rejects(()=>f.store.registryTls.provision({materials:{keyPem:'\n'.repeat(1048576),certPem:'\n'.repeat(1048576),caPem:'\n'.repeat(1048576)},assertRegistryOwner:()=>true}),{code:'MCP_TLS_REQUEST_INVALID'});
 await assert.rejects(()=>f.store.registryTls.provision({materials:materials,assertRegistryOwner:()=>true,extra:'x'}),{code:'MCP_TLS_REQUEST_INVALID'});
 await assert.rejects(()=>f.store.registryTls.provision({materials,assertRegistryOwner:undefined}),{code:'MCP_TLS_OWNER_REJECTED'});
 assert.deepEqual(fs.readdirSync(f.privateRoot),[],'in-memory validation rejects before creating a protected folder');
 writeEvidence('material-rejections.json',{wrongKey:'MCP_TLS_KEY_INVALID',wrongCa:'MCP_TLS_CERT_INVALID',cnOnly:'MCP_TLS_CERT_INVALID',wrongIp:'MCP_TLS_CERT_INVALID',nonServerAuth:'MCP_TLS_CERT_INVALID',timePolicy:'MCP_TLS_POLICY_REJECTED',encryptedKey:'MCP_TLS_KEY_INVALID',smallRsa:'MCP_TLS_KEY_INVALID',orphans:0});
});

test('broadened DACL, reparse replacement and byte tampering are rejected without repair',async t=>{
 const f=await makeStore(),ca=makeCa(f.base),leaf=makeLeaf(ca,f.base),ref=await f.store.registryTls.provision({materials:makeMaterials(ca,leaf),assertRegistryOwner:()=>true}),folder=path.join(f.privateRoot,ref.id);
 execFileSync('icacls.exe',[path.join(folder,'key.pem'),'/grant','*S-1-1-0:R'],{stdio:'pipe'});
 await assert.rejects(()=>f.store.registryTls.readServer(ref,{assertRegistryOwner:()=>true}),{code:'MCP_PRIVATE_ACL_FAILED'});
 assert.equal(aclProof(path.join(folder,'key.pem')).rules.length,2,'broadened file ACL is not silently repaired');
 execFileSync('icacls.exe',[folder,'/grant','*S-1-1-0:R'],{stdio:'pipe'});
 await assert.rejects(()=>f.store.registryTls.readTrust(ref,{assertRegistryOwner:()=>true}),{code:'MCP_PRIVATE_ACL_FAILED'});
 assert.equal(aclProof(folder).rules.length,2,'broadened folder ACL is not silently repaired');
 execFileSync('icacls.exe',[f.privateRoot,'/grant','*S-1-1-0:R'],{stdio:'pipe'});
 await assert.rejects(()=>f.store.registryTls.readServer(ref,{assertRegistryOwner:()=>true}),{code:'MCP_PRIVATE_ACL_FAILED'});
 assert.equal(aclProof(f.privateRoot).rules.length,2,'broadened root ACL is not silently repaired');
 const r=await makeStore({name:'reparse'}),rref=await r.store.registryTls.provision({materials:makeMaterials(ca,leaf),assertRegistryOwner:()=>true}),rfolder=path.join(r.privateRoot,rref.id),decoy=path.join(r.base,'decoy');fs.cpSync(rfolder,decoy,{recursive:true});fs.rmSync(rfolder,{recursive:true,force:true});fs.symlinkSync(decoy,rfolder,'junction');
 await assert.rejects(()=>r.store.registryTls.readServer(rref,{assertRegistryOwner:()=>true}),{code:/^MCP_PRIVATE_(PATH_INVALID|ACL_FAILED)$/});
 const k=await makeStore({name:'key-tamper'}),kref=await k.store.registryTls.provision({materials:makeMaterials(ca,leaf),assertRegistryOwner:()=>true});fs.appendFileSync(path.join(k.privateRoot,kref.id,'key.pem'),' ');
 await assert.rejects(()=>k.store.registryTls.readServer(kref,{assertRegistryOwner:()=>true}),{code:'MCP_TLS_CORRUPT'});
 const c=await makeStore({name:'cert-tamper'}),cref=await c.store.registryTls.provision({materials:makeMaterials(ca,leaf),assertRegistryOwner:()=>true});fs.appendFileSync(path.join(c.privateRoot,cref.id,'cert.pem'),' ');
 await assert.rejects(()=>c.store.registryTls.readTrust(cref,{assertRegistryOwner:()=>true}),{code:'MCP_TLS_CORRUPT'});
 const d=await makeStore({name:'record-tamper'}),dref=await d.store.registryTls.provision({materials:makeMaterials(ca,leaf),assertRegistryOwner:()=>true});fs.appendFileSync(path.join(d.privateRoot,dref.id,'record.json'),' ');
 await assert.rejects(()=>d.store.registryTls.readServer(dref,{assertRegistryOwner:()=>true}),{code:'MCP_TLS_CORRUPT'});
 const e=await makeStore({name:'extra-file'}),eref=await e.store.registryTls.provision({materials:makeMaterials(ca,leaf),assertRegistryOwner:()=>true});fs.writeFileSync(path.join(e.privateRoot,eref.id,'extra.bin'),'x');
 await assert.rejects(()=>e.store.registryTls.readServer(eref,{assertRegistryOwner:()=>true}),{code:'MCP_PRIVATE_CORRUPT'});
 const ownerProbe=path.join(f.base,'owner-probe.txt');fs.writeFileSync(ownerProbe,'x');const ownerAttempt=spawnSync('icacls.exe',[ownerProbe,'/setowner','*S-1-5-18'],{encoding:'utf8'});
 t.diagnostic('owner replacement capability: '+(ownerAttempt.status===0?'available':'environment-blocked exit '+ownerAttempt.status));
 writeEvidence('acl-tamper-rejections.json',{file:'MCP_PRIVATE_ACL_FAILED',folder:'MCP_PRIVATE_ACL_FAILED',root:'MCP_PRIVATE_ACL_FAILED',reparse:'MCP_PRIVATE_PATH_INVALID',keyTamper:'MCP_TLS_CORRUPT',certTamper:'MCP_TLS_CORRUPT',recordTamper:'MCP_TLS_CORRUPT',extraFile:'MCP_PRIVATE_CORRUPT',ownerReplacement:ownerAttempt.status===0?'available':'environment-blocked',ownerExit:ownerAttempt.status});
});

test('owner assertion failures and registry changes across the await never publish or return materials',async()=>{
 const f=await makeStore(),ca=makeCa(f.base),leaf=makeLeaf(ca,f.base),materials=makeMaterials(ca,leaf);
 for(const value of [false,undefined,null,0,'true'])await assert.rejects(()=>f.store.registryTls.provision({materials,assertRegistryOwner:()=>value}),{code:'MCP_TLS_OWNER_REJECTED'});
 await assert.rejects(()=>f.store.registryTls.provision({materials,assertRegistryOwner:async()=>({})}),{code:'MCP_TLS_OWNER_REJECTED'});
 await assert.rejects(()=>f.store.registryTls.provision({materials,assertRegistryOwner:()=>({then:(resolve,reject)=>reject('thenable-failure')})}),{code:'MCP_TLS_OWNER_REJECTED'});
 await assert.rejects(async()=>{try{await f.store.registryTls.provision({materials,assertRegistryOwner:()=>{throw Error('owner-down');}});}catch(error){assert.equal(error.code,'MCP_TLS_OWNER_REJECTED');assert.equal(error.cause?.message,'owner-down');throw error;}},{code:'MCP_TLS_OWNER_REJECTED'});
 await assert.rejects(async()=>{try{await f.store.registryTls.provision({materials,assertRegistryOwner:()=>{throw 'non-error';}});}catch(error){assert.equal(error.code,'MCP_TLS_OWNER_REJECTED');assert.equal(error.cause,'non-error');throw error;}},{code:'MCP_TLS_OWNER_REJECTED'});
 let count=0;await assert.rejects(()=>f.store.registryTls.provision({materials,assertRegistryOwner:()=>{count++;return count===1;}}),{code:'MCP_TLS_OWNER_REJECTED'});assert.equal(count,2);
 const ref=await f.store.registryTls.provision({materials,assertRegistryOwner:()=>true});
 let readCount=0,readError;try{await f.store.registryTls.readServer(ref,{assertRegistryOwner:()=>{readCount++;return readCount===1;}});}catch(error){readError=error;}assert.equal(readError?.code,'MCP_TLS_OWNER_REJECTED');assert.equal(readCount,2);assert.ok(!String(readError.message).includes('PRIVATE KEY'));
 const swap=await makeStore({name:'swap'}),swapMaterials=makeMaterials(ca,leaf);
 let swapped=false;const swapOwner=async()=>{if(!swapped){swapped=true;await new Promise(r=>setTimeout(r,20));fs.renameSync(swap.registry,swap.registry+'-moved');fs.mkdirSync(swap.registry);}return true;};
 await assert.rejects(()=>swap.store.registryTls.provision({materials:swapMaterials,assertRegistryOwner:swapOwner}),{code:'MCP_TLS_REGISTRY_MISMATCH'});
 const swapRead=await makeStore({name:'swap-read'}),swapReadRef=await swapRead.store.registryTls.provision({materials:makeMaterials(ca,leaf),assertRegistryOwner:()=>true});
 let readSwapped=false;const readSwapOwner=async()=>{if(!readSwapped){readSwapped=true;await new Promise(r=>setTimeout(r,20));fs.renameSync(swapRead.registry,swapRead.registry+'-moved');fs.mkdirSync(swapRead.registry);}return true;};
 await assert.rejects(()=>swapRead.store.registryTls.readServer(swapReadRef,{assertRegistryOwner:readSwapOwner}),{code:'MCP_TLS_REGISTRY_MISMATCH'});
 writeEvidence('owner-rejections.json',{falsey:'MCP_TLS_OWNER_REJECTED',thenableRejection:'MCP_TLS_OWNER_REJECTED',thrownErrorCause:'owner-down',nonErrorCause:'non-error',trueThenFalse:'MCP_TLS_OWNER_REJECTED',registrySwapDuringProvision:'MCP_TLS_REGISTRY_MISMATCH',registrySwapDuringRead:'MCP_TLS_REGISTRY_MISMATCH'});
});

function faultChild(config){
 const result=spawnSync(process.execPath,[path.resolve('tests/m6-mcp-registry-tls-fault-child.mjs')],{env:{...process.env,M6_FAULT:JSON.stringify({...config,opensslPath,opensslSha256,tlsVerification})},encoding:'utf8',timeout:60000,windowsHide:true,stdio:['ignore','pipe','pipe']});
 let output;try{output=JSON.parse(result.stdout);}catch{output={parse:false,stdout:String(result.stdout).slice(0,200),stderr:String(result.stderr).slice(0,300)};}
 return {status:result.status,signal:result.signal,output};
}
test('store IO and pinned tool failures leave no reference and no readable half material',async t=>{
 const f=await makeStore(),ca=makeCa(f.base),leaf=makeLeaf(ca,f.base),materials=makeMaterials(ca,leaf);
 const runRef=await f.store.createRunConfig({owner:runOwner,serverName:'paseo-native-run',localUrl:'http://127.0.0.1:23456/native-mcp/abcdefghijk',existingServerNames:[]}),runPath=path.join(f.privateRoot,runRef.id,'config.json'),runBefore=fs.readFileSync(runPath,'utf8');
 const valid=await f.store.registryTls.provision({materials,assertRegistryOwner:()=>true});
 const base={registry:f.registry,privateRoot:f.privateRoot,keyPemPath:leaf.keyPath,certPemPath:leaf.certPath,caPemPath:ca.certPath};
 const expectations={ 'openssl-hash':'MCP_TLS_OPENSSL_UNTRUSTED','openssl-timeout':'MCP_TLS_VERIFY_FAILED','openssl-nonzero':'MCP_TLS_VERIFY_FAILED','create-eio':'MCP_PRIVATE_ACL_FAILED','read-eio':'MCP_PRIVATE_ACL_FAILED','read-openssl-nonzero':'MCP_TLS_VERIFY_FAILED' };
 const results={};
 for(const mode of Object.keys(expectations)){
  const child=faultChild({...base,mode,ref:valid});assert.equal(child.status,0,`${mode} child failed: ${JSON.stringify(child.output)}`);assert.equal(child.output.ok,false,`${mode} unexpectedly succeeded`);assert.equal(child.output.code,expectations[mode],`${mode} code`);results[mode]={status:child.status,signal:child.signal,code:child.output.code,hasCause:child.output.hasCause};
 }
 const partial=faultChild({...base,mode:'partial-create'});assert.equal(partial.status,0);assert.equal(partial.output.ok,false);assert.match(partial.output.code,/^(MCP_PRIVATE_(ACL_FAILED|CORRUPT)|MCP_TLS_CORRUPT)$/);results['partial-create']={status:partial.status,code:partial.output.code,hasCause:partial.output.hasCause};
 const names=fs.readdirSync(f.privateRoot).filter(name=>name!==runRef.id&&name!==valid.id);assert.equal(names.length,5,'five protected orphans from create/openssl failures');let orphanCleanup=[],partialChecked=false;const rootOwner=aclProof(f.privateRoot).owner;
 try{
  for(const name of names){
   const orphan=path.join(f.privateRoot,name);const proof=assertAcl(orphan);assert.equal(proof.owner,rootOwner);
   const record=fs.readFileSync(path.join(orphan,'record.json'),'utf8'),files=fs.readdirSync(orphan).sort();assert.ok(files.includes('record.json')&&files.includes('key.pem')&&files.includes('cert.pem'));
   if(!files.includes('ca.pem')){
    partialChecked=true;const forged={version:1,kind:'registry-tls',id:name,sha256:sha256(record)};
    await assert.rejects(()=>f.store.registryTls.readServer(forged,{assertRegistryOwner:()=>true}),{code:/^(MCP_PRIVATE_(ACL_FAILED|CORRUPT)|MCP_TLS_CORRUPT)$/});
   }
  }
  assert.equal(partialChecked,true,'partial create orphan lacks ca.pem and cannot be read as a half set');
  assert.equal(fs.readFileSync(runPath,'utf8'),runBefore,'old run config bytes unchanged');await f.store.verifyRunConfig(runRef,{expectedOwner:runOwner});
  const next=await f.store.registryTls.provision({materials,assertRegistryOwner:()=>true});assert.notEqual(next.id,valid.id);assert.ok(!names.includes(next.id),'orphan is not adopted');assert.equal((await f.store.registryTls.readServer(next,{assertRegistryOwner:()=>true})).keyPem,leaf.keyPem);
 }finally{
  for(const name of names){const target=path.join(f.privateRoot,name),rel=path.relative(f.privateRoot,target);if(!rel.startsWith('..')&&uuid.test(name)){try{const proof=aclProof(target);if(proof.owner===rootOwner)fs.rmSync(target,{recursive:true,force:true});orphanCleanup.push({name,removed:!fs.existsSync(target)});}catch(error){orphanCleanup.push({name,error:String(error.code??error.message).slice(0,80)});}}}
 }
 assert.ok(orphanCleanup.every(row=>row.removed),'own orphans cleaned after identity check');
 results.orphans={count:names.length,protected:true,adopted:false,halfSetUnreadable:partialChecked,cleanup:orphanCleanup};results.oldRunConfig={bytesUnchanged:true,verify:'ok'};
 writeEvidence('fault-injection.json',results);
});

test('missing policy, malformed policy and non-Windows reject TLS without breaking old store calls',async()=>{
 const f=await makeStore({name:'no-policy',tls:false});
 for(const call of [()=>f.store.registryTls.provision({materials:{keyPem:'x',certPem:'x',caPem:'x'},assertRegistryOwner:()=>true}),()=>f.store.registryTls.readServer({version:1,kind:'registry-tls',id:randomUUID(),sha256:'0'.repeat(64)},{assertRegistryOwner:()=>true}),()=>f.store.registryTls.readTrust({version:1,kind:'registry-tls',id:randomUUID(),sha256:'0'.repeat(64)},{assertRegistryOwner:()=>true})])await assert.rejects(call,{code:'MCP_TLS_POLICY_REQUIRED'});
 const noPolicyRun=await f.store.createRunConfig({owner:runOwner,serverName:'paseo-native-run',localUrl:'http://127.0.0.1:23456/native-mcp/abcdefghijk',existingServerNames:[]});assert.equal((await f.store.readRunAuth(noPolicyRun,{expectedOwner:runOwner})).secret.length>=32,true);
 const badBase=path.join(ensureRunRoot(),'bad-policy-'+randomUUID());fs.mkdirSync(badBase,{recursive:true});const badRegistry=path.join(badBase,'registry'),badRoot=path.join(badBase,'private');fs.mkdirSync(badRegistry);
 for(const bad of [null,{}, {...tlsVerification,extra:1},{...tlsVerification,opensslPath:'relative/openssl.exe'},{...tlsVerification,opensslSha256:opensslSha256.toUpperCase()},{...tlsVerification,opensslSha256:opensslSha256.slice(1)},{...tlsVerification,minRemainingMs:0},{...tlsVerification,minRemainingMs:1.5},{...tlsVerification,maxValidityMs:Infinity},{...tlsVerification,maxValidityMs:'172800000'}])
  await assert.rejects(()=>createNativeMcpPrivateStore({directory:badRegistry,privateRoot:badRoot,tlsVerification:bad}),{code:'MCP_TLS_POLICY_INVALID'});
 const preBase=path.join(ensureRunRoot(),'preexisting-acl-'+randomUUID());fs.mkdirSync(preBase,{recursive:true});const preRegistry=path.join(preBase,'registry'),preRoot=path.join(preBase,'private');fs.mkdirSync(preRegistry);fs.mkdirSync(preRoot);
 await assert.rejects(()=>createNativeMcpPrivateStore({directory:preRegistry,privateRoot:preRoot,tlsVerification}),{code:'MCP_PRIVATE_ACL_FAILED'});
 const tls=await makeStore({name:'tls-compat'}),ca=makeCa(tls.base),leaf=makeLeaf(ca,tls.base),ref=await tls.store.registryTls.provision({materials:makeMaterials(ca,leaf),assertRegistryOwner:()=>true});
 const originalPlatform=process.platform;Object.defineProperty(process,'platform',{value:'linux'});
 try{await assert.rejects(()=>tls.store.registryTls.readServer(ref,{assertRegistryOwner:()=>true}),{code:'MCP_TLS_PLATFORM_UNSUPPORTED'});}
 finally{Object.defineProperty(process,'platform',{value:originalPlatform});}
 assert.equal(tls.store.locked.registryTls,undefined);assert.equal(tls.store.locked.provision,undefined);assert.equal(typeof tls.store.locked.createRunConfig,'function');
 await assert.rejects(()=>tls.store.revoke(ref,{expectedOwner:{agentId:'agent-one',sessionId:'terminal-tls-old',generation:'open:1'}}),{code:'MCP_PRIVATE_REF_INVALID'});
 await assert.rejects(()=>tls.store.verifyRunConfig(ref,{expectedOwner:runOwner}),{code:'MCP_PRIVATE_REF_INVALID'});
 await assert.rejects(()=>tls.store.readUpstreamSnapshot(ref,{expectedOpen:{agentId:'agent-one',sessionId:'terminal-tls-old',generation:'open:1'}}),{code:'MCP_PRIVATE_REF_INVALID'});
 const sid='terminal-tls-launch';fs.mkdirSync(path.join(tls.registry,'managed'),{recursive:true});fs.writeFileSync(path.join(tls.registry,'managed',sid+'.json'),JSON.stringify({nativeMcpLaunchContext:null}));
 await assert.rejects(()=>verifiedNativeMcpLaunchConfig({registry:tls.registry,acpSessionId:sid,nativeMcpRunConfig:ref,nativeMcpOpenGeneration:'formal:1'},()=> 'normal'),{code:'MCP_PRIVATE_REF_INVALID'});
 writeEvidence('policy-compat.json',{missingPolicy:'MCP_TLS_POLICY_REQUIRED',malformedPolicy:'MCP_TLS_POLICY_INVALID',preexistingRootAcl:'MCP_PRIVATE_ACL_FAILED',nonWindows:'MCP_TLS_PLATFORM_UNSUPPORTED',lockedTls:false,tlsRefToOldApis:'MCP_PRIVATE_REF_INVALID'});
});

test('concurrent provisions keep independent UUIDs and materials while lost owner never publishes',async()=>{
 const f=await makeStore(),ca=makeCa(f.base),leafA=makeLeaf(ca,f.base,{name:'a'}),leafB=makeLeaf(ca,f.base,{name:'b'}),delay=()=>new Promise(r=>setTimeout(r,20));
 const [refA,refB]=await Promise.all([f.store.registryTls.provision({materials:makeMaterials(ca,leafA),assertRegistryOwner:async()=>{await delay();return true;}}),f.store.registryTls.provision({materials:makeMaterials(ca,leafB),assertRegistryOwner:async()=>{await delay();return true;}})]);
 assert.notEqual(refA.id,refB.id);const [serverA,serverB]=await Promise.all([f.store.registryTls.readServer(refA,{assertRegistryOwner:()=>true}),f.store.registryTls.readServer(refB,{assertRegistryOwner:()=>true})]);assert.equal(serverA.keyPem,leafA.keyPem);assert.equal(serverB.keyPem,leafB.keyPem);assert.notEqual(serverA.keyPem,serverB.keyPem);
 let count=0;const lostOwner=async()=>{count++;return count===1;};
 const [good,lost]=await Promise.allSettled([f.store.registryTls.provision({materials:makeMaterials(ca,leafA),assertRegistryOwner:()=>true}),f.store.registryTls.provision({materials:makeMaterials(ca,leafB),assertRegistryOwner:lostOwner})]);
 assert.equal(good.status,'fulfilled');assert.equal(lost.status,'rejected');assert.equal(lost.reason.code,'MCP_TLS_OWNER_REJECTED');assert.equal(count,2);assert.equal((await f.store.registryTls.readServer(good.value,{assertRegistryOwner:()=>true})).keyPem,leafA.keyPem);
 writeEvidence('concurrent-provisions.json',{ids:[refA.id,refB.id],distinct:true,materialsIndependent:true,lostOwner:{status:lost.status,code:lost.reason.code},registryLockClaimed:false});
});

test('EC P-256 and P-384 private keys are accepted while RSA-1024 is not',async()=>{
 const f=await makeStore(),ca=makeCa(f.base);
 for(const curve of ['P-256','P-384']){const leaf=makeLeaf(ca,f.base,{name:'ec-'+curve,keyType:'ec',curve,start:Date.now()-60000,end:Date.now()+86400000});const ref=await f.store.registryTls.provision({materials:makeMaterials(ca,leaf),assertRegistryOwner:()=>true});const server=await f.store.registryTls.readServer(ref,{assertRegistryOwner:()=>true});assert.equal(server.keyPem,leaf.keyPem);assert.match(server.identity.leafSpkiSha256,/^[a-f0-9]{64}$/);}
});
