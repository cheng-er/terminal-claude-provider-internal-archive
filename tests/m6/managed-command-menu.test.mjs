import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {discoverCommands,NativeCommands,readFrontmatterDescription} from '../../stage/terminal-chat/commands.mjs';

test('retired terminal commands stay absent across project discovery, cache hits and menu refresh',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'command-menu-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const retired=['show-terminal','take-over','resume-here'];
 const names=[...retired,'project-action'];
 for(const name of names)await fs.writeFile(path.join(directory,name+'.md'),'---\ndescription: project command\n---\n');
 const fallback=await discoverCommands({projectCommandsDir:directory});
 const fetch=async()=>names.map(name=>({name,description:name}));
 const native=new NativeCommands({directory,fetch});
 t.after(()=>native.close());
 const refreshed=[];
 native.open(directory,{fallback,onUpdate:(_,menu)=>refreshed.push(menu)});
 await native.idle();
 assert.equal(refreshed.length,1);
 for(const menu of [fallback,refreshed[0],native.open(directory,{fallback})]){
  assert.deepEqual(menu.commands.filter(c=>retired.includes(c.name)),[]);
  for(const name of retired)assert.equal(menu.route('/'+name),null);
  assert.deepEqual(menu.route('/restart-terminal'),{destination:'bridge',command:'restart-terminal'});
  assert.deepEqual(menu.route('/project-action'),{destination:'terminal',text:'/project-action'});
  assert.ok(menu.update.availableCommands.some(c=>c.name==='project-action'));
 }
});

test('malformed user and project command files are isolated and recover after editing',async t=>{
 const homeDir=await fs.mkdtemp(path.join(os.tmpdir(),'command-errors-'));
 t.after(()=>fs.rm(homeDir,{recursive:true,force:true}));
 const cwd=path.join(homeDir,'workspace');
 const user=path.join(homeDir,'.claude','commands'),project=path.join(cwd,'.claude','commands');
 await fs.mkdir(user,{recursive:true});
 await fs.mkdir(project,{recursive:true});
 const files=[
  [user,'broken-quote','---\ndescription: "missing quote\n---\n','Invalid quoted description'],
  [project,'broken-end','---\ndescription: missing end\n','Unclosed frontmatter'],
  [project,'duplicate','---\ndescription: one\ndescription: two\n---\n','Duplicate frontmatter description'],
  [project,'good','---\ndescription: normal command\n---\n'],
 ];
 for(const [dir,name,body] of files)await fs.writeFile(path.join(dir,name+'.md'),body);
 for(const [, ,body,message] of files.filter(file=>file[3])){
  await assert.rejects(readFrontmatterDescription(body.trimEnd().split('\n')),{name:'SyntaxError',message});
 }
 await assert.rejects(readFrontmatterDescription(['---',' '.repeat(65536)]),RangeError);
 await assert.rejects(discoverCommands({approvedBuiltins:['unknown']}),TypeError);
 const callbacks=[];
 const menu=await discoverCommands({homeDir,cwd},{onError:error=>callbacks.push({...error})});
 assert.deepEqual(menu.commands.map(command=>command.name),['restart-terminal','compact','context','usage','good']);
 assert.deepEqual(menu.errors,callbacks);
 assert.deepEqual(menu.errors.map(error=>[path.basename(error.file),error.code,error.message]),
  files.filter(file=>file[3]).map(([,name,,message])=>[name+'.md','SyntaxError',message]));
 const errors=menu.errors;
 errors[0].message='changed';
 assert.deepEqual(menu.errors,callbacks);
 await fs.writeFile(path.join(project,'broken-end.md'),'---\ndescription: repaired\n---\n');
 const repaired=await discoverCommands({homeDir,cwd});
 assert.deepEqual(repaired.route('/broken-end'),{destination:'terminal',text:'/broken-end'});
 assert.equal(repaired.errors.length,2);
});

test('scan records file I/O, non-string descriptions and bad directory branches',async()=>{
 const root=path.resolve('project-commands');
 const child=(name,kind='file')=>({name,kind});
 const io=code=>Object.assign(Error(code+' while reading commands'),{code});
 const listEntries=async directory=>{
  if(directory===root)return [child('branch','directory'),child('blocked','directory'),
   child('missing.md'),child('permission.md'),child('turned-directory.md'),child('large.md'),child('invalid.md'),child('ok.md')];
  if(directory===path.join(root,'blocked'))throw io('EACCES');
  return [child('deeper','directory')];
 };
 const readDescription=async file=>{
  switch(path.basename(file)){
   case 'missing.md':throw io('ENOENT');
   case 'permission.md':throw io('EPERM');
   case 'turned-directory.md':throw io('EISDIR');
   case 'large.md':throw RangeError('Frontmatter exceeds 64 KiB');
   case 'invalid.md':return 123;
   default:return 'valid';
  }
 };
 const menu=await discoverCommands({projectCommandsDir:root},{listEntries,readDescription});
 assert.deepEqual(menu.errors.map(error=>[path.basename(error.file),error.code]),[
  ['blocked','EACCES'],['deeper','RangeError'],['invalid.md','TypeError'],['large.md','RangeError'],
  ['missing.md','ENOENT'],['permission.md','EPERM'],['turned-directory.md','EISDIR'],
 ]);
 assert.ok(menu.route('/ok'));
});

