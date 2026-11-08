// S1-L1: whitelist, r3 rejection guards, split/reassemble round trip, original-argument fidelity.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {load,fixture,tempDir,binding,UUID,SUT} from './s1l-common.mjs';
const A=await load('launch-args.mjs'),S=await load('launch-spec.mjs'),C=await load('managed-contract.mjs');
const matrix=fixture('args-matrix.json');
const runtimeFor=(dir,claudeArgs)=>({claudePath:process.execPath,claudeArgs,url:'ws://127.0.0.1:1/ws'});
const sub=(args,root)=>args===null?null:args.map(a=>a.replace('{ROOT_UPPER}',root.toUpperCase()).replace('{ROOT}',root));
const builderBlock=(root,o,resume)=>['--add-dir',root,'--model',o.model,'--effort',o.effort,'--permission-mode',o.mode,...(resume?['--resume',resume]:[])];

test('S1L-L1-01 legal runtime matrix: exact fidelity, order kept, builder block appended once',()=>{
 const directory='D:\\s1l-registry',root=path.join(directory,'attachments'),o=C.defaults();
 for(const row of matrix.legal){
  const input=sub(row.args,root),snapshot=input===null?null:[...input];
  for(const resume of [null,UUID]){
   const args=S.launchArguments({directory,runtime:runtimeFor(directory,input===null?undefined:input),effectiveOptions:o,sessionId:resume});
   assert.deepEqual(args,[...(snapshot??[]),...builderBlock(root,o,resume)],row.name);
   if(input)assert.deepEqual(input,snapshot,row.name+': input not mutated');
  }
  const {items,args}=A.splitRuntimeArgs(input,{attachmentRoot:root});
  assert.deepEqual(args,snapshot??[],row.name+': split->reassemble token-equal');
  assert.deepEqual(A.reassemble(items),snapshot??[]);
 }
});

test('S1L-L1-02 rejection matrix: code/index/category, no silent dedupe, values never echoed',()=>{
 const directory='D:\\s1l-registry',root=path.join(directory,'attachments'),o=C.defaults();
 for(const row of matrix.reject){
  const input=sub(row.args,root);
  let caught;try{S.launchArguments({directory,runtime:runtimeFor(directory,input),effectiveOptions:o});}catch(e){caught=e;}
  assert.ok(caught instanceof A.LaunchArgsError,row.name+': rejected with LaunchArgsError');
  assert.equal(caught.code,row.code,row.name);assert.equal(caught.index,row.index,row.name+' index');assert.equal(caught.source,'runtime.claudeArgs');
  if(row.category)assert.equal(caught.category,row.category,row.name);
  if(row.uiOption)assert.equal(caught.uiOption,row.uiOption);
  for(const token of input)if(token.length>2&&!/^--?[a-z-]+$/i.test(token))assert.ok(!caught.message.includes(token),row.name+': value not echoed');
  assert.ok(!caught.message.includes('SECRET-S1L'));
 }
});

test('S1L-L1-03 control characters, bidi marks, non-strings and non-arrays are rejected',()=>{
 const o=C.defaults(),run=claudeArgs=>()=>S.launchArguments({directory:'D:\\r',runtime:runtimeFor('D:\\r',claudeArgs),effectiveOptions:o});
 for(const ch of [0,9,10,13,27,0x7f,0x85,0x2028,0x202e,0x2066].map(c=>String.fromCharCode(c))){
  assert.throws(run(['--add-dir','D:\\a'+ch+'b']),e=>e.code==='control-character'&&e.index===1);
  assert.throws(run(['--add-dir=D:\\a'+ch]),e=>e.code==='control-character'&&e.index===0);
 }
 assert.throws(run([42]),e=>e.code==='not-string'&&e.index===0);
 assert.throws(run(['--add-dir',null]),e=>e.code==='not-string'&&e.index===1);
 for(const bad of ['--add-dir D:\\x',{0:'--add-dir'},7])assert.throws(run(bad),e=>e.code==='not-array');
});

