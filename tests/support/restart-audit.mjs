import fs from 'node:fs';
import path from 'node:path';
import {mRoot} from './snapshot.mjs';
import {readJson,sha256} from './manifest.mjs';
const records=[];
for(let n=1;n<=3;n++){
 const runRoot=path.join(mRoot,'artifacts/runs/s1t-baseline-gap-ui-'+n),m=readJson(path.join(runRoot,'manifest.json')),fakeDir=path.join(runRoot,'evidence/test-logs');
 const files=fs.readdirSync(fakeDir).filter(f=>/^fake-.*\.ndjson$/.test(f));
 const candidates=files.map(file=>({file,rows:fs.readFileSync(path.join(fakeDir,file),'utf8').split('\n').filter(Boolean).map(JSON.parse)}));
 const original=candidates.find(x=>x.rows.some(e=>e.event==='submit'&&e.text==='r2 title initialize'));
 if(!original)throw Error('No manual-title initial fake receipt '+runRoot);
 const ready=original.rows.find(e=>e.event==='ready'),exited=original.rows.find(e=>e.event==='exit'),terminalId=ready.terminalId,runId=ready.name;
 const events=[],sources=[];
 for(const file of fs.readdirSync(runRoot).filter(f=>/^boundary-\d+\.ndjson$/.test(f))){const bytes=fs.readFileSync(path.join(runRoot,file));sources.push({file,sha256:sha256(bytes)});for(const [line,text]of String(bytes).split('\n').entries())if(text){const e=JSON.parse(text);if((e.type==='transport'&&e.method==='killTerminal'&&e.args?.[0]===terminalId)||(['managed-tick-start','managed-tick-end','list-terminals-start','list-terminals-result','managed-tick-error'].includes(e.type)&&(!exited||Math.abs(Date.parse(e.at)-exited.at)<1800)))events.push({...e,file,line:line+1});}}
 events.sort((a,b)=>a.at.localeCompare(b.at));
 const launch=path.join(runRoot,'evidence/registry/launch',runId+'.exit.json'),receipt=fs.existsSync(launch)?readJson(launch):null;
 const row={gapId:'B3G-RESTART-STALE-TERMINALS',runRoot,profile:m.profile,exit:m.exitCode,counts:m.counts,passed:m.validation.ok,cleanup:m.cleanup.ok,testHash:m.testHash,fixtureHash:m.fixtureHash,terminalId,runId,fakeExitAt:exited?new Date(exited.at).toISOString():null,launcherExit:receipt,events,sources};
 fs.writeFileSync(path.join(runRoot,'s1t-restart-timeline.json'),JSON.stringify(row,null,2));records.push(row);
}
const out={gapId:'B3G-RESTART-STALE-TERMINALS',authorization:'M5-4-S1-T-补充4.md',runs:records.length,failed:records.filter(r=>!r.passed).length,passed:records.filter(r=>r.passed).length,records};
fs.writeFileSync(path.join(mRoot,'logs/s1t-baseline-restart-repetitions.json'),JSON.stringify(out,null,2));
console.log(JSON.stringify({runs:out.runs,passed:out.passed,failed:out.failed,records:records.map(r=>({runRoot:r.runRoot,exit:r.exit,fakeExitAt:r.fakeExitAt,killAt:r.events.filter(e=>e.type==='transport').map(e=>e.at),timelineEvents:r.events.length,cleanup:r.cleanup}))}));
