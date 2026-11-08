import fs from 'node:fs';const root=import.meta.dirname;
const edit=(file,fn)=>{const f=root+'/'+file;fs.writeFileSync(f,fn(fs.readFileSync(f,'utf8')));};
edit('../../stage/terminal-chat/delivery.mjs',s=>s.replace("Array.from(e.body).length>20000","Array.from(parsed.human?e.body:e.body.slice(e.body.indexOf('\\n')+1)).length>20000"));
edit('../../stage/terminal-chat/activity.mjs',s=>s.replace('queue,result,emit,log','queue,result,fail,emit,log').replace('queue,result,emit,log,now','queue,result,fail,emit,log,now').replace("if(delivered)this.finish('end_turn',event.hook_event_name==='StopFailure'?'Claude 本轮出错：'+(event.error??'StopFailure'):'');","if(delivered){if(event.hook_event_name==='StopFailure'){const a=this.active;this.finishing=true;try{this.queue.closeCards?.(a.entries);this.active=null;this.fail(a.id,{type:'StopFailure',message:String(event.error??'Claude 本轮出错')});}finally{this.finishing=false;}}else this.finish('end_turn');}"));
edit('r1-native-ui.mjs',s=>s.replace('c.reloadAgent(', 'c.refreshAgent('));
edit('fake-hook.mjs',s=>s.replace("'native-beta']","'native-beta','r1-alpha','r1-beta']"));