test('S1L-L1-04 parse(reassemble(parse(args))) equals parse(args) for legal inputs',()=>{
 const root='D:\\r\\attachments';
 for(const row of matrix.legal){const input=sub(row.args,root)??[];const first=A.splitRuntimeArgs(input,{attachmentRoot:root}).items,again=A.splitRuntimeArgs(A.reassemble(first),{attachmentRoot:root}).items;assert.deepEqual(again,first,row.name);}
});

test('S1L-L1-05 final argv guard: controlled items exactly once, selector and settings counted',()=>{
 const root='D:\\r\\attachments',o=C.defaults(),base=builderBlock(root,o,null),resumed=builderBlock(root,o,UUID);
 // rework 1 (F1): the final check always receives the builder's controlled sequence for the expected resume.
 const val=(args,opts)=>A.validateLaunchArgs(args,{controlled:C.argv(o,opts.resume??null),...opts});
 assert.throws(()=>A.validateLaunchArgs(base,{attachmentRoot:root}),e=>e.code==='controlled-missing','controlled sequence is mandatory');
 assert.doesNotThrow(()=>val(base,{attachmentRoot:root}));
 assert.doesNotThrow(()=>val(resumed,{attachmentRoot:root,resume:UUID}));
 assert.doesNotThrow(()=>val([...resumed,'--settings','D:\\r\\launch\\x.settings.json'],{attachmentRoot:root,resume:UUID,settings:true}));
 const bad=[
  [[...base,'--model',o.model],{},'--model'],[base.filter((x,i)=>i!==4&&i!==5),{},'--effort'],
  [[...resumed,'--resume',UUID],{resume:UUID},'--resume'],[resumed,{resume:'22222222-2222-4222-8222-222222222222'},'--resume'],
  [resumed,{},'--resume'],[base,{resume:UUID},'--resume'],[[...base,'--settings','D:\\s.json'],{},'--settings'],[base,{settings:true},'--settings'],
  [[...base,'--settings','D:\\a.json','--settings','D:\\b.json'],{settings:true},'--settings'],
  [['--add-dir',root,...base],{},'--add-dir'],[base.slice(2),{},'--add-dir'],
 ];
 for(const [args,opts,category] of bad)assert.throws(()=>val(args,{attachmentRoot:root,...opts}),e=>e instanceof A.LaunchArgsError&&e.category===category,category);
 // Builder items only in their canonical separate form.
 assert.throws(()=>val(['--add-dir',root,'--model='+o.model,'--effort',o.effort,'--permission-mode',o.mode],{attachmentRoot:root}),e=>e.code==='controlled-count');
 for(const extra of [['--continue'],['-p'],['--fork-session'],['--'],['x']])assert.throws(()=>val([...base,...extra],{attachmentRoot:root}),A.LaunchArgsError);
});

