import {spawnSync} from 'node:child_process';
process.chdir(import.meta.dirname);
const run=(command,args)=>{const r=spawnSync(command,args,{cwd:import.meta.dirname,stdio:'inherit',windowsHide:true});if(r.status!==0)throw Error(command+' '+args.join(' ')+' exited '+r.status);};
const check=(name,command,...args)=>run(process.execPath,['m5-3g-r2-run.mjs',name,command,...args]);
let runtime=false,failed;
try{
 check('final-B',process.execPath,'--test','--test-concurrency=4','--test-reporter=tap',...['bridge','deployment','gate0-contract','r1-hook','r3-bridge','r3-coordinator','r3-deployment','r4-regressions','r5-logging','r5-performance','r5-real','readiness','vendor'].map(n=>'regression/'+n+'.test.mjs'));
 check('final-rules',process.execPath,'--test','--test-reporter=tap','m5-3-rules.test.mjs','stage3a/vendor.test.mjs');
 check('final-legacy-prompt',process.execPath,'--test','--test-reporter=tap','m5-3g-r2-legacy-prompt.test.mjs');
 check('final-review-repro',process.execPath,'--test','--test-reporter=tap','m5-3g-r1-stuck-reselect.test.mjs');
 check('final-legacy-online',process.execPath,'m5-3g-r2-legacy-reselect.mjs','D:/CCSwitch/RemoteAgent/terminal-chat','r2-online');
 check('final-legacy-stage',process.execPath,'m5-3g-r2-legacy-reselect.mjs','D:/CCSwitch/RemoteAgent/jobs/collab-hardening-1101/m5/stage/terminal-chat','r2-stage');
 runtime=true;check('start-final','powershell','-NoProfile','-File','start.ps1','-PreserveConfig');check('start-web-final','powershell','-NoProfile','-File','m5-3g-r2-start-web.ps1');
 const p=spawnSync('powershell',['-NoProfile','-Command','(Get-NetTCPConnection -LocalPort 6960 -State Listen).OwningProcess'],{encoding:'utf8',windowsHide:true});const pid=Number(p.stdout.trim());if(p.status!==0||!pid)throw Error('No isolated daemon PID');check('isolation-final',process.execPath,'m5-3g-r2-isolation.mjs',String(pid));
 check('final-cwd-scenes',process.execPath,'m5-3g-r2-cwd-scenes.mjs');
 check('final-sessions',process.execPath,'m5-3g-r2-session-scenes.mjs');check('final-rollback-refresh',process.execPath,'m5-3g-r2-rollback-refresh.mjs');check('final-notices',process.execPath,'m5-3g-r2-notice-scenes.mjs');run(process.execPath,['m5-3g-r2-regressions.mjs']);
}catch(e){failed=e;console.error(e.stack);}finally{if(runtime)check('cleanup','powershell','-NoProfile','-File','m5-3g-r2-cleanup.ps1');}
if(failed)throw failed;
check('health','powershell','-NoProfile','-File','m5-3g-r2-health.ps1');run(process.execPath,['m5-3g-r2-audit.mjs']);check('proof',process.execPath,'m5-3g-r2-proof.mjs');
