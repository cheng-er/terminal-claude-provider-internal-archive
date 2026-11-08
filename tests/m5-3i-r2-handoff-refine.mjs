import fs from 'node:fs';
const file='m5/stage/terminal-chat/managed-owner.mjs';let s=fs.readFileSync(file,'utf8');
s=s.replace('readStopHandoff(directory,sid,b){const j=', 'readStopHandoff(directory,sid,b){const provided=b!==undefined,j=');
s=s.replace('?j.binding:b;}','?j.binding:provided?b:undefined;}');fs.writeFileSync(file,s);
const file2='m5/tests/r3/m5-3i-stop-failure-probe.mjs';let p=fs.readFileSync(file2,'utf8');
p=p.replace("import * as product from '../../stage/terminal-chat/managed-owner.mjs';", "import * as product from '../../stage/terminal-chat/managed-owner.mjs';\nimport {ManagedBridge} from '../../stage/terminal-chat/managed-bridge.mjs';\nimport assert from 'node:assert/strict';");
p=p.replace('let replay=null;', `if(journal){
 put(path.join(directory,'coordinator.lock'),{pid:process.pid});
 const bridge=new ManagedBridge({directory,log(){}});Object.assign(bridge,{sid,intent:{...intent,recoveryRequired:false},booted:true});bridge.save=async()=>{throw Error('handoff view must bypass the held write lease');};
 visible=await bridge.binding();assert.equal(visible.state,journal.binding.state);
 const nextRun={...raw,runId:'new-run',epoch:2};put(file,nextRun);assert.equal(await product.readStopHandoff(directory,sid),undefined,'old handoff cannot suppress current run refresh');assert.deepEqual(await product.readStopHandoff(directory,sid,nextRun),nextRun);put(file,raw);
}
let replay=null;`);
fs.writeFileSync(file2,p);
