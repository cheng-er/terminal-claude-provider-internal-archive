import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {registerHooks} from 'node:module';
import {directServers} from './project-run-fixture.mjs';

const cases=[
  ['no_server_info','握手'],['host_unreachable','连接'],['INVALID_VERSION','版本格式'],
  ['INCOMPATIBLE','版本范围'],['WRONG_IDENTITY','身份'],['MISSING_CAPABILITY','权限'],['UNKNOWN_ABI','协议'],
];
const sdk=`export const createPaseoApi=()=>{throw Error('unexpected subscription');};export class DaemonClient{
  constructor({url}){this.reason=new URL(url).searchParams.get('case');}
  async connect(){}
  async close(){}
  getLastServerInfoMessage(){
    if(this.reason==='no_server_info')return null;
    return {serverId:'dg',version:this.reason==='INVALID_VERSION'?'invalid':this.reason==='INCOMPATIBLE'?'1.0.0':'0.16.2',
      permissions:this.reason==='MISSING_CAPABILITY'?[]:['daemon.read'],protocolVersion:this.reason==='UNKNOWN_ABI'?2:1};
  }
  async getDaemonStatus(){if(this.reason==='host_unreachable')throw Error('synthetic failure');return {serverId:this.reason==='WRONG_IDENTITY'?'other':'dg'};}
}`;
const hooks=registerHooks({resolve(spec,context,next){
  if(spec==='./sdk.mjs' && context.parentURL?.endsWith('/readiness.mjs'))return {url:'data:text/javascript,'+encodeURIComponent(sdk),shortCircuit:true};
  return next(spec,context);
}});
const {ManagedBridge}=await import('../../stage/terminal-chat/managed-bridge.mjs');
hooks.deregister();

test('host qualification failures during open',{concurrency:true},async t=>{
  const prior=process.env.PASEO_AGENT_ID;
  process.env.PASEO_AGENT_ID='dg-agent';
  t.after(()=>{if(prior===undefined)delete process.env.PASEO_AGENT_ID;else process.env.PASEO_AGENT_ID=prior;});
  const diagnostics=t.mock.method(process.stderr,'write',()=>true);
  await Promise.all(cases.map(([reason,message])=>t.test(reason,async sub=>{
    const directory=await fs.mkdtemp(path.join(os.tmpdir(),'dg-gate-'));
    sub.after(()=>fs.rm(directory,{recursive:true,force:true}));
    const runtimeFile=path.join(directory,'runtime.json'),url='ws://127.0.0.1:0/ws?case='+reason;
    await fs.writeFile(runtimeFile,JSON.stringify({hiddenTerminal:true,managedEnabled:true,nativeMcpPrivateRoot:path.join(directory,'private'),registry:directory,url,claudePath:process.execPath}));
    const bridge=new ManagedBridge({directory,runtimeFile,directMcp:true,log(){}});
    bridge.bootCoordinator=async()=>{};
    const start=performance.now();
    await assert.rejects(bridge.open('terminal-dg',directory,false,{mcpServers:directServers(url,'dg-agent')}),error=>{
      assert.equal(error.code,'DIRECT_MCP_COORDINATOR_NOT_READY');
      assert.match(error.message,new RegExp(message));
      return true;
    });
    assert.ok(performance.now()-start<2000);
  })));
  assert.deepEqual(diagnostics.mock.calls.map(call=>JSON.parse(call.arguments[0])),cases.map(()=>({event:'terminal-chat-diagnostic',code:'PROBE_FAILED',message:'Probe failed'})));
});
