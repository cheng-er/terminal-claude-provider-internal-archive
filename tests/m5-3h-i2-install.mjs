// Install only after the sealed full matrix and five performance runs finish.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {mRoot} from './support/snapshot.mjs';
const file=path.join(mRoot,'tests/r3/regression/r3-coordinator.test.mjs');
let source=fs.readFileSync(file,'utf8').split("test('I2 same terminal")[0];
assert(source.includes('export async function setup'));
source=source.replace('JSON.stringify({at:Date.now(),m,a})',`JSON.stringify({at:Date.now(),m,a,pid:process.pid,stack:new Error().stack,agents:read(),registration:peek('r3.json'),bindings:peek('bindings.json')})`);
source=source.replace("const call=(m,a)=>", "const peek=name=>{try{return JSON.parse(fs.readFileSync(dir+'/'+name));}catch(e){return {readError:e.code??e.message};}};const call=(m,a)=>");
source=source.replace('write(all);return agent;',"write(all);call('createdAgent',agent);return agent;");
source=source.replace('async fetchAgent({agentId}){return',"async fetchAgent({agentId}){call('fetchAgent',{agentId});return");
source=source.replace('R3_FAKE_DIR:dir,...',"R3_FAKE_DIR:dir,NODE_V8_COVERAGE:dir+'/coverage',...");
source+=`
// Exact original I2 order, readiness condition, 1100 ms sleep and === 2.
// Diagnostic snapshots are side evidence; they never gate or repair the fixture.
for(let iteration=1;iteration<=20;iteration++)test('I2 diagnostic external archive round '+iteration,async t=>{
 const h=await setup(t),timeline=[];
 t.after(async()=>{
  if(h.child.exitCode===null)h.child.kill('SIGTERM');await h.ended;const directory=h.dir+'/coverage',files=fs.existsSync(directory)?fs.readdirSync(directory).filter(n=>n.endsWith('.json')):[],coverage=[];
  for(const file of files){const v=JSON.parse(fs.readFileSync(directory+'/'+file));for(const script of v.result)if(['managed-owner.mjs','managed-bridge.mjs','bridge.mjs','coordinator.mjs'].includes(script.url.split('/').at(-1)))coverage.push(script);}
  fs.writeFileSync(root+'/logs/m5-3h-i2-coverage-'+iteration+'.json',JSON.stringify({iteration,files,coverage},null,2));
 });
 const read=name=>{try{return JSON.parse(fs.readFileSync(h.dir+'/'+name,'utf8'));}catch(e){return {readError:e.code??e.message};}};
 const record=event=>timeline.push({at:Date.now(),event,agents:read('agents.json'),registration:read('r3.json'),bindings:read('bindings.json'),calls:h.calls()});
 try{
  await wait(()=>!!JSON.parse(fs.readFileSync(h.dir+'/agents.json'))['agent-0']);record('initial-agent-observed');
  const agents=JSON.parse(fs.readFileSync(h.dir+'/agents.json'));record('archive-read');
  agents['agent-0'].archivedAt='manual';const tmp=h.dir+'/agents.json.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify(agents));fs.renameSync(tmp,h.dir+'/agents.json');record('archive-published');
  const result=await h.hook('SessionStart','two',{source:'startup'});record('second-hook-published');
  await sleep(1100);record('assertion');assert.equal(h.calls('createAgent').length,2);
 }finally{
  record('finished');const result={iteration,sut:code,fixture:h.dir,timeline,calls:h.calls(),coordinatorLog:h.log(),stderr:h.stderr()};
  fs.writeFileSync(root+'/logs/m5-3h-i2-round-'+iteration+'.json',JSON.stringify(result,null,2));
 }
});
`;
fs.writeFileSync(path.join(mRoot,'tests/r3/regression/m5-3h-i2-diagnostic.test.mjs'),source);
const catalogFile=path.join(mRoot,'tests/cases.json'),catalog=JSON.parse(fs.readFileSync(catalogFile));
assert(!catalog.profiles.includes('i2-diagnostic'));
fs.copyFileSync(catalogFile,path.join(mRoot,'logs/m5-3h-cases-sealed-05.json'));
catalog.profiles.push('i2-diagnostic');catalog.requiredProfiles['i2-diagnostic']={unit:['i2-external-archive-diagnostic']};
const entry={id:'i2-external-archive-diagnostic',file:'regression/m5-3h-i2-diagnostic.test.mjs',suite:'unit',profiles:['i2-diagnostic'],tags:['diagnostic','I2'],required:true,assertions:Array.from({length:20},(_,i)=>({id:'assert-i2-diagnostic-'+(i+1),name:'I2 diagnostic external archive round '+(i+1)}))};
catalog.cases.push(entry);fs.writeFileSync(catalogFile,JSON.stringify(catalog,null,2)+'\n');
const coverageFile=path.join(mRoot,'tests/coverage-map.json'),coverage=JSON.parse(fs.readFileSync(coverageFile));
coverage.m5_3h.i2Diagnostic={case:entry,authorization:'M5-3h adjudication 1',limits:{perSnapshot:20,total:40,wallMinutes:60},originalAssert:2,originalSleepMs:1100,productChanges:false,status:'diagnosis pending'};
fs.writeFileSync(coverageFile,JSON.stringify(coverage,null,2)+'\n');
console.log(JSON.stringify({profile:'i2-diagnostic',iterations:20,file:'regression/m5-3h-i2-diagnostic.test.mjs'}));
