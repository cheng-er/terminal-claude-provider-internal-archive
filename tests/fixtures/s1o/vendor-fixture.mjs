import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

export const fixtureRoot=path.resolve(import.meta.dirname);
export const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
export const treeHash=directory=>{
 const root=path.resolve(directory),rows=[];
 const walk=dir=>{
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
   const file=path.join(dir,entry.name);
   if(entry.isSymbolicLink())throw Error('Symlink in fixture: '+file);
   if(entry.isDirectory())walk(file);
   else if(entry.isFile())rows.push({path:path.relative(root,file).replaceAll('\\','/'),sha256:sha256(fs.readFileSync(file))});
   else throw Error('Non-regular fixture entry: '+file);
  }
 };
 walk(root);rows.sort((a,b)=>a.path.localeCompare(b.path));
 return sha256(rows.map(row=>row.path+':'+row.sha256).join('\n'));
};
export function workDir(label){
 return fs.mkdtempSync(path.join(fixtureRoot,'tmp-'+label+'-'));
}
export function cleanup(dir){
 const resolved=path.resolve(dir);
 if(path.dirname(resolved)!==fixtureRoot||!path.basename(resolved).startsWith('tmp-'))throw Error('Unsafe fixture cleanup: '+resolved);
 fs.rmSync(resolved,{recursive:true,force:true});
}
export function writeVendor(directory,{version='0.15.2',syncedAt='2026-11-05T16:36:15.349Z',content='export const marker = "same";\n',extraFiles={},extraManifest={}}={}){
 const files={'node_modules/@getpaseo/client/dist/index.js':content,...extraFiles};
 const hashes={};
 for(const [name,bytes]of Object.entries(files)){
  const file=path.join(directory,name);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,bytes);
  hashes[name]=sha256(Buffer.from(bytes));
 }
 const manifest={
  schema:1,
  sourcePath:'C:\\Program Files\\Paseo\\resources\\app.asar',
  paseoVersion:version,
  syncedAt,
  entries:['@getpaseo/client/dist/daemon-client.js','@getpaseo/client/dist/index.js'],
  packages:[{name:'@getpaseo/client',version,sourcePath:'C:\\Program Files\\Paseo\\resources\\app.asar\\node_modules\\@getpaseo\\client'}],
  excludedOptionalPeers:[],
  files:hashes,
  ...extraManifest,
 };
 fs.writeFileSync(path.join(directory,'VERSION.json'),JSON.stringify(manifest,null,2)+'\n');
 return {manifest,hashes,bytes:fs.readFileSync(path.join(directory,'VERSION.json'))};
}

const matrixProfiles=['legacy-A','A','legacy-B','B','legacy-rules','rules','legacy-extras','extras','legacy-native','native','legacy-ui','ui'];
const suiteFor=profile=>profile.endsWith('native')?'integration':profile.endsWith('ui')?'ui':'unit';
export const convergenceMatrix=[
 ...matrixProfiles.map(profile=>['baseline',profile]),
 ...matrixProfiles.map(profile=>['candidate',profile]),
 ['candidate','self'],
];
// Build the exact convergence proof shape emitted by tests/support/convergence.mjs:
// records reference runner manifests, proofHash is sha256(manifest.json bytes),
// and the proof covers baseline+candidate full matrix plus candidate self.
export function writeConvergenceProof(directory,{
 sutHash,
 vendorHash,
 version='0.15.2',
 candidateHash=sutHash,
 baselineHash=sutHash,
 testHash='1'.repeat(64),
 fixtureHash='2'.repeat(64),
 mutateManifest=null,
 afterWrite=null,
 proofPatch=null,
}={}){
 fs.mkdirSync(directory,{recursive:true});
 const records=[],files=[],pairs=[];
 const gate=path.join(directory,'gate.json');
 for(const [phase,profile] of convergenceMatrix){
  const suite=suiteFor(profile),runRoot=path.join(directory,'runs',phase+'-'+profile);
  fs.mkdirSync(runRoot,{recursive:true});
  const hash=phase==='candidate'?(candidateHash??sutHash):(baselineHash??sutHash);
  const manifest={
   schemaVersion:1,sut:path.join(directory,'terminal-chat'),runRoot,profile,suite,mode:'fake-only',
   protection:'before/after hash only; weaker protection; no ACL enforced',node:process.version,
   command:[process.execPath,'fixture'],cwd:directory,startedAt:'2026-11-06T00:00:00.000Z',
   beforeHash:hash,caseIds:['case-'+phase+'-'+profile],requiredMissing:[],runs:[],
   cleanup:{ok:true},exitCode:0,counts:{tests:10,pass:10,fail:0,skip:0},
   versions:{paseoValidated:version,vendorHash},testHash,effectiveTestHash:testHash,fixtureHash,
   executedCaseIds:['case-'+phase+'-'+profile],unitObservations:{names:[],observed:[]},
   browserChildCleanup:{exit:0},processCheck:{exit:0},profileLinks:[],
   rawSideEffects:{counts:{write:0,Enter:0,kill:0,create:0},observedFake:{counts:{chunks:0,Enter:0,submit:0,exitSubmit:0}}},
   finishedAt:'2026-11-06T00:00:00.000Z',evidenceManifest:{files:1},workloadExitCode:0,
   validation:{ok:true},afterHash:hash,
  };
  if(mutateManifest)mutateManifest(manifest,phase,profile);
  const bytes=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
  const manifestFile=path.join(runRoot,'manifest.json');
  fs.writeFileSync(manifestFile,bytes);
  if(afterWrite)afterWrite(manifestFile,phase,profile);
  records.push({
   phase,gate,suite,profile,exit:0,manifest:manifestFile,counts:manifest.counts,validated:true,cleanup:true,
   rawSideEffects:manifest.rawSideEffects,testHash,effectiveTestHash:testHash,fixtureHash,observedFake:{},
   proofHash:sha256(bytes),
  });
 }
 fs.writeFileSync(gate,JSON.stringify({complete:true,phase:'fixture',hash:sutHash,records:[]},null,2));
 for(const phase of ['baseline','candidate'])for(const profile of matrixProfiles.filter(name=>name.startsWith('legacy-')))pairs.push({
  phase,suite:suiteFor(profile.slice(7)),old:path.join(directory,'runs',phase+'-'+profile,'manifest.json'),
  new:path.join(directory,'runs',phase+'-'+profile.slice(7),'manifest.json'),counts:{tests:10,pass:10,fail:0,skip:0},
  effectComparison:{pass:true,failures:[]},
 });
 const proof={
  at:'2026-11-06T00:00:00.000Z',
  algorithmHashes:{'convergence.mjs':'a'.repeat(64),'compare-effects.mjs':'b'.repeat(64),'phase-effects.mjs':'c'.repeat(64)},
  files:[gate],testHash,fixtureHash,records,pairs,failures:[],passed:true,
 };
 if(proofPatch)proofPatch(proof);
 const file=path.join(directory,'s1t-convergence.json');
 fs.writeFileSync(file,JSON.stringify(proof,null,2)+'\n');
 return {file,proof,records};
}

