import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {discoverCommands,NativeCommands} from '../../stage/terminal-chat/commands.mjs';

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