test('S1L-L1-06 takeover selector guard moved into the builder without behavior change',()=>{
 // Oracle: the exact predicate formerly inline at takeover.mjs:62-63 (18816c7a).
 const old=x=>!(!Array.isArray(x)||x.some(a=>typeof a!=='string'||/[\x00\r\n]/.test(a)||/^(?:--resume|--continue|--session-id|--fork-session|-r|-c)(?:=|$)/.test(a)||a==='--'));
 const corpus=[[],['--model','opus'],['--resume'],['--resume=x'],['--resumex'],['-r'],['-rx'],['-c'],['-c=1'],['--continue'],['--session-id','u'],['--fork-session=true'],['--'],['---'],['a\nb'],['a\rb'],['a\x00'],['a\tb'],[1],'str',null,undefined,{length:0},['--add-dir','D:\\x','--model','m'],['-p'],['--settings','x']];
 for(const x of corpus)assert.equal(A.selectorFreeArgs(x),old(x),JSON.stringify(x));
 assert.deepEqual(A.withResume(['--model','m'],UUID),['--model','m','--resume',UUID]);
 const src=fs.readFileSync(path.join(SUT,'takeover.mjs'),'utf8');
 assert.match(src,/import \{ selectorFreeArgs, withResume \} from '\.\/launch-args\.mjs';/);
 assert.match(src,/if \(!selectorFreeArgs\(input\.effectiveArgs\)\) \{\r?\n    throw new TakeoverError\('effectiveArgs must exclude resume\/continue\/session-id selectors'\);/);
 assert.match(src,/args: withResume\(row\.source\.effectiveArgs, row\.source\.sessionId\)/);
 assert.doesNotMatch(src,/'--resume'/,'no second selector formula in takeover');
 assert.doesNotMatch(fs.readFileSync(path.join(SUT,'launch-args.mjs'),'utf8'),/from '\.\//,'pure module has no product imports');
});

test('S1L-L1-07 five launch purposes share one builder; invalid runtime args reject every purpose',async t=>{
 const directory=await tempDir(t,'purposes'),root=path.join(directory,'attachments'),o=C.defaults(),b=binding(directory,{effectiveOptions:o});
 const runtime={claudePath:process.execPath,claudeArgs:['--add-dir','D:\\extra'],url:'ws://127.0.0.1:1/ws'};
 const purposes={'managed-start':{binding:b},'options-restart':{binding:b,runId:'r2',sessionId:UUID,effectiveOptions:{...o,mode:'plan'}},'take-over':{binding:b,runId:'r3',sessionId:UUID,visible:true,terminalWorkspaceId:'project'},'restore-hidden':{binding:b,runId:'r4',sessionId:UUID},'recovery':{binding:{...b,claudeSessionId:UUID},runId:'r5'}};
 for(const [name,req] of Object.entries(purposes)){
  const spec=await S.buildLaunchSpec({directory,runtime,...req});
  const resume=req.sessionId??req.binding.claudeSessionId??null;
  assert.deepEqual(spec.args,['--add-dir','D:\\extra',...builderBlock(root,req.effectiveOptions??o,resume)],name);
  assert.equal(spec.args.filter(x=>x==='--resume').length,resume?1:0);assert.equal(spec.attachmentRoot,root);
  assert.doesNotThrow(()=>S.verifyLaunchSpec(spec));
  assert.deepEqual(spec.args,S.launchArguments({directory,runtime,effectiveOptions:req.effectiveOptions??o,sessionId:resume}),name+': same formula as launchArguments');
  await assert.rejects(()=>S.buildLaunchSpec({directory,runtime:{...runtime,claudeArgs:['--model','opus']},...req}),e=>e.code==='builder-owned',name);
 }
 assert.throws(()=>S.launchArguments({directory,runtime:{...runtime,claudeArgs:['--add-dir',root]},effectiveOptions:o}),e=>e.code==='attachment-root-conflict');
});

test('S1L-L1-08 identity validation: absolute cwd/program/registry, options, UUID, workspace and visibility',async t=>{
 const directory=await tempDir(t,'identity'),o=C.defaults(),runtime={claudePath:process.execPath,url:'ws://127.0.0.1:1/ws'},b=binding(directory,{effectiveOptions:o});
 await assert.doesNotReject(()=>S.buildLaunchSpec({directory,runtime,binding:b}));
 const bad=[[{binding:{...b,cwd:'relative'}},/absolute cwd/],[{binding:{...b,cwd:undefined}},/absolute cwd/],[{binding:b,runId:''},/runId/],[{binding:{...b,agentId:undefined}},/agentId/],[{binding:{...b,acpSessionId:'a\nb'}},/acpSessionId/],
  [{binding:{...b,terminalWorkspaceId:undefined,workspaceId:undefined}},/terminalWorkspaceId/],[{binding:b,visible:'yes'},/visibility/],[{binding:b,sessionId:'not-a-uuid'},/UUID/],[{binding:b,effectiveOptions:{...o,mode:'yolo'}},/Unsupported mode/],
  [{binding:b,effectiveOptions:{...o,model:'no-such-model'}},/Unsupported model/]];
 for(const [req,re] of bad)await assert.rejects(()=>S.buildLaunchSpec({directory,runtime,...req}),re);
 await assert.rejects(()=>S.buildLaunchSpec({directory:'relative',runtime,binding:b}),/absolute registry/);
 await assert.rejects(()=>S.buildLaunchSpec({directory,runtime:{...runtime,claudePath:'claude.exe'},binding:b}),/absolute registry and program/);
});
