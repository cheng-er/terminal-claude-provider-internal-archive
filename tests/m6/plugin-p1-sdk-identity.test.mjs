import {copyProductContract} from './fixtures/plugin-p1-product-contract.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {run} from '../../deploy/plugin-p1/check.mjs';

const loader='tools/plugin-files/sdk.mjs';
const setup="import {DaemonClient as Client} from '../tools/plugin-files/sdk.mjs';\nconst client=new Client();\n";
const cases=[
  ['.then', "client.getDaemonStatus().then(state=>state.version);"],
  ['解构别名', "const {getLastServerInfoMessage:read}=client; read();"],
  ['解构形参', "function read({getDaemonStatus:status}){return status();} read(client);",null,false],
  ['重新赋值', "let active; active=client; active.getDaemonStatus();"],
  ['跨模块传参', "inspect(client);", "export function inspect(peer){return peer.getDaemonStatus();}",false],
  ['review4 status 事件', "client.on('status', message=>message.payload.version);"],
  ['全部原始事件', "client.subscribeRawMessages(message=>message.payload);",null,true],
  ['本地同名方法', "const local={getDaemonStatus(){return {version:'local'};}}; local.getDaemonStatus();",null,false],
  ['review4 非版本事件', "client.on('agent_deleted',()=>{});",null,false],
];
for(const [label,body,helper,red=true] of cases)test((['解构形参','跨模块传参'].includes(label)?'返工5-裁定3 改期望 ':'')+'返工4-裁定1 SDK 身份 '+label,t=>{
  const parent=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(import.meta.dirname,'../../../runs/rework4/fixtures'));
  fs.mkdirSync(parent,{recursive:true});
  const root=fs.mkdtempSync(path.join(parent,'identity-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  copyProductContract(root, 'S2');
  const stage='stage/terminal-chat/';
  const files={[loader]:'export class DaemonClient {}','server/use.mjs':setup+(helper?"import {inspect} from './helper.mjs';\n":'')+body};
  if(helper)files['server/helper.mjs']=helper;
  for(const [name,content] of Object.entries(files)){
    const file=path.join(root,stage,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,content);
  }
  const result=run(root,'S2');
  assert.equal(result.exit,red?1:0,JSON.stringify(result.findings));
  if(red)assert.ok(result.findings.some(hit=>hit.reason==='VERSION_MATERIAL_OUTSIDE_GATE' &&
    hit.file===stage+(helper?'server/helper.mjs':'server/use.mjs') && hit.line===(helper?1:3)),JSON.stringify(result.findings));
});
