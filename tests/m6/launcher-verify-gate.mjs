// Fault injection only. Loaded into owned bridge/coordinator/launcher processes
// for this probe; the fake Claude and official CLI receive NODE_OPTIONS=''.
import fs from 'node:fs';
import path from 'node:path';
if(path.basename(process.argv[1]??'')==='managed-launcher.mjs'){
 const job=JSON.parse(fs.readFileSync(process.argv[2],'utf8')),root=job.env?.M6_FAKE_ROOT;
 if(job.terminalVisible===true&&root){
  const gate=path.join(root,'mcp-launcher-gate-'+job.agentId+'.json'),command=path.join(job.registry,'launch',job.runId+'.bin','paseo-command.json'),write=fs.writeFileSync;
  fs.writeFileSync=function(file,...args){
   const result=write.call(this,file,...args);
   if(file===command&&fs.existsSync(gate)&&JSON.parse(fs.readFileSync(gate,'utf8')).hold){
    write(path.join(root,'mcp-launcher-paused-'+job.agentId+'.json'),JSON.stringify({pid:process.pid,runId:job.runId,phase:'before-mcp-verify'}));
    const deadline=Date.now()+20000;
    while(JSON.parse(fs.readFileSync(gate,'utf8')).hold){if(Date.now()>deadline)throw Error('Owned launcher gate expired');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25);}
   }
   return result;
  };
 }
}
