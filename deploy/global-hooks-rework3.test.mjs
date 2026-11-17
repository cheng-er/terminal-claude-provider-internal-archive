import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fixture,options} from './test-support.mjs';
import * as deploy from './engine.mjs';

const commandEvents=['SessionStart','UserPromptSubmit','SessionEnd'];
const httpEvents=['MessageDisplay','Stop','StopFailure'];
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const crlfJson=value=>Buffer.from('\uFEFF'+JSON.stringify(value,null,2).replaceAll('\n','\r\n')+'\r\n');

function settingsFixture(t,{formatted=false}={}){
  const s=fixture(t);
  const settings=JSON.parse(fs.readFileSync(s.settings));
  const {hookPort}=JSON.parse(fs.readFileSync(s.oldRuntime));
  for(const event of httpEvents){
    settings.hooks[event]=[{hooks:[{
      type:'http',url:`http://127.0.0.1:${hookPort}/terminal-chat/${event}`,
      headers:{'X-Paseo-Terminal-Id':'$PASEO_TERMINAL_ID'},
      allowedEnvVars:['PASEO_TERMINAL_ID'],timeout:1
    }]}];
  }
  settings.hooks.SessionStart.push({matcher:'任意-scope',hooks:[{type:'command',command:'echo keep'}]});
  settings.theme='dark';
  s.globalHooks='remove';
  fs.writeFileSync(s.settings,formatted?crlfJson(settings):JSON.stringify(settings));
  return {s,settings,original:fs.readFileSync(s.settings)};
}

test('按部署原值匹配，URL 与 command 的字面变体只提示',async t=>{
  const cases=[
    ['附加查询参数','Stop','url',url=>url+'?review_fixture=user_override'],
    ['环回别名','Stop','url',url=>url.replace('127.0.0.1','localhost')],
    ['URL 协议大小写','Stop','url',url=>url.replace('http:','HTTP:')],
    ['URL 路径大小写','Stop','url',url=>url.replace('/Stop','/stop')],
    ['URL 尾斜杠','Stop','url',url=>url+'/'],
    ['command 路径大小写','SessionStart','command',command=>command.replace('register.mjs','REGISTER.mjs')],
    ['command 额外空格','SessionStart','command',command=>command.replace(' --runtime','  --runtime')]
  ];
  for(const [name,event,field,edit] of cases)await t.test(name,async tt=>{
    const {s,settings}=settingsFixture(tt);
    const hook=settings.hooks[event][0].hooks[0];
    hook[field]=edit(hook[field]);
    const input=Buffer.from(JSON.stringify(settings));
    fs.writeFileSync(s.settings,input);
    await assert.rejects(deploy.preflight(s,options),error=>
      error.code==='GLOBAL_HOOK_MODIFIED'&&error.next.includes(event)&&!error.next.includes(hook[field]));
    assert.deepEqual(fs.readFileSync(s.settings),input);
    assert.equal(fs.existsSync(s.backup),false);
  });
});

test('写前拒绝候选中任何保留字节的变化',async t=>{
  const {settings,original}=settingsFixture(t,{formatted:true});
  const entries=[...commandEvents,...httpEvents].map(event=>{
    const value=settings.hooks[event][0].hooks[0];
    return {event,type:value.type,value};
  });
  const plan={state:'present',entries};
  const result=deploy.stripOwnedGlobalHooks(original,plan);
  assert.equal(deploy.verifyRemovalCandidate(original,result,plan),true);
  const text=result.toString('utf8');
  const cases=[
    ['去 BOM',text.slice(1)],
    ['一个 CRLF 改成 LF',text.replace('\r\n','\n')],
    ['保留组 matcher 改用等价的转义',text.replace('任意-scope','任意\\u002dscope')]
  ];
  for(const [name,changed] of cases)await t.test(name,()=>{
    assert.notEqual(changed,text);
    assert.throws(()=>deploy.verifyRemovalCandidate(original,Buffer.from(changed),plan),
      {code:'SETTINGS_REMOVAL_MISMATCH'});
  });
});

