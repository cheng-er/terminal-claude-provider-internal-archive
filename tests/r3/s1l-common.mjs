// S1-L1/L2 tests bind only to a frozen hash-addressed snapshot named by S1L_SUT.
import fs from 'node:fs';import fsp from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import {pathToFileURL} from 'node:url';
import {manifest} from '../support/manifest.mjs';
export const mRoot=path.resolve(import.meta.dirname,'../..');
const sut=process.env.S1L_SUT;
if(!sut||!path.isAbsolute(sut))throw Error('S1L_SUT must name artifacts/snapshots/<H>/terminal-chat');
const hash=path.basename(path.dirname(sut));
if(path.resolve(sut)!==path.join(mRoot,'artifacts/snapshots',hash,'terminal-chat')||!/^[a-f0-9]{64}$/.test(hash))throw Error('S1L_SUT is not a frozen snapshot path');
if(manifest(sut).treeHash!==hash)throw Error('S1L_SUT hash mismatch');
export const SUT=sut,TREE_HASH=hash;
export const load=rel=>import(pathToFileURL(path.join(sut,rel)).href);
export const UUID='11111111-1111-4111-8111-111111111111';
// Run-owned temp dirs only; removed in t.after.
export async function tempDir(t,prefix){const root=process.env.S1L_RUN_ROOT??os.tmpdir();await fsp.mkdir(root,{recursive:true});const d=await fsp.mkdtemp(path.join(root,'s1l-'+prefix+'-'));t.after(()=>fsp.rm(d,{recursive:true,force:true}));return d;}
export function binding(cwd,extra={}){return {runId:'run-1',acpSessionId:'acp-1',agentId:'agent-1',cwd,workspaceId:'project',terminalWorkspaceId:'background',...extra};}
export const fixture=name=>JSON.parse(fs.readFileSync(path.join(mRoot,'tests/fixtures/s1l',name),'utf8'));