test('real connectRun binds normal chat with malformed commands and with a discovery-wide I/O failure',async t=>{
 const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'bind-command-errors-'));
 t.after(()=>fs.rm(cwd,{recursive:true,force:true}));
 const commandDir=path.join(cwd,'.claude','commands');
 await fs.mkdir(commandDir,{recursive:true});
 const file=path.join(commandDir,'bad.md');
 await fs.writeFile(file,'---\ndescription: "unterminated\n---\n');
 const source=await fs.readFile(new URL('../../stage/terminal-chat/bridge.mjs',import.meta.url),'utf8');
 const connect=source.slice(source.indexOf('async function connectRun('),source.indexOf('const managedRuntime='));
 const registration={v:1,terminalId:'terminal',runId:'run',managedAgentId:'agent',managedSessionId:'sid',cwd};
 const logs=[],notices=[];
 class Barrier{async prepare(){this.prepared=true;}}
 class Queue{constructor({terminalId}){this.terminalId=terminalId;}}
 const bind=async discover=>{
  const ctx={terminalId:'terminal',runId:'run',regFile:'registration',publishedPermissions:new Map(),managed:{intent:{agentId:'agent'},runtime:{}}};
  const bound=await vm.runInNewContext(connect+'\nconnectRun(ctx,"sid")',{
   ctx,fs:{promises:{readFile:async()=>JSON.stringify(registration)}},directory:cwd,
   withRegistrationLock:(_dir,_terminal,work)=>work(),registrationPath:()=>ctx.regFile,writeRegistration:async()=>{},
   permissionNotice(){},InteractionBridge:class{},os:{homedir:()=>cwd},path,createHash,discoverCommands:discover,
   log:(...args)=>logs.push(args),notice:(_,level,message)=>notices.push([level,message]),
   nativeCommands:null,TitleSync:class{},ReadinessBarrier:Barrier,activeCallback:(_ctx,fn)=>fn,process:{env:{}},
   transportClosed:false,update(){},DeliveryQueue:Queue,
  });
  assert.equal(bound,true);
  assert.ok(ctx.barrier instanceof Barrier && ctx.barrier.prepared);
  assert.ok(ctx.delivery instanceof Queue && ctx.delivery.terminalId==='terminal');
  assert.ok(ctx.commands.route('/restart-terminal'));
  await ctx.commandDiscovery;
  return ctx.commands;
 };
 assert.equal((await bind(discoverCommands)).route('/bad'),null);
 assert.equal(logs[0][0],'commands-discover-warning');
 assert.equal(logs[0][1].count,1);
 assert.doesNotMatch(JSON.stringify(logs[0]),/bad\.md/);
 assert.equal(notices.length,1);
 assert.equal(notices[0][0],'warning');
 assert.match(notices[0][1],/已跳过 1 项.*\.claude\/commands/);
 assert.doesNotMatch(notices[0][1],/bad\.md/);
 assert.ok(!notices[0][1].includes(cwd));
 await fs.writeFile(file,'---\ndescription: repaired\n---\n');
 assert.ok((await bind(discoverCommands)).route('/bad'));
 assert.equal(notices.length,1);
 const fallback=await bind(options=>{
  if(options.cwd)throw Object.assign(Error('unexpected directory I/O'),{code:'EIO'});
  assert.deepEqual({...options},{managed:true});
  return discoverCommands(options);
 });
 assert.deepEqual(fallback.commands.map(command=>command.name),['restart-terminal','compact','context','usage']);
 assert.ok(logs.some(([event,details])=>event==='commands-discover-warning'&&details.code==='EIO'));
});

test('M2 short reads preserve closing frontmatter within the 64 KiB limit', async () => {
 const directory=path.resolve('frontmatter-short-read');
 for(const limit of [65000,65536,65537]){
  const header='---\ndescription: command\n#',end='\n---\n';
  const bytes=Buffer.from(header+'a'.repeat(limit-header.length-end.length)+end+'body'.repeat(2048));
  const requests=[];
  let offset=0,closed=false;
  const menu=await discoverCommands({projectCommandsDir:directory},{
   listEntries:async()=>[{name:'short.md',kind:'file'}],
   openFile:async()=>({
    async read(target,start,length){
     requests.push({offset,length});
     const count=Math.min(requests.length===1?3000:length,length,bytes.length-offset);
     bytes.copy(target,start,offset,offset+count);
     offset+=count;
     return {bytesRead:count};
    },
    close:async()=>{closed=true;},
   }),
  });
  assert.equal(closed,true);
  assert.ok(requests.filter(r=>r.offset<65536).every(r=>r.length===Math.min(4096,65536-r.offset)));
  if(limit<=65536){
   assert.ok(requests.length<=17);
   assert.ok(requests.every(r=>r.offset+r.length<=65536));
   assert.deepEqual(menu.errors,[]);
   assert.match(menu.commands.find(command=>command.name==='short').description,/command$/);
  }else{
   assert.equal(requests.length,18);
   assert.deepEqual(requests.at(-1),{offset:65536,length:1});
   assert.equal(menu.errors.length,1);
   assert.equal(menu.errors[0].code,'RangeError');
   assert.equal(menu.route('/short'),null);
  }
 }
});
