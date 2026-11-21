import './test-support.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fixture,options} from './test-support.mjs';
import * as m from './engine.mjs';

const commandEvents=['SessionStart','UserPromptSubmit','SessionEnd'];
const httpEvents=['MessageDisplay','Stop','StopFailure'];
const ownedCommand=s=>`"${process.execPath}" "${path.join(s.install,'hook/register.mjs')}" --runtime "${s.oldRuntime}" --terminal-chat-owned-v1`;
const httpHook=(port,event)=>({type:'http',url:`http://127.0.0.1:${port}/terminal-chat/${event}`,headers:{'X-Paseo-Terminal-Id':'$PASEO_TERMINAL_ID'},allowedEnvVars:['PASEO_TERMINAL_ID'],timeout:1});
const isOwned=(event,hook,port)=>commandEvents.includes(event)?hook?.type==='command'&&typeof hook.command==='string'&&hook.command.endsWith('--terminal-chat-owned-v1'):httpEvents.includes(event)?hook?.type==='http'&&hook.url===`http://127.0.0.1:${port}/terminal-chat/${event}`:false;

function layoutSettings(s,layout){
  const port=JSON.parse(fs.readFileSync(s.oldRuntime,'utf8')).hookPort;
  const command={type:'command',command:ownedCommand(s),timeout:1};
  const http=event=>httpHook(port,event);
  const notification=[{matcher:'permission_prompt',hooks:[{type:'command',command:'echo notify',timeout:1}]}];
  const target={
    SessionStart:[{hooks:[command]}],
    UserPromptSubmit:[{hooks:[command]}],
    SessionEnd:[{hooks:[command]}],
    MessageDisplay:[{hooks:[http('MessageDisplay')]}],
    Stop:[{hooks:[http('Stop')]}],
    StopFailure:[{hooks:[http('StopFailure')]}]
  };
  let hooks;
  if(layout==='adjacent-final')hooks={Notification:notification,...target};
  else if(layout==='adjacent-first')hooks={...target,Notification:notification};
  else if(layout==='all-consecutive')hooks={...target};
  else if(layout==='interleaved')hooks={
    SessionStart:[{hooks:[command]},{matcher:'mixed',hooks:[{type:'command',command:'echo between',timeout:1}]}],
    Notification:notification,
    UserPromptSubmit:[{hooks:[{type:'command',command:'echo before',timeout:1}]},{hooks:[command]}],
    SessionEnd:[{hooks:[command]},{hooks:[{type:'command',command:'echo after',timeout:1}]}],
    MessageDisplay:[{hooks:[http('MessageDisplay')]},{hooks:[{type:'command',command:'echo md-other',timeout:1}]}],
    Stop:[{hooks:[{type:'command',command:'echo stop-other',timeout:1}]},{hooks:[http('Stop')]}],
    StopFailure:[{hooks:[{type:'command',command:'echo sf-other',timeout:1}]},{hooks:[http('StopFailure')]}]
  };
  else throw Error('unknown layout '+layout);
  return {env:{KEEP:'settings-secret-sentinel'},model:'claude-opus-5-5',hooks,subagentPromptCacheTtl:1,theme:'dark',untouched:{keep:true}};
}
function writeLayout(s,layout,{formatted=false,settings}={}){
  const value=settings??layoutSettings(s,layout);
  if(formatted)fs.writeFileSync(s.settings,Buffer.from('\uFEFF'+JSON.stringify(value,null,2).replace(/\n/g,'\r\n')+'\r\n','utf8'));
  else fs.writeFileSync(s.settings,JSON.stringify(value));
  return fs.readFileSync(s.settings);
}
function removeOwned(settings,port){
  const out=structuredClone(settings);
  for(const event of [...commandEvents,...httpEvents]){
    const groups=out.hooks?.[event];if(!groups)continue;
    const kept=[];
    for(const group of groups){
      const rows=group.hooks.filter(hook=>!isOwned(event,hook,port));
      if(rows.length>0||group.hooks.length===0)kept.push({...group,hooks:rows});
    }
    if(kept.length)out.hooks[event]=kept;else delete out.hooks[event];
  }
  if(Object.keys(out.hooks).length===0)delete out.hooks;
  return out;
}
function countHandlers(settings){let total=0;for(const groups of Object.values(settings.hooks??{}))for(const group of groups)total+=group.hooks.length;return total;}
function spans(text){
  let i=text.charCodeAt(0)===0xFEFF?1:0;
  const ws=()=>{while(i<text.length&&/\s/.test(text[i]))i++;};
  const str=()=>{const start=i;i++;while(i<text.length){const c=text[i];if(c==='\\'){i+=2;continue;}i++;if(c==='"')break;}return text.slice(start,i);};
  function value(){
    ws();const start=i;
    if(text[i]==='{'){i++;const members=[];ws();if(text[i]!=='}')for(;;){ws();const keyStart=i;const key=JSON.parse(str());ws();i++;const v=value();members.push({key,keyStart,end:v.end,value:v});ws();if(text[i]!==',')break;i++;}ws();i++;return {kind:'object',start,end:i,members};}
    if(text[i]==='['){i++;const elements=[];ws();if(text[i]!==']')for(;;){const v=value();elements.push({start:v.start,end:v.end,value:v});ws();if(text[i]!==',')break;i++;}ws();i++;return {kind:'array',start,end:i,elements};}
    if(text[i]==='"'){str();return {kind:'scalar',start,end:i};}
    const match=/^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?|true|false|null)/.exec(text.slice(i));assert.ok(match,'invalid json');i+=match[0].length;return {kind:'scalar',start,end:i};
  }
  const root=value();ws();assert.equal(i,text.length,'json spans must cover the whole text');return root;
}
function runRanges(items,indices,node){
  const sorted=[...indices].sort((a,b)=>a-b);
  if(!sorted.length)return [];
  if(sorted.length===items.length)return [[node.start+1,node.end-1]];
  const begin=index=>items[index].keyStart??items[index].start;
  const ranges=[];let first=sorted[0],last=sorted[0];
  const flush=()=>{ranges.push(first===0?[begin(0),begin(last+1)]:[items[first-1].end,items[last].end]);};
  for(let index=1;index<sorted.length;index++){
    if(sorted[index]===last+1){last=sorted[index];continue;}
    flush();first=last=sorted[index];
  }
  flush();return ranges;
}
function expectedBytes(buffer,port){
  const text=buffer.toString('utf8'),root=spans(text),hooksIndex=root.members.findIndex(member=>member.key==='hooks'),hooksNode=root.members[hooksIndex].value;
  const ranges=[],eventDeletes=[];
  hooksNode.members.forEach((eventMember,eventIndex)=>{
    const event=eventMember.key,groups=eventMember.value,groupDeletes=[];
    groups.elements.forEach((groupElement,groupIndex)=>{
      const hookMember=groupElement.value.members.find(member=>member.key==='hooks'),hooks=hookMember.value.elements,owned=[];
      hooks.forEach((hookElement,hookIndex)=>{const value=JSON.parse(text.slice(hookElement.start,hookElement.end));if(isOwned(event,value,port))owned.push(hookIndex);});
      if(owned.length&&owned.length===hooks.length)groupDeletes.push(groupIndex);
      else ranges.push(...runRanges(hooks,owned,hookMember.value));
    });
    if(groupDeletes.length&&groupDeletes.length===groups.elements.length)eventDeletes.push(eventIndex);
    else ranges.push(...runRanges(groups.elements,groupDeletes,groups));
  });
  if(eventDeletes.length&&eventDeletes.length===hooksNode.members.length)ranges.push(...runRanges(root.members,[hooksIndex],root));
  else if(eventDeletes.length)ranges.push(...runRanges(hooksNode.members,eventDeletes,hooksNode));
  const ordered=[...ranges].sort((a,b)=>a[0]-b[0]);
  for(let index=1;index<ordered.length;index++)assert.ok(ordered[index][0]>=ordered[index-1][1],'delete ranges must not overlap');
  let out=text;
  for(const [start,end]of [...ordered].reverse())out=out.slice(0,start)+out.slice(end);
  return Buffer.from(out,'utf8');
}