test('回退预览明确提示，原样另存用户最新编辑后才写 settings',async t=>{
  const cases=[
    ['有效的 BOM+CRLF',after=>Buffer.from(after.replace('"dark"','"edited"')),'merge'],
    ['截断的 BOM+CRLF',after=>Buffer.from(after.replace('"dark"','"edited"').slice(0,-4)),'replace'],
    ['混合换行的有效 JSON',after=>Buffer.from(after.replace('"dark"','"edited"').replace('\r\n','\n')),'replace']
  ];
  for(const [name,edit,mode] of cases)await t.test(name,async tt=>{
    const {s,original}=settingsFixture(tt,{formatted:true});
    await deploy.preflight(s,options);
    const preview=await deploy.preview(s,options);
    await deploy.apply(s,{...options,reviewHash:preview.reviewHash,
      boundaries:{...options.boundaries,afterWrite:op=>{
        if(!['suspend-hooks','final-hooks'].includes(op.label))return;
        const {globalHooks:{deletions}}=JSON.parse(fs.readFileSync(path.join(s.evidence,'transaction.json')));
        assert.equal(deletions.originalSha256,sha(original));
        const stage=op.label==='suspend-hooks'?'suspend':'final';
        const kept=[];
        let offset=0;
        for(const [start,end] of deletions[stage]){
          assert.ok(start>=offset&&end>start&&end<=original.length);
          kept.push(original.subarray(offset,start));
          offset=end;
        }
        kept.push(original.subarray(offset));
        assert.deepEqual(fs.readFileSync(s.settings),Buffer.concat(kept));
      }}
    });
    const latest=edit(fs.readFileSync(s.settings,'utf8'));
    fs.writeFileSync(s.settings,latest);
    const rollbackPreview=await deploy.rollback(s,options);
    const backup=rollbackPreview.settingsBackup;
    assert.ok(backup,'preview must include a settings backup path');
    assert.equal(backup.mode,mode);
    assert.equal(backup.sha256,sha(latest));
    assert.match(backup.note,/settings\.json.*另存为/);
    assert.ok(backup.note.includes(backup.file));
    assert.equal(fs.existsSync(backup.file),false,'preview must remain read-only for settings and backups');
    assert.deepEqual(fs.readFileSync(s.settings),latest);
    const newer=Buffer.concat([latest,Buffer.from(' ')]);
    fs.writeFileSync(s.settings,newer);
    await assert.rejects(deploy.rollback(s,{...options,apply:true,reviewHash:rollbackPreview.reviewHash}),
      {code:'STALE_ROLLBACK_PREVIEW'});
    assert.equal(fs.existsSync(backup.file),false);
    assert.deepEqual(fs.readFileSync(s.settings),newer);
    fs.writeFileSync(s.settings,latest);
    let inventoryCalls=0;
    const result=await deploy.rollback(s,{...options,apply:true,reviewHash:rollbackPreview.reviewHash,
      boundaries:{...options.boundaries,inventory:()=>{
        if(++inventoryCalls===2){
          assert.deepEqual(fs.readFileSync(backup.file),latest);
          assert.deepEqual(fs.readFileSync(s.settings),latest);
        }
        return [];
      }}
    });
    assert.ok(inventoryCalls>=2);
    assert.equal(result.settingsBackup.file,backup.file);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.evidence,'rollback.json'))).settingsBackup,result.settingsBackup);
    assert.deepEqual(fs.readFileSync(backup.file),latest);
    const restored=fs.readFileSync(s.settings);
    if(mode==='replace')assert.deepEqual(restored,original);
    else{
      const text=restored.toString('utf8');
      assert.ok(text.startsWith('\uFEFF'));
      assert.match(text,/\r\n/);
      assert.doesNotMatch(text,/(?<!\r)\n/);
      const settings=JSON.parse(text.slice(1));
      assert.equal(settings.theme,'edited');
      assert.equal(settings.hooks.Stop[0].hooks[0].type,'http');
    }
  });
});
