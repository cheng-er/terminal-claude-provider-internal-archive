import {spawn} from 'node:child_process';
const hash='aa9e03bab152b9f15378c2dc69144ea5734a9213f8d00998f63558d3db5ea81b';
const gates=[['unit','all','09'],['unit','m5-5a-c1-fixture','10'],['unit','m5-3j','11'],['unit','restart','12'],['unit','stop-race','13'],['unit','stop-lease','14'],['unit','stop-receipt','15'],['unit','stop-failure','16'],['integration','native','17'],['unit','hotfix-3k','18'],['ui','ui','19']];
let failed=false;for(const [suite,profile,id]of gates){const child=spawn(process.execPath,['m5/tests/m5-5a-c1-run.mjs',hash,suite,profile,id],{windowsHide:true,stdio:'inherit'});const code=await new Promise((r,j)=>{child.once('error',j);child.once('close',r);});if(code!==0)failed=true;}process.exitCode=failed?1:0;