test('返工2 C1 相邻、末尾、首位、全部连续、交错和 BOM/CRLF 组合都写出有效 JSON',async t=>{
  const cases=[
    ['adjacent-final',false,'相邻末尾事件'],
    ['adjacent-final',true,'相邻末尾事件 + BOM/CRLF'],
    ['adjacent-first',false,'相邻首位事件'],
    ['all-consecutive',false,'全部 6 个连续'],
    ['all-consecutive',true,'全部 6 个连续 + BOM/CRLF'],
    ['interleaved',false,'与非目标组交错']
  ];
  for(const [layout,formatted,label]of cases)await t.test(label,async tt=>{
    const s=fixture(tt),input=layoutSettings(s,layout),original=writeLayout(s,layout,{formatted,settings:input}),port=JSON.parse(fs.readFileSync(s.oldRuntime,'utf8')).hookPort;
    s.globalHooks='remove';
    await m.preflight(s,options);
    const preview=await m.preview(s,options);
    assert.equal(preview.targets.globalHooks.entries.filter(entry=>entry.present).length,6);
    const applied=await m.apply(s,{...options,reviewHash:preview.reviewHash});
    assert.equal(applied.ok,true);
    const after=fs.readFileSync(s.settings);
    const parsed=JSON.parse(after.toString('utf8').replace(/^\uFEFF/,''));
    assert.deepEqual(parsed,removeOwned(input,port),'only the six owned handlers may be removed');
    assert.deepEqual(after,expectedBytes(original,port),'non-target bytes must stay identical');
    assert.equal(countHandlers(parsed),countHandlers(input)-6);
    if(formatted){
      assert.equal(after[0],0xEF);assert.equal(after[1],0xBB);assert.equal(after[2],0xBF);
      assert.ok(!/(?<!\r)\n/.test(after.toString('utf8')),'no lone LF may be introduced');
    }
    const verified=await m.verify(s,options);
    assert.equal(verified.globalHooks.removed,6);
    const rollback=await m.rollback(s,options);
    await m.rollback(s,{...options,apply:true,reviewHash:rollback.reviewHash});
    assert.deepEqual(fs.readFileSync(s.settings),original,'rollback must restore the input bytes');
  });
});

