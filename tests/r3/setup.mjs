import fs from 'node:fs';import {DaemonClient} from '../../stage/terminal-chat/sdk.mjs';
const root=import.meta.dirname,client=new DaemonClient({url:'ws://127.0.0.1:6960/ws',clientId:'m4-setup',clientType:'cli',reconnect:{enabled:false}});await client.connect();
try{
 const workspace=await client.createWorkspace({source:{kind:'directory',path:root+'/fixture/cwd'},title:'M4 隔离 · 仅假 Claude'});fs.writeFileSync(root+'/fixture/workspace.json',JSON.stringify(workspace));
 for(const name of ['alpha','beta']){const r=await client.createTerminal(root+'/fixture/cwd','M4 fake Claude '+name,undefined,{workspaceId:workspace.workspace.id,command:process.execPath,args:[root+'/fake-claude.mjs',name]});fs.writeFileSync(root+'/fixture/terminal-'+name+'.json',JSON.stringify(r));console.log(name+' '+r.terminal.id);}
}finally{await client.close();}
