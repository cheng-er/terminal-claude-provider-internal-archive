import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {ownRoot} from '../../deploy/test-support.mjs';
import {sha} from '../../deploy/platform.mjs';
import {casWrite,loadObject,readOrdinary,storeObject} from '../../deploy/plugin-migration-data.mjs';

test('published backup is readable if the publisher exits before temporary cleanup',t=>{
  const spec={backup:ownRoot(t)}, bytes=Buffer.from('published bytes'), digest=sha(bytes);
  const script=[
    "import fs from 'node:fs';",
    "import {storeObject} from './deploy/plugin-migration-data.mjs';",
    "const [backup,target]=process.argv.slice(1),remove=fs.rmSync;",
    "fs.rmSync=(...args)=>{if(fs.existsSync(target))process.exit(75);return remove(...args);};",
    "storeObject({backup},Buffer.from('published bytes'));"
  ].join('\n');
  const target=path.join(spec.backup,'objects',digest+'.bin');
  const child=spawnSync(process.execPath,['--input-type=module','-e',script,spec.backup,target],{encoding:'utf8',windowsHide:true,cwd:path.resolve(import.meta.dirname,'../..')});
  assert.equal(child.status,75,child.stderr);
  assert.deepEqual(loadObject(spec,digest),bytes);
  const st=fs.statSync(target,{bigint:true});
  assert.equal(storeObject(spec,bytes),digest);
  assert.equal(fs.statSync(target,{bigint:true}).ino,st.ino);
  const binary=Buffer.from([0xef,0xbb,0xbf,0x00,0xff]);
  assert.deepEqual(loadObject(spec,storeObject(spec,binary)),binary);
});

test('CAS rechecks the target after staging and refuses a directory junction',t=>{
  const root=ownRoot(t),file=path.join(root,'target');
  const before=Buffer.from('before'),after=Buffer.from('after');
  fs.writeFileSync(file,before);
  const write=fs.writeFileSync;
  t.mock.method(fs,'writeFileSync',(name,...args)=>{
    write(name,...args);
    if(name!==file)write(file,'concurrent bytes');
  });
  assert.throws(()=>casWrite(file,after,{before:sha(before),after:sha(after),code:'TEST_DRIFT'}),{code:'TEST_DRIFT'});
  assert.equal(fs.readFileSync(file,'utf8'),'concurrent bytes');
  assert.equal(casWrite(file,null,{before:sha('concurrent bytes'),after:null,code:'TEST_DRIFT'}),'written');
  assert.equal(casWrite(file,null,{before:sha('concurrent bytes'),after:null,code:'TEST_DRIFT'}),'already');
  write(file,Buffer.from([0xff,0xfe,0x61,0x00]));
  assert.throws(()=>readOrdinary(file),{code:'BOM_FORBIDDEN'});
  const directory=path.join(root,'directory'),alias=path.join(root,'alias');
  fs.mkdirSync(directory);fs.symlinkSync(directory,alias,'junction');
  assert.throws(()=>readOrdinary(path.join(alias,'missing')),{code:'LINK_FORBIDDEN'});
});
