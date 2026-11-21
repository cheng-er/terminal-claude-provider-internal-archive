import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {ownRoot} from '../../deploy/test-support.mjs';
import {sha} from '../../deploy/platform.mjs';
import {casWrite,loadObject,readOrdinary,storeObject} from '../../deploy/plugin-migration-data.mjs';

function publishChild(){
  const [backup,mode,label]=process.argv.slice(1);
  const bytes=Buffer.alloc(32768,label);
  function barrier(){
    fs.writeSync(1,'barrier\n');
    const deadline=Date.now()+30000;
    while(!fs.existsSync(path.join(backup,'release'))){
      if(Date.now()>deadline)throw Error('publication barrier timed out');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5);
    }
  }
  const write=fs.writeFileSync,link=fs.linkSync,sync=fs.fsyncSync;
  let outcome='no-link',synced=false;
  fs.fsyncSync=fd=>{sync(fd);synced=true;};
  fs.writeFileSync=(file,data,...args)=>{
    if(mode==='partial'){
      write(file,data.subarray(0,data.length/2),...args);
      barrier();
      throw Error('partial writer released');
    }
    return write(file,data,...args);
  };
  fs.linkSync=(from,to)=>{
    if(!synced)throw Error('linked without fsync');
    if(mode==='race')barrier();
    try{link(from,to);outcome='created';}
    catch(error){if(error.code==='EEXIST')outcome='exists';throw error;}
    if(mode==='linked')barrier();
  };
  const hash=storeObject({backup},bytes);
  fs.writeSync(1,JSON.stringify({outcome,hash})+'\n');
}

function publisher(t,backup,mode,label){
  const script="import fs from 'node:fs';import path from 'node:path';"+
    "import {storeObject} from './deploy/plugin-migration-data.mjs';("+publishChild.toString()+")()";
  const child=spawn(process.execPath,['--input-type=module','-e',script,backup,mode,label],{
    cwd:path.resolve(import.meta.dirname,'../..'),stdio:['ignore','pipe','inherit'],windowsHide:true
  });
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const closed=once(child,'close');
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');await closed;});
  return {child,closed,async barrier(){assert.equal((await lines.next()).value,'barrier');},
    async result(){const line=await lines.next();assert.equal((await closed)[0],0);return JSON.parse(line.value);}};
}

test('published backup recovers after forced exit between link and temporary cleanup',async t=>{
  const spec={backup:ownRoot(t)},bytes=Buffer.alloc(32768,'a'),digest=sha(bytes);
  const target=path.join(spec.backup,'objects',digest+'.bin');
  const pub=publisher(t,spec.backup,'linked','a');
  await pub.barrier();
  assert.equal(fs.lstatSync(target).nlink,2);
  assert.equal(pub.child.kill('SIGKILL'),true);
  assert.equal((await pub.closed)[1],'SIGKILL');
  assert.throws(()=>loadObject(spec,digest),{code:'LINK_FORBIDDEN'});
  const unrelated=target+'.00000000-0000-4000-8000-000000000001.tmp';
  fs.writeFileSync(unrelated,'keep');
  const ino=fs.statSync(target,{bigint:true}).ino;
  assert.equal(storeObject(spec,bytes),digest);
  assert.equal(fs.statSync(target,{bigint:true}).ino,ino);
  assert.equal(fs.statSync(target).nlink,1);
  assert.equal(fs.readFileSync(unrelated,'utf8'),'keep');
  assert.deepEqual(loadObject(spec,digest),bytes);
  const binary=Buffer.from([0xef,0xbb,0xbf,0x00,0xff]);
  assert.deepEqual(loadObject(spec,storeObject(spec,binary)),binary);
});

test('two publishers race at link for twenty distinct objects',async t=>{
  const backup=ownRoot(t),gate=path.join(backup,'release');
  for(let round=0;round<20;round++){
    const label=String(round).padStart(2,'0'),bytes=Buffer.alloc(32768,label),digest=sha(bytes);
    const pair=[publisher(t,backup,'race',label),publisher(t,backup,'race',label)];
    await Promise.all(pair.map(p=>p.barrier()));
    fs.writeFileSync(gate,'go');
    const results=await Promise.all(pair.map(p=>p.result()));
    assert.deepEqual(results.map(r=>r.outcome).sort(),['created','exists']);
    assert.ok(results.every(r=>r.hash===digest));
    assert.deepEqual(loadObject({backup},digest),bytes);
    assert.equal(fs.statSync(path.join(backup,'objects',digest+'.bin')).nlink,1);
    fs.unlinkSync(gate);
  }
  assert.equal(fs.readdirSync(path.join(backup,'objects')).length,20);
});

test('forced exit during temporary write cannot publish a partial object',async t=>{
  const backup=ownRoot(t),bytes=Buffer.alloc(32768,'b'),digest=sha(bytes);
  const dir=path.join(backup,'objects'),target=path.join(dir,digest+'.bin');
  const pub=publisher(t,backup,'partial','b');
  await pub.barrier();
  assert.equal(pub.child.kill('SIGKILL'),true);
  assert.equal((await pub.closed)[1],'SIGKILL');
  const names=fs.readdirSync(dir);
  assert.equal(names.length,1);
  assert.ok(names[0].endsWith('.tmp'));
  assert.equal(fs.statSync(path.join(dir,names[0])).size,bytes.length/2);
  assert.equal(fs.existsSync(target),false);
  assert.equal(storeObject({backup},bytes),digest);
  assert.deepEqual(loadObject({backup},digest),bytes);
});

test('EEXIST rejects a concurrently published corrupt object',t=>{
  const backup=ownRoot(t),bytes=Buffer.from('expected'),digest=sha(bytes);
  const link=fs.linkSync;
  t.mock.method(fs,'linkSync',(from,to)=>{
    fs.writeFileSync(to,'conflict',{flag:'wx'});
    return link(from,to);
  });
  assert.throws(()=>storeObject({backup},bytes),{code:'BACKUP_CORRUPT'});
  assert.equal(fs.readFileSync(path.join(backup,'objects',digest+'.bin'),'utf8'),'conflict');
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
