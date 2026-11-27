import './test-support.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {copyDeployWithRegistry,fixture,options,repo,reviewedHostOptions} from './test-support.mjs';
import * as m from './engine.mjs';

const commandEvents=['SessionStart','UserPromptSubmit','SessionEnd'];
const httpEvents=['MessageDisplay','Stop','StopFailure'];
const otherEvents=['Notification','PermissionRequest','PreToolUse','PostToolUse','SubagentStart','SubagentStop','TeammateIdle','PostToolUseFailure','PostCompact','Elicitation','ElicitationResult','PostToolBatch'];
const ownedCommand=s=>`"${process.execPath}" "${path.join(s.install,'hook/register.mjs')}" --runtime "${s.oldRuntime}" --terminal-chat-owned-v1`;
const ownedCommandAt=(s,runtime)=>`"${process.execPath}" "${path.join(s.install,'hook/register.mjs')}" --runtime "${runtime}" --terminal-chat-owned-v1`;
const httpHook=(port,event)=>({type:'http',url:`http://127.0.0.1:${port}/terminal-chat/${event}`,headers:{'X-Paseo-Terminal-Id':'$PASEO_TERMINAL_ID'},allowedEnvVars:['PASEO_TERMINAL_ID'],timeout:1});

function settingsFor(s,owned){
  const port=JSON.parse(fs.readFileSync(s.oldRuntime,'utf8')).hookPort;
  const command={type:'command',command:ownedCommand(s),timeout:1};
  const hooks={
    SessionStart:[{hooks:[...(owned?[command]:[])]},{hooks:[{type:'command',command:'echo ss-other',timeout:1}]}],
    UserPromptSubmit:[{hooks:[...(owned?[command]:[]),{type:'command',command:'echo ups-other',timeout:1}]},{matcher:'',hooks:[{type:'command',command:'echo ups-2',timeout:1}]}],
    SessionEnd:[{hooks:[...(owned?[command]:[]),{type:'command',command:'echo se-other',timeout:1}]},{matcher:'',hooks:[{type:'command',command:'echo se-2',timeout:1}]}],
    MessageDisplay:owned?[{hooks:[httpHook(port,'MessageDisplay')]}]:[],
    Stop:[...(owned?[{hooks:[httpHook(port,'Stop')]}]:[]),{hooks:[{type:'command',command:'echo stop-other',timeout:1}]},{matcher:'',hooks:[{type:'command',command:'echo stop-2',timeout:1}]}],
    StopFailure:[...(owned?[{hooks:[httpHook(port,'StopFailure')]}]:[]),{hooks:[{type:'command',command:'echo sf-other',timeout:1}]},{matcher:'',hooks:[{type:'command',command:'echo sf-2',timeout:1}]}],
    Notification:[{matcher:'permission_prompt',hooks:[{type:'command',command:'echo notify',timeout:1}]}],
    PermissionRequest:[{hooks:[{type:'command',command:'echo perm-1',timeout:1}]},{hooks:[{type:'command',command:'echo perm-2',timeout:1}]}],
    PreToolUse:[{matcher:'AskUserQuestion',hooks:[{type:'command',command:'echo pre-1',timeout:1}]},{hooks:[{type:'command',command:'echo pre-2',timeout:1}]}],
    PostToolUse:[{hooks:[{type:'command',command:'echo post-1',timeout:1}]},{hooks:[{type:'command',command:'echo post-2',timeout:1}]}],
    SubagentStart:[{hooks:[{type:'command',command:'echo sub-start',timeout:1}]}],
    SubagentStop:[{hooks:[{type:'command',command:'echo sub-stop',timeout:1}]}],
    TeammateIdle:[{hooks:[{type:'command',command:'echo idle',timeout:1}]}],
    PostToolUseFailure:[{hooks:[{type:'command',command:'echo post-failure',timeout:1}]}],
    PostCompact:[{hooks:[{type:'command',command:'echo compact',timeout:1}]}],
    Elicitation:[{hooks:[{type:'command',command:'echo elicitation',timeout:1}]}],
    ElicitationResult:[{hooks:[{type:'command',command:'echo elicitation-result',timeout:1}]}],
    PostToolBatch:[{hooks:[{type:'command',command:'echo batch',timeout:1}]}]
  };
  for(const event of Object.keys(hooks))if(!hooks[event].length)delete hooks[event];
  return {env:{KEEP:'settings-secret-sentinel'},model:'claude-opus-5-5',hooks,subagentPromptCacheTtl:1,theme:'dark',untouched:{keep:true}};
}
function writeSettings(s,owned=true){fs.writeFileSync(s.settings,JSON.stringify(settingsFor(s,owned)));return fs.readFileSync(s.settings);}
function parsedSettings(s){return JSON.parse(fs.readFileSync(s.settings,'utf8').replace(/^\uFEFF/,''));}
function locateHook(settings,event,type){for(const group of settings.hooks[event]??[])for(const hook of group.hooks)if(hook.type===type&&(type==='command'?hook.command?.includes('--terminal-chat-owned-v1'):/\/terminal-chat\//.test(hook.url??'')))return hook;throw Error('owned hook not found');}
function countHandlers(settings){let n=0;for(const groups of Object.values(settings.hooks??{}))for(const group of groups)n+=group.hooks.length;return n;}

function isOwnedValue(event,hook,port){
  if(commandEvents.includes(event)&&hook?.type==='command')return typeof hook.command==='string'&&hook.command.includes('--terminal-chat-owned-v1');
  if(httpEvents.includes(event)&&hook?.type==='http')return hook.url===`http://127.0.0.1:${port}/terminal-chat/${event}`;
  return false;
}
function jsonNodes(text){
  let i=text.charCodeAt(0)===0xFEFF?1:0;
  const ws=()=>{while(i<text.length&&/\s/.test(text[i]))i++;};
  const str=()=>{const start=i;i++;while(i<text.length){const c=text[i];if(c==='\\'){i+=2;continue;}i++;if(c==='"')break;}return text.slice(start,i);};
  function value(){
    ws();const start=i;
    if(text[i]==='{'){i++;const members=[];ws();if(text[i]!=='}')for(;;){ws();const keyStart=i;const key=JSON.parse(str());ws();i++;const v=value();members.push({key,keyStart,end:v.end,value:v});ws();if(text[i]!==',')break;i++;}ws();i++;return {kind:'object',start,end:i,members};}
    if(text[i]==='['){i++;const elements=[];ws();if(text[i]!==']')for(;;){const v=value();elements.push({start:v.start,end:v.end,value:v});ws();if(text[i]!==',')break;i++;}ws();i++;return {kind:'array',start,end:i,elements};}
    if(text[i]==='"'){const s=str();return {kind:'scalar',start,end:i,raw:s};}
    const match=/^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?|true|false|null)/.exec(text.slice(i));assert.ok(match);i+=match[0].length;return {kind:'scalar',start,end:i};
  }
  const root=value();ws();assert.equal(i,text.length);return root;
}
function memberRange(node,index){const m=node.members;if(m.length===1)return [node.start+1,node.end-1];return index===m.length-1?[m[index-1].end,m[index].end]:[m[index].keyStart,m[index+1].keyStart];}
function elementRange(node,index){const e=node.elements;if(e.length===1)return [node.start+1,node.end-1];return index===e.length-1?[e[index-1].end,e[index].end]:[e[index].start,e[index+1].start];}
function expectedAfterRemoval(buffer,port){
  const text=buffer.toString('utf8'),root=jsonNodes(text),hooksMember=root.members.find(m=>m.key==='hooks');
  const ranges=[];
  hooksMember.value.members.forEach((eventMember,eventIndex)=>{
    const event=eventMember.key,groups=eventMember.value,groupDeletes=[],inner=[];
    groups.elements.forEach((groupEl,groupIndex)=>{
      const hooks=groupEl.value.members.find(m=>m.key==='hooks');
      const owned=[];
      hooks.value.elements.forEach((hookEl,hookIndex)=>{const value=JSON.parse(text.slice(hookEl.start,hookEl.end));if(isOwnedValue(event,value,port))owned.push(hookIndex);});
      if(owned.length&&owned.length===hooks.value.elements.length)groupDeletes.push(groupIndex);
      else for(const index of owned)inner.push(elementRange(hooks.value,index));
    });
    if(groupDeletes.length&&groupDeletes.length===groups.elements.length)ranges.push(memberRange(hooksMember.value,eventIndex));
    else{ranges.push(...inner);for(const index of groupDeletes)ranges.push(elementRange(groups,index));}
  });
  ranges.sort((a,b)=>b[0]-a[0]);
  let out=text;
  for(const [start,end]of ranges)out=out.slice(0,start)+out.slice(end);
  return Buffer.from(out,'utf8');
}

test('返工 I1 命令与 URL 按可信原值精确归属，改过的不删除并提示事件',async t=>{
  const cases=[
    ['command 前缀',(st)=>{const hook=locateHook(st,'SessionStart','command');hook.command='cmd.exe /c echo '+hook.command;},'SessionStart'],
    ['command 追加参数',(st)=>{const hook=locateHook(st,'SessionStart','command');hook.command+=' --user-appended';},'SessionStart'],
    ['command 解释器路径改变',(st)=>{const hook=locateHook(st,'SessionStart','command');hook.command=hook.command.replace(/^"[^"]+"/,'"C:\\Windows\\System32\\cmd.exe"');},'SessionStart'],
    ['URL 协议主机改变',(st)=>{const hook=locateHook(st,'Stop','http');hook.url=hook.url.replace('http://127.0.0.1','https://localhost');},'Stop'],
    ['URL 端口改变',(st)=>{const hook=locateHook(st,'MessageDisplay','http');hook.url=hook.url.replace(/:\d+\//,':28469/');},'MessageDisplay'],
    ['URL 路径事件不符',(st)=>{const hook=locateHook(st,'Stop','http');hook.url=hook.url.replace('/terminal-chat/Stop','/terminal-chat/Other');},'Stop']
  ];
  for(const [name,mutate,event]of cases)await t.test(name,async tt=>{
    const s=fixture(tt);writeSettings(s,true);s.globalHooks='remove';
    const settings=parsedSettings(s);mutate(settings);fs.writeFileSync(s.settings,JSON.stringify(settings));
    const before=fs.readFileSync(s.settings);let error;
    try{await m.preflight(s,options);}catch(e){error=e;}
    assert.ok(error,'preflight must reject a modified owned hook');
    assert.equal(error.code,'GLOBAL_HOOK_MODIFIED');
    assert.match(error.message,new RegExp(event),'rejection must name the event');
    assert.deepEqual(fs.readFileSync(s.settings),before,'settings must be untouched');
  });
  await t.test('与我方无关的 HTTP/command 处理器不报错、不被删除',async tt=>{
    const s=fixture(tt);writeSettings(s,true);s.globalHooks='remove';
    const settings=parsedSettings(s),port=JSON.parse(fs.readFileSync(s.oldRuntime,'utf8')).hookPort;
    settings.hooks.Stop[1].hooks.push({type:'http',url:'https://example.invalid/terminal-chat/other',timeout:3});
    settings.hooks.SessionStart[1].hooks.push({type:'command',command:'echo /terminal-chat/Foo',timeout:1});
    fs.writeFileSync(s.settings,JSON.stringify(settings));
    const pf=await m.preflight(s,options);assert.equal(pf.ok,true);
    const p=await m.preview(s,options);
    assert.equal(p.targets.globalHooks.entries.filter(x=>x.present).length,6);
    await m.apply(s,{...options,reviewHash:p.reviewHash});
    const after=parsedSettings(s);
    assert.ok(after.hooks.Stop.flatMap(g=>g.hooks).some(h=>h.url==='https://example.invalid/terminal-chat/other'));
    assert.ok(after.hooks.SessionStart.flatMap(g=>g.hooks).some(h=>h.command==='echo /terminal-chat/Foo'));
    assert.equal(countHandlers(after),26);
    assert.equal(after.hooks.SessionStart.flatMap(g=>g.hooks).filter(h=>h.command?.includes('--terminal-chat-owned-v1')).length,0);
    assert.equal(httpEvents.filter(e=>after.hooks[e]?.flatMap(g=>g.hooks).some(h=>h.url===`http://127.0.0.1:${port}/terminal-chat/${e}`)).length,0);
  });
});

test('返工 I2 remove 保留 BOM、CRLF、缩进和原有空组，只删 owned 节点',async t=>{
  const s=fixture(t);
  const settings=settingsFor(s,true);
  settings.hooks.SessionStart.push({matcher:'empty-original',hooks:[]});
  const text='\uFEFF'+JSON.stringify(settings,null,4).replace(/\n/g,'\r\n')+'\r\n';
  fs.writeFileSync(s.settings,Buffer.from(text,'utf8'));
  const original=fs.readFileSync(s.settings);
  const port=JSON.parse(fs.readFileSync(s.oldRuntime,'utf8')).hookPort;
  s.globalHooks='remove';
  await m.preflight(s,options);const p=await m.preview(s,options);await m.apply(s,{...options,reviewHash:p.reviewHash});
  const after=fs.readFileSync(s.settings);
  assert.equal(after[0],0xEF);assert.equal(after[1],0xBB);assert.equal(after[2],0xBF);
  const decoded=after.toString('utf8');
  assert.ok(!/(?<!\r)\n/.test(decoded),'no lone LF may be introduced');
  assert.deepEqual(after,expectedAfterRemoval(original,port),'only the owned hook/group/event bytes may change');
  const parsed=JSON.parse(decoded.replace(/^\uFEFF/,''));
  assert.equal(countHandlers(parsed),24);
  assert.ok(parsed.hooks.SessionStart.some(g=>g.matcher==='empty-original'&&g.hooks.length===0),'pre-existing empty group must survive');
  assert.equal(parsed.hooks.MessageDisplay,undefined);
});

test('返工 M1 CLI 边界拒绝提示写出命中的事件名',async t=>{
  const s=fixture(t);writeSettings(s,true);s.globalHooks='remove';
  const settings=parsedSettings(s);locateHook(settings,'SessionStart','command').timeout=2;fs.writeFileSync(s.settings,JSON.stringify(settings));
  const spec=path.join(s.rehearsalRoot,'spec.json'),names=path.join(s.rehearsalRoot,'names.json');
  fs.writeFileSync(spec,JSON.stringify(s));fs.writeFileSync(names,'[]');
  const tools=copyDeployWithRegistry(s.rehearsalRoot,reviewedHostOptions(s).registryDir);
  const run=spawnSync(process.execPath,[path.join(tools,'terminal-chat-deploy.mjs'),'preflight','--spec',spec,'--existing-server-names',names,'--rehearsal'],{encoding:'utf8',windowsHide:true});
  assert.equal(run.status,2);
  assert.match(run.stderr,/GLOBAL_HOOK_MODIFIED/);
  assert.match(run.stderr,/SessionStart/);
  assert.ok(!run.stderr.includes(s.install),'prompt must not echo the full install path');
});

test('返工 I4 基线→移除→再部署→回退一轮→回退两轮',async t=>{
  const s=fixture(t);const original=writeSettings(s,true);const oldRuntime=fs.readFileSync(s.oldRuntime);s.globalHooks='remove';
  await m.preflight(s,options);const p1=await m.preview(s,options);const apply1=await m.apply(s,{...options,reviewHash:p1.reviewHash});
  assert.equal(apply1.ok,true);
  const verify1=await m.verify(s,options);assert.equal(verify1.globalHooks.removed,6);
  const settingsAfterRemove=fs.readFileSync(s.settings),runtimeFile=path.join(s.registry,'terminal-chat-runtime.json');
  const runtimeAfterRemove=fs.readFileSync(runtimeFile),configAfterRemove=fs.readFileSync(s.config),manifestAfterRemove=fs.readFileSync(s.legacyManifest);
  assert.equal(fs.existsSync(s.oldRuntime),false);
  assert.equal(countHandlers(parsedSettings(s)),24);

  const s2={...s,backup:path.join(s.rehearsalRoot,'backup-2'),evidence:path.join(s.rehearsalRoot,'evidence-2')};
  fs.mkdirSync(s2.evidence,{recursive:true});
  const pf2=await m.preflight(s2,options);assert.equal(pf2.ok,true,'migrated redeploy preflight must pass');
  const p2=await m.preview(s2,options);
  assert.equal(p2.targets.globalHooks.state,'absent');
  assert.ok(p2.steps.includes('remove-global-hooks'));
  assert.ok(p2.targets.globalHooks.entries.every(x=>x.present===false&&x.sha256===null));
  const apply2=await m.apply(s2,{...options,reviewHash:p2.reviewHash});assert.equal(apply2.ok,true);
  assert.deepEqual(fs.readFileSync(s.settings),settingsAfterRemove,'redeploy must not touch removed settings');
  const verify2=await m.verify(s2,options);
  assert.equal(verify2.globalHooks.removed,0);
  assert.match(verify2.globalHooks.note,/本来就不存在/);
  assert.equal(verify2.globalHooks.hookPort,verify1.globalHooks.hookPort);

  const r2=await m.rollback(s2,options);await m.rollback(s2,{...options,apply:true,reviewHash:r2.reviewHash});
  assert.deepEqual(fs.readFileSync(s.settings),settingsAfterRemove,'rollback one round must keep hooks removed');
  assert.deepEqual(fs.readFileSync(runtimeFile),runtimeAfterRemove);
  assert.deepEqual(fs.readFileSync(s.config),configAfterRemove);
  assert.deepEqual(fs.readFileSync(s.legacyManifest),manifestAfterRemove);
  assert.equal(fs.existsSync(s.oldRuntime),false);

  const r1=await m.rollback(s,options);await m.rollback(s,{...options,apply:true,reviewHash:r1.reviewHash});
  assert.deepEqual(fs.readFileSync(s.settings),original,'rolling back across the removal round restores six hooks');
  assert.deepEqual(fs.readFileSync(s.oldRuntime),oldRuntime);
  assert.equal(countHandlers(parsedSettings(s)),30);
});
