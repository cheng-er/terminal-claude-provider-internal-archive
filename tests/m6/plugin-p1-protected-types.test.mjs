import test from 'node:test';
import assert from 'node:assert/strict';
import {ts,visit} from '../../deploy/plugin-p1/scan.mjs';
import {protectedTypes} from '../../deploy/plugin-p1/source-model.mjs';
const prefix='stage/terminal-chat/';
const sdk="import {DaemonClient} from './sdk.mjs';";
const host="import type {PluginServerContext} from '@getpaseo/plugin/server';";
function analyze(text,kind){
  const file=prefix+'bridge.ts',source=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true);
  const sources=new Map([[file,{source}]]);
  const model=protectedTypes(sources),members=[],erased=[];
  visit(source,node=>{
    if(ts.isPropertyAccessExpression(node)&&['getDaemonStatus','handle','registerSettings'].includes(node.name.text) && model.receiver(node,kind))members.push(node.name.text);
    if(model.erased(node,kind))erased.push(node.getText(source));
  });
  return {members,erased};
}
test('返工5-裁定2 改期望 未标注 SDK 回调放行，显式 SDK 回调判红',()=>{
  const body="async function withClient(url,fn){const c=new DaemonClient({url,clientId:'w'});await c.connect();try{return await fn(c);}finally{await c.close();}}export const ver=url=>withClient(url,async c=>(await c.getDaemonStatus()).version);";
  assert.deepEqual(analyze(sdk+body,'client').members,[]);
  assert.deepEqual(analyze(sdk+body.replace('async c=>','async (c:DaemonClient)=>'),'client').members,['getDaemonStatus']);
});
test('返工5-裁定2 改期望 宿主转换处判红，后续 any 注册放行',()=>{
  const result=analyze(host+"declare const server:PluginServerContext;(server as any).registerSettings?.({});const {handle:h}=server as any;h({},()=>{});server.handle({},()=>{});server.registerSettings({});",'host');
  assert.deepEqual(result.members,['handle','registerSettings']);assert.equal(result.erased.length,2);
});
test('protected types: assertions, assignments, explicit call parameters and ordinary values',()=>{
  const result=analyze(sdk+"declare const c:DaemonClient;declare function pass(x:unknown):void;const x:any=c;let y:unknown;y=c;pass(c);const z=<any>c;const a=c as unknown;const ordinary={} as any;pass({});",'client');
  assert.equal(result.erased.length,5);
});
test('typed SDK factory, this field and bridge loader',()=>{
  const code=sdk+"class Probe{client=new DaemonClient({});read(){return this.client.getDaemonStatus()}} async function open(){return new DaemonClient({})} async function raw(){return (await open()).getDaemonStatus()}";
  assert.deepEqual(analyze(code,'client').members,['getDaemonStatus','getDaemonStatus']);
});
