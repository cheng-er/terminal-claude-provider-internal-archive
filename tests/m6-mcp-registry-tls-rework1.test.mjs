import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {sha256,writeEvidence,makeCa,makeLeaf,makeKey,makeMaterials,makeStore,aclProof,assertAcl,cleanupRunRoot,runRoot} from './m6-mcp-registry-tls-fixtures.mjs';

after(()=>cleanupRunRoot());
const delay=()=>new Promise(resolve=>setTimeout(resolve,20));
async function validFixture(){
 const f=await makeStore({name:'rework1'}),ca=makeCa(f.base),leaf=makeLeaf(ca,f.base),materials=makeMaterials(ca,leaf),ref=await f.store.registryTls.provision({materials,assertRegistryOwner:()=>true});
 return {...f,ca,leaf,materials,ref,folder:path.join(f.privateRoot,ref.id)};
}
async function rejected(promise){let error;try{await promise;}catch(value){error=value;}return error;}
function restoreAcl(target){execFileSync('icacls.exe',[target,'/remove:g','*S-1-1-0'],{stdio:'pipe'});}

test('final owner await ca.pem change rejects readTrust',async()=>{
 const f=await validFixture(),caPath=path.join(f.folder,'ca.pem'),original=fs.readFileSync(caPath,'utf8');let calls=0;
 const error=await rejected(f.store.registryTls.readTrust(f.ref,{assertRegistryOwner:async()=>{if(++calls===2){await delay();fs.writeFileSync(caPath,'tampered-during-final-await');}return true;}}));
 fs.writeFileSync(caPath,original);assert.equal(error?.code,'MCP_TLS_CORRUPT');assert.equal(calls,2);assert.equal((await f.store.registryTls.readTrust(f.ref,{assertRegistryOwner:()=>true})).caSha256,sha256(original));
});

test('final owner await root DACL grant rejects readServer',async()=>{
 const f=await validFixture();let calls=0;
 const error=await rejected(f.store.registryTls.readServer(f.ref,{assertRegistryOwner:async()=>{if(++calls===2){await delay();execFileSync('icacls.exe',[f.privateRoot,'/grant','*S-1-1-0:(RX)'],{stdio:'pipe'});}return true;}}));
 restoreAcl(f.privateRoot);assertAcl(f.privateRoot);assert.equal(error?.code,'MCP_PRIVATE_ACL_FAILED');assert.equal(calls,2);
});

test('final owner await record change rejects readServer',async()=>{
 const f=await validFixture(),recordPath=path.join(f.folder,'record.json'),original=fs.readFileSync(recordPath,'utf8');let calls=0;
 const error=await rejected(f.store.registryTls.readServer(f.ref,{assertRegistryOwner:async()=>{if(++calls===2){await delay();fs.writeFileSync(recordPath,original+' ');}return true;}}));
 fs.writeFileSync(recordPath,original);assert.equal(error?.code,'MCP_TLS_CORRUPT');assert.equal(calls,2);
});

test('final owner await folder and file DACL grants reject',async()=>{
 const f=await validFixture();let calls=0;
 const folderError=await rejected(f.store.registryTls.readServer(f.ref,{assertRegistryOwner:async()=>{if(++calls===2){await delay();execFileSync('icacls.exe',[f.folder,'/grant','*S-1-1-0:(RX)'],{stdio:'pipe'});}return true;}}));
 restoreAcl(f.folder);assertAcl(f.folder);assert.equal(folderError?.code,'MCP_PRIVATE_ACL_FAILED');assert.equal(calls,2);
 calls=0;
 const fileError=await rejected(f.store.registryTls.readTrust(f.ref,{assertRegistryOwner:async()=>{if(++calls===2){await delay();execFileSync('icacls.exe',[path.join(f.folder,'key.pem'),'/grant','*S-1-1-0:R'],{stdio:'pipe'});}return true;}}));
 restoreAcl(path.join(f.folder,'key.pem'));assertAcl(path.join(f.folder,'key.pem'));assert.equal(fileError?.code,'MCP_PRIVATE_ACL_FAILED');assert.equal(calls,2);
});