const insertAsar=(root,name,leaf)=>{
 let node=root;
 for(const part of name.split('/')){
  node.files??={};
  node.files[part]??={files:{}};
  node=node.files[part];
 }
 delete node.files;
 Object.assign(node,leaf);
};
const findAsar=(root,name)=>{let node=root;for(const part of name.split('/'))node=node?.files?.[part];return node;};
// Minimal valid ASAR for upgrade-check's installed branch.
export function writeMinimalAsar(file,{version='9.9.9',headerDelta=0,tamperEntry=null}={}){
 const contents={
  'package.json':Buffer.from(JSON.stringify({name:'fixture-desktop',version,private:true},null,2)),
  'node_modules/@getpaseo/client/package.json':Buffer.from(JSON.stringify({name:'@getpaseo/client',version}),null,2),
  'node_modules/@getpaseo/client/dist/index.js':Buffer.from('export const fixture = true;\n'),
  'node_modules/@getpaseo/protocol/package.json':Buffer.from(JSON.stringify({name:'@getpaseo/protocol',version}),null,2),
  'node_modules/@getpaseo/relay/package.json':Buffer.from(JSON.stringify({name:'@getpaseo/relay',version}),null,2),
 };
 const root={files:{}},chunks=[];let offset=0;
 for(const [name,bytes]of Object.entries(contents)){
  const hash=sha256(bytes);
  insertAsar(root,name,{size:bytes.length,offset:String(offset),integrity:{algorithm:'SHA256',hash,blockSize:4194304,blocks:[hash]}});
  chunks.push(bytes);offset+=bytes.length;
 }
 const json=Buffer.from(JSON.stringify(root));
 const dataBase=Math.ceil((16+json.length)/4)*4;
 const headerSize=dataBase-8+headerDelta;
 const header=Buffer.alloc(16);
 header.writeUInt32LE(4,0);header.writeUInt32LE(headerSize,4);header.writeUInt32LE(headerSize-4,8);header.writeUInt32LE(json.length,12);
 const out=Buffer.concat([header,json,Buffer.alloc(Math.max(0,dataBase-16-json.length)),...chunks]);
 if(tamperEntry){
  const entry=findAsar(root,tamperEntry);
  if(!entry)throw Error('Missing tamper entry '+tamperEntry);
  const at=dataBase+Number(entry.offset);
  out[at]=out[at]^0xff;
 }
 fs.writeFileSync(file,out);
 const fingerprint=sha256(['package.json','node_modules/@getpaseo/client/package.json','node_modules/@getpaseo/client/dist/index.js','node_modules/@getpaseo/protocol/package.json','node_modules/@getpaseo/relay/package.json'].map(name=>name+':'+sha256(contents[name])).join('\n'));
 return {version,fingerprint,dataBase,headerSize,jsonSize:json.length,contents};
}


