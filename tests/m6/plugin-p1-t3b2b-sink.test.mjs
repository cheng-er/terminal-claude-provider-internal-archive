import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

const cwd = new URL('../../stage/terminal-chat/', import.meta.url);
function isolated(source, directory) {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', source, directory], {cwd, encoding:'utf8', windowsHide:true});
  assert.equal(child.status, 0, child.stderr);
  return child;
}
const imports = `
  import assert from 'node:assert/strict';
  import {createLogger, processLogFile, processDiagnosticSink} from './logging.mjs';
  const dir = process.argv[1];
`;
for (const role of ['bridge','coordinator','register']) test('C1 first role owns diagnostics: '+role, t => {
  const dir = mkdtempSync(path.join(tmpdir(),'diagnostic sink '));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  isolated(imports + `
    createLogger(undefined);
    createLogger(dir+'/other.ndjson');
    assert.equal(processDiagnosticSink(), undefined);
    const first = createLogger(processLogFile(dir, `+JSON.stringify(role)+`, 'test', 1));
    createLogger(processLogFile(dir,'bridge','next',2));
    createLogger(processLogFile(dir,'register','next',3));
    assert.equal(processDiagnosticSink(), first);
    await first.flushCounts();
    const rows = (await import('node:fs')).readFileSync(first.file,'utf8').trim().split('\\n').map(JSON.parse);
    assert.ok(rows.find(r=>r.event==='log-counters').message.counters.some(c=>c.event==='diagnostic-sink-duplicate' && c.count===2));
  `,dir);
});
for (const withFile of [false,true]) test('C2 exclusive finite byte output, role file = '+withFile,t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'diagnostic bytes '));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const child=isolated(imports+`
    import {emitDiagnostic} from './server/diagnostic-outlet.ts';
    import {classifyError} from './server/error-classification.ts';
    const log=createLogger(processLogFile(`+(withFile?'dir':"''")+`,'bridge','test',1));
    const marker='C:/Private Marker/invalid input';
    let reads=0;
    const hostile=new Proxy({}, {get(){reads++;throw Error(marker)},getPrototypeOf(){throw Error(marker)}});
    const err=Object.defineProperty(new TypeError(marker),'message',{get(){reads++;throw Error(marker)}});
    for(const input of [err,hostile,marker]) emitDiagnostic(classifyError(input));
    assert.equal(reads,0);
    await log.flush();
  `,dir);
  const event='terminal-chat-diagnostic';
  const expected=[{code:'TYPE',message:'Invalid input'},...Array(2).fill({code:'PROBE_FAILED',message:'Probe failed'})];
  const raw=withFile?readFileSync(path.join(dir,'terminal-chat-bridge-test-1.ndjson'),'utf8'):child.stderr;
  assert.doesNotMatch(raw,/Private Marker/);
  assert.equal(child.stdout,'');
  const rows=raw.trim().split(/\r?\n/).map(JSON.parse);
  if(withFile){
    assert.equal(child.stderr,'');
    assert.deepEqual(rows.map(({at,pid,...r})=>r),expected.map(dto=>({event,direction:event,code:dto.code,message:dto})));
  }else assert.deepEqual(rows,expected.map(dto=>({event,...dto})));
});
