import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {manifest,inside} from './manifest.mjs';
export const mRoot=path.resolve(import.meta.dirname,'../..');
export const snapshotRoot=path.join(mRoot,'artifacts/snapshots');
export function validateSut(sut,expected) {
  if(!sut||!/^[a-f0-9]{64}$/.test(expected??''))throw Error('Explicit --sut and --expected-tree-hash required');
  if(!path.isAbsolute(sut))throw Error('Absolute --sut required');
  const real=fs.realpathSync(sut),container=path.join(snapshotRoot,expected);
  if(path.resolve(real)!==path.join(container,'terminal-chat')||!inside(snapshotRoot,real))throw Error('SUT must be a frozen hash-addressed snapshot; writable source rejected');
  const m=manifest(real);
  if(m.treeHash!==expected)throw Error('SUT hash mismatch: '+m.treeHash);
  return m;
}
export function snapshot(source,expected) {
  const before=manifest(source);
  if(expected&&before.treeHash!==expected)throw Error('Source hash mismatch: '+before.treeHash);
  const target=path.join(snapshotRoot,before.treeHash,'terminal-chat');
  if(!fs.existsSync(target)){fs.mkdirSync(path.dirname(target),{recursive:true});fs.cpSync(source,target,{recursive:true,errorOnExist:true,force:false});}
  validateSut(target,before.treeHash);
  if(manifest(source).treeHash!==before.treeHash)throw Error('Source changed while copying');
  fs.writeFileSync(path.join(path.dirname(target),'snapshot.json'),JSON.stringify({...before,root:target,source:path.resolve(source),protection:'before/after hash only; weaker protection; no ACL enforced',createdAt:new Date().toISOString()},null,2));
  return {sut:target,treeHash:before.treeHash,files:before.files};
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){const [source,expected]=process.argv.slice(2);if(!source)throw Error('Usage: snapshot.mjs SOURCE [EXPECTED_HASH]');console.log(JSON.stringify(snapshot(source,expected)));}
