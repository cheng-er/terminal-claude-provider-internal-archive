import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {verifyLaunchProgram} from '../stage/terminal-chat/native-mcp-launch-trust.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'m6-b1-trust-'));
after(()=>fs.rmSync(dir,{recursive:true,force:true}));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const signer=(subject='CN="Anthropic, PBC", O="Anthropic, PBC", C=US')=>({status:'Valid',subject});
const base=()=>{const exe=path.join(dir,'claude-'+Math.random().toString(16).slice(2)+'.exe');fs.writeFileSync(exe,'synthetic-program');return exe;};
const policy={claudeMinVersion:'2.1.320'};
const deps=(overrides={})=>({signatureVerifier:()=>signer(),fileVersionReader:()=> '2.1.323',cache:new Map(),...overrides});
const call=(exe,extra={},d=undefined)=>verifyLaunchProgram(exe,exe,{...policy,...extra},d??deps());

test('B1 accepts a valid Anthropic Authenticode signature at or above the minimum version and records the actual hash',()=>{
 const exe=base(),proof=call(exe);
 assert.equal(proof.path,fs.realpathSync.native?fs.realpathSync.native(exe):fs.realpathSync(exe));
 assert.equal(proof.sha256,sha(fs.readFileSync(exe)));
 assert.equal(proof.signer,'CN="Anthropic, PBC"');
 assert.equal(proof.version,'2.1.323');
 assert.equal(proof.policy,'signature');
 assert.equal(proof.identity.size,String(fs.statSync(exe,{bigint:true}).size));
});

test('B1 rejects unsigned, invalid, wrong-subject and Anthropic-only-substring signatures',()=>{
 const exe=base();
 for(const [label,value,code] of [
  ['unsigned',{status:'NotSigned',subject:null},'MCP_LAUNCH_SIGNATURE_INVALID'],
  ['invalid',{status:'HashMismatch',subject:'CN="Anthropic, PBC"'},'MCP_LAUNCH_SIGNATURE_INVALID'],
  ['wrong subject',signer('CN="Someone Else, Inc.", O=Other'),'MCP_LAUNCH_SIGNER_MISMATCH'],
  ['substring only',signer('CN="Not Anthropic, PBC", O=Other'),'MCP_LAUNCH_SIGNER_MISMATCH'],
  ['second CN is wrong',signer('CN="Anthropic, PBC", CN="Other"'),'MCP_LAUNCH_SIGNER_MISMATCH'],
 ]){
  assert.throws(()=>call(exe,{},deps({signatureVerifier:()=>value})),{code},label);
 }
});

test('B1 fails closed when signature verification throws or times out',()=>{
 const exe=base();
 assert.throws(()=>call(exe,{},deps({signatureVerifier:()=>{throw Object.assign(Error('MCP_LAUNCH_SIGNATURE_TIMEOUT'),{code:'MCP_LAUNCH_SIGNATURE_TIMEOUT'});}})),{code:'MCP_LAUNCH_SIGNATURE_TIMEOUT'});
 assert.throws(()=>call(exe,{},deps({signatureVerifier:()=>{throw Error('checker unavailable');}})),/checker unavailable/);
});

test('B1 rejects a file version below the configured minimum',()=>{
 const exe=base();
 assert.throws(()=>call(exe,{},deps({fileVersionReader:()=> '2.1.319'})),{code:'MCP_LAUNCH_VERSION_TOO_OLD'});
 assert.equal(call(exe,{},deps({fileVersionReader:()=> '2.1.320.0'})).version,'2.1.320.0');
 assert.equal(call(exe,{},deps({fileVersionReader:()=> '2.2.0'})).version,'2.2.0');
});

test('B1 accepts a Claude update with a new hash when the signature remains valid and records the new hash',()=>{
 const exe=base(),first=call(exe),oldHash=first.sha256;
 fs.writeFileSync(exe,'synthetic-program-after-update');
 const second=call(exe);
 assert.notEqual(second.sha256,oldHash);
 assert.equal(second.sha256,sha(fs.readFileSync(exe)));
 assert.equal(second.signer,'CN="Anthropic, PBC"');
});

test('B1 explicit claudeSha256 stays a strict hash gate even with a valid signature',()=>{
 const exe=base(),actual=sha(fs.readFileSync(exe));
 assert.equal(call(exe,{claudeSha256:actual}).policy,'sha256');
 assert.throws(()=>call(exe,{claudeSha256:'0'.repeat(64)}),{code:'MCP_LAUNCH_PROGRAM_MISMATCH'});
 assert.equal(call(exe,{claudeSha256:actual}).sha256,actual);
});

test('B1 signature cache is keyed by full file identity and rechecks after any change',()=>{
 const exe=base(),cache=new Map();
 let calls=0;
 const counted=()=>{calls++;return signer();};
 call(exe,{},deps({cache,signatureVerifier:counted}));
 call(exe,{},deps({cache,signatureVerifier:counted}));
 assert.equal(calls,1);
 const later=new Date(Date.now()+5000);fs.utimesSync(exe,later,later);
 call(exe,{},deps({cache,signatureVerifier:counted}));
 assert.equal(calls,2);
 fs.writeFileSync(exe,'changed bytes');
 call(exe,{},deps({cache,signatureVerifier:counted}));
 assert.equal(calls,3);
});

test('B1 requires either an explicit hash or a minimum version',()=>{
 const exe=base();
 assert.throws(()=>verifyLaunchProgram(exe,exe,{},deps()),{code:'MCP_LAUNCH_PROGRAM_INVALID'});
});
