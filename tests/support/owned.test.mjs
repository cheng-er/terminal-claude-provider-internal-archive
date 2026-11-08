import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {ownedDirectory} from './owned.mjs';
const base=process.env.M5_RUN_ROOT;
if(!base)throw Error('Run under support runner / explicit M5_RUN_ROOT');
for(const failure of ['assertion','loader'])test(failure+' failure propagates and outer finally cleans owned fixture',()=>{
  const owned=ownedDirectory(path.join(base,'owner-tests'),'fixture-');let caught;
  try {if(failure==='assertion')assert.fail('INJECTED_ASSERTION');const loader=owned.directory+'/bad-loader.mjs';fs.writeFileSync(loader,"throw Error('INJECTED_LOADER')");const r=spawnSync(process.execPath,['--import',pathToFileURL(loader).href,'--eval','0'],{encoding:'utf8',windowsHide:true});assert.notEqual(r.status,0);throw Error(r.stderr);}
  catch(e){caught=e;}finally{owned.cleanup({error:caught,diagnosticRoot:path.join(base,'diagnostics')});}
  assert.match(String(caught),failure==='assertion'?/INJECTED_ASSERTION/:/INJECTED_LOADER/);
  assert.equal(fs.existsSync(owned.directory),false);assert.equal(owned.report.ok,true);
  console.log(JSON.stringify(owned.report));
});