test('final owner await key.pem change rejects readServer',async()=>{
 const f=await validFixture(),keyPath=path.join(f.folder,'key.pem'),original=fs.readFileSync(keyPath,'utf8');let calls=0;
 const error=await rejected(f.store.registryTls.readServer(f.ref,{assertRegistryOwner:async()=>{if(++calls===2){await delay();fs.writeFileSync(keyPath,original+' ');}return true;}}));
 fs.writeFileSync(keyPath,original);assert.equal(error?.code,'MCP_TLS_CORRUPT');assert.equal(calls,2);
});

test('provision final owner await ca.pem change does not publish',async()=>{
 const f=await makeStore({name:'rework1-provision'}),ca=makeCa(f.base),leaf=makeLeaf(ca,f.base),materials=makeMaterials(ca,leaf),before=new Set(fs.readdirSync(f.privateRoot));let calls=0,ref;
 const error=await rejected((async()=>{ref=await f.store.registryTls.provision({materials,assertRegistryOwner:async()=>{if(++calls===2){await delay();const id=fs.readdirSync(f.privateRoot).find(name=>!before.has(name));fs.writeFileSync(path.join(f.privateRoot,id,'ca.pem'),'tampered-during-final-await');}return true;}});})());
 assert.equal(error?.code,'MCP_TLS_CORRUPT');assert.equal(ref,undefined);assert.equal(calls,2);
});

test('provision final owner await root DACL grant does not publish',async()=>{
 const f=await makeStore({name:'rework1-provision-acl'}),ca=makeCa(f.base),leaf=makeLeaf(ca,f.base),materials=makeMaterials(ca,leaf);let calls=0,ref;
 const error=await rejected((async()=>{ref=await f.store.registryTls.provision({materials,assertRegistryOwner:async()=>{if(++calls===2){await delay();execFileSync('icacls.exe',[f.privateRoot,'/grant','*S-1-1-0:(RX)'],{stdio:'pipe'});}return true;}});})());
 restoreAcl(f.privateRoot);assertAcl(f.privateRoot);assert.equal(error?.code,'MCP_PRIVATE_ACL_FAILED');assert.equal(ref,undefined);assert.equal(calls,2);
});

test('fixture generates private keys only under a verified protected root and refuses unprotected roots',async()=>{
 const f=await makeStore({name:'rework1-key-root'});
 assert.ok(f.keyRoot,'makeStore must expose the verified key generation root');
 const keyRootProof=assertAcl(f.keyRoot),baseProof=aclProof(f.base),privateProof=aclProof(f.privateRoot);
 const ca=makeCa(f.base),caDir=path.dirname(ca.keyPath);assert.equal(caDir,f.keyRoot);assertAcl(caDir);
 const leaf=makeLeaf(ca,f.base),leafDir=path.dirname(leaf.keyPath);assert.equal(leafDir,f.keyRoot);assertAcl(leafDir);
 const key=makeKey(f.base,'probe-key',['genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048']);assert.equal(path.dirname(key),f.keyRoot);assertAcl(path.dirname(key));
 const reviewStyle=await makeStore({name:'rework1-review-style'}),reviewCa=makeCa(reviewStyle.privateRoot),reviewLeaf=makeLeaf(reviewCa,reviewStyle.privateRoot);
 assert.equal(path.dirname(reviewCa.keyPath),reviewStyle.privateRoot);assert.equal(path.dirname(reviewLeaf.keyPath),reviewStyle.privateRoot);const reviewProof=assertAcl(reviewStyle.privateRoot);
 const unsafe=path.join(f.base,'unsafe');fs.mkdirSync(unsafe);
 assert.throws(()=>makeCa(unsafe),/M6_TLS_KEY_ROOT_UNPROTECTED/);assert.deepEqual(fs.readdirSync(unsafe),[]);
 writeEvidence('rework1-fixture-proof.json',{runRoot,base:baseProof,privateRoot:privateProof,keyRoot:keyRootProof,keyPaths:[ca.keyPath,leaf.keyPath,key],reviewStyle:{privateRoot:reviewProof,keyPaths:[reviewCa.keyPath,reviewLeaf.keyPath]},unsafeBaseRefused:true});
});