test('返工2 C1 写入前校验拒绝无法解析或非目标节点被改的候选内容',async t=>{
  const s=fixture(t),original=writeLayout(s,'interleaved'),port=JSON.parse(fs.readFileSync(s.oldRuntime,'utf8')).hookPort;
  const settings=layoutSettings(s,'interleaved'),entries=[];
  for(const event of [...commandEvents,...httpEvents]){
    const hook=settings.hooks[event].flatMap(group=>group.hooks).find(candidate=>isOwned(event,candidate,port));
    entries.push({event,type:commandEvents.includes(event)?'command':'http',value:hook});
  }
  const plan={state:'present',entries};
  const stripped=m.stripOwnedGlobalHooks(original,plan);
  assert.equal(m.verifyRemovalCandidate(original,stripped,plan),true);
  const text=stripped.toString('utf8');
  const alteredHandler=Buffer.from(text.replace('echo notify','echo notify-edited'));
  assert.throws(()=>m.verifyRemovalCandidate(original,alteredHandler,plan),{code:'SETTINGS_REMOVAL_MISMATCH'});
  const alteredField=Buffer.from(text.replace('"theme": "dark"','"theme": "light"').replace('"theme":"dark"','"theme":"light"'));
  assert.throws(()=>m.verifyRemovalCandidate(original,alteredField,plan),{code:'SETTINGS_REMOVAL_MISMATCH'});
  const broken=Buffer.from(text.slice(0,text.length-1));
  assert.throws(()=>m.verifyRemovalCandidate(original,broken,plan),{code:'SETTINGS_REMOVAL_INVALID'});
});

test('返工2 C1 settings 已被写坏时 rollback 仍按 journal 原字节还原',async t=>{
  const s=fixture(t),original=writeLayout(s,'adjacent-final',{formatted:true});
  s.globalHooks='remove';
  await m.preflight(s,options);const preview=await m.preview(s,options);await m.apply(s,{...options,reviewHash:preview.reviewHash});
  fs.writeFileSync(s.settings,Buffer.from('{"hooks":{,','utf8'));
  await assert.rejects(m.verify(s,options),{code:'VERIFY_FILE_CHANGED'});
  const rollback=await m.rollback(s,options);
  await m.rollback(s,{...options,apply:true,reviewHash:rollback.reviewHash});
  assert.deepEqual(fs.readFileSync(s.settings),original,'rollback must restore journal bytes even when the current file is invalid');
});

test('返工2 I1 同路径或同环回端口的第三方 HTTP 处理器保留，改过的我方 URL 仍提示',async t=>{
  await t.test('第三方同路径 https://example.invalid/terminal-chat/Stop',async tt=>{
    const s=fixture(tt),port=JSON.parse(fs.readFileSync(s.oldRuntime,'utf8')).hookPort;
    writeLayout(s,'interleaved');
    const settings=layoutSettings(s,'interleaved');
    const group=settings.hooks.Stop.find(entry=>entry.hooks.some(hook=>isOwned('Stop',hook,port)));
    group.hooks.push({type:'http',url:'https://example.invalid/terminal-chat/Stop',headers:{'X-Third-Party':'1'},timeout:3});
    fs.writeFileSync(s.settings,JSON.stringify(settings));s.globalHooks='remove';
    const preflight=await m.preflight(s,options);assert.equal(preflight.ok,true);
    const preview=await m.preview(s,options);assert.equal(preview.targets.globalHooks.entries.filter(entry=>entry.present).length,6);
    await m.apply(s,{...options,reviewHash:preview.reviewHash});
    const after=JSON.parse(fs.readFileSync(s.settings,'utf8'));
    assert.ok(after.hooks.Stop.flatMap(entry=>entry.hooks).some(hook=>hook.url==='https://example.invalid/terminal-chat/Stop'),'third-party handler must survive');
    assert.equal(after.hooks.Stop.flatMap(entry=>entry.hooks).filter(hook=>isOwned('Stop',hook,port)).length,0);
  });
  await t.test('第三方同环回端口 http://127.0.0.1:28468/unrelated/stop',async tt=>{
    const s=fixture(tt),port=JSON.parse(fs.readFileSync(s.oldRuntime,'utf8')).hookPort;
    writeLayout(s,'interleaved');
    const settings=layoutSettings(s,'interleaved');
    const group=settings.hooks.Stop.find(entry=>entry.hooks.some(hook=>isOwned('Stop',hook,port)));
    group.hooks.push({type:'http',url:`http://127.0.0.1:${port}/unrelated/stop`,timeout:3});
    fs.writeFileSync(s.settings,JSON.stringify(settings));s.globalHooks='remove';
    const preflight=await m.preflight(s,options);assert.equal(preflight.ok,true);
    const preview=await m.preview(s,options);
    await m.apply(s,{...options,reviewHash:preview.reviewHash});
    const after=JSON.parse(fs.readFileSync(s.settings,'utf8'));
    assert.ok(after.hooks.Stop.flatMap(entry=>entry.hooks).some(hook=>hook.url===`http://127.0.0.1:${port}/unrelated/stop`),'third-party handler must survive');
  });
  await t.test('改协议与主机的我方 URL 仍报 GLOBAL_HOOK_MODIFIED 并写出事件',async tt=>{
    const s=fixture(tt),port=JSON.parse(fs.readFileSync(s.oldRuntime,'utf8')).hookPort;
    writeLayout(s,'interleaved');
    const settings=layoutSettings(s,'interleaved');
    const hook=settings.hooks.Stop.flatMap(entry=>entry.hooks).find(candidate=>isOwned('Stop',candidate,port));
    hook.url=`https://localhost:${port}/terminal-chat/Stop`;
    fs.writeFileSync(s.settings,JSON.stringify(settings));s.globalHooks='remove';
    await assert.rejects(m.preflight(s,options),error=>error.code==='GLOBAL_HOOK_MODIFIED'&&/Stop/.test(error.message));
  });
  await t.test('改端口的我方 URL 仍报 GLOBAL_HOOK_MODIFIED',async tt=>{
    const s=fixture(tt),port=JSON.parse(fs.readFileSync(s.oldRuntime,'utf8')).hookPort;
    writeLayout(s,'interleaved');
    const settings=layoutSettings(s,'interleaved');
    const hook=settings.hooks.MessageDisplay.flatMap(entry=>entry.hooks).find(candidate=>isOwned('MessageDisplay',candidate,port));
    hook.url=`http://127.0.0.1:${port+1}/terminal-chat/MessageDisplay`;
    fs.writeFileSync(s.settings,JSON.stringify(settings));s.globalHooks='remove';
    await assert.rejects(m.preflight(s,options),error=>error.code==='GLOBAL_HOOK_MODIFIED'&&/MessageDisplay/.test(error.message));
  });
});

test('rollback retries the one registered settings backup after interruption',async t=>{
  const s=fixture(t);
  writeLayout(s,'interleaved');
  s.globalHooks='remove';
  await m.preflight(s,options);
  const preview=await m.preview(s,options);
  await m.apply(s,{...options,reviewHash:preview.reviewHash});
  const undo=await m.rollback(s,options),file=undo.settingsBackup.file;
  const expected=fs.readFileSync(s.settings),txFile=path.join(s.evidence,'transaction.json');
  const rows=()=>JSON.parse(fs.readFileSync(txFile)).rollbackSettingsBackups;
  const rename=fs.renameSync;
  const cut=t.mock.method(fs,'renameSync',(from,to)=>{
    rename(from,to);
    if(to===txFile&&rows()?.length){
      assert.equal(fs.existsSync(file),false);
      throw Error('GT_BACKUP_REGISTERED');
    }
  });
  await assert.rejects(m.rollback(s,{...options,apply:true,reviewHash:undo.reviewHash}),/GT_BACKUP_REGISTERED/);
  cut.mock.restore();
  assert.equal(rows().length,1);
  const retry=await m.rollback(s,options);
  assert.deepEqual(retry.settingsBackup,undo.settingsBackup);
  await m.rollback(s,{...options,apply:true,reviewHash:retry.reviewHash});
  assert.deepEqual(fs.readdirSync(s.backup).filter(f=>f.startsWith('settings-before-rollback-')),[path.basename(file)]);
  assert.deepEqual(fs.readFileSync(file),expected);
  assert.deepEqual(rows().map(row=>[row.file,row.sha256]),[[file,undo.settingsBackup.sha256]]);
});
