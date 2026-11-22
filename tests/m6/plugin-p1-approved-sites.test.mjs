import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import test, {before, beforeEach, after} from 'node:test';
import {currentPhase,history,phases} from '../../deploy/plugin-p1/git-authority.mjs';

const repo=path.resolve(import.meta.dirname,'../..');
const baseline='f2f4dc84505376a8ec5d8b816db1a6182909a990';
const file='stage/terminal-chat/delivery.mjs';
const call=String.raw`this.write(this.terminalId,'\x1b')`;
const reason='KEY_INPUT_CAPABILITY';
const digest=value=>createHash('sha256').update(value).digest('hex');
const tokens=["this",".","write","(","this",".","terminalId",",",String.raw`'\x1b'`,")"];
const exact=parts=>digest(JSON.stringify(['A3',reason,parts]));
const site={rule:'A3',file,line:1,reason,fingerprint:exact(tokens),source:'夹具裁定'};
const original=execFileSync('git',['cat-file','blob',baseline+':'+file],{cwd:repo,encoding:'utf8'});
const needle='await '+call+';return true;';
assert.ok(original.includes(needle));
const changed=copies=>original.replace(needle,'void 0;'+('await '+call+';').repeat(copies)+'return true;');
const directory='deploy/plugin-p1';
let temp,checker,product,target,list,debts,run,main,implementations;
const save=(name,data)=>fs.writeFileSync(name,JSON.stringify(data));

before(async()=>{
  temp=fs.mkdtempSync(path.join(os.tmpdir(),'p1-sites-'));
  checker=path.join(temp,'checker');
  execFileSync('git',['clone','--quiet','--shared','--no-checkout',repo,checker],{windowsHide:true});
  fs.cpSync(path.join(repo,directory),path.join(checker,directory),{recursive:true});
  const entry=path.join(checker,'deploy/check-plugin-p1.mjs');
  fs.copyFileSync(path.join(repo,'deploy/check-plugin-p1.mjs'),entry);
  ({main}=await import(pathToFileURL(entry)));
  ({run}=await import(pathToFileURL(path.join(checker,directory,'check.mjs'))));
  ({implementations}=await import(pathToFileURL(path.join(checker,directory,'rules.mjs'))));
  product=path.join(temp,'product');
  target=path.join(product,file);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  list=path.join(checker,directory,'approved-sites.json');
  debts=path.join(checker,directory,'must-clear.json');
});
beforeEach(()=>{
  save(list,[]);
  fs.copyFileSync(path.join(repo,directory,'must-clear.json'),debts);
  fs.writeFileSync(target,changed(1));
});
after(()=>{if(temp)fs.rmSync(temp,{recursive:true,force:true});});

function scan(entries,options={}) {
  save(list,entries);
  const result=run(product,'A3',options);
  assert.deepEqual(result.authority.approvedSites,{
    file:directory+'/approved-sites.json',count:entries.length,sha256:digest(fs.readFileSync(list))
  });
  return result;
}
function check(entries,expected,copies=1) {
  fs.writeFileSync(target,changed(copies));
  const result=scan(entries);
  assert.deepEqual(result.findings.map(hit=>[hit.rule,hit.file,hit.reason]),Array.from({length:expected},()=>['A3',file,reason]));
  assert.equal(result.exit,expected?1:0);
  return result;
}
test('空清单仍报告基线旧调用所在的改动行',()=>check([],1));
test('命中四项且说明行号不同仍通过',()=>check([site],0));
test('指纹不同仍报告',()=>check([{...site,fingerprint:'a'.repeat(64)}],1));
test('同一行两个相同节点只放过默认的一次',()=>check([site],1,2));
test('occurrences 为二时放过两次',()=>check([{...site,occurrences:2}],0,2));
test('零次使用提示登记量和用量，基线先于清单匹配',()=>{
  fs.writeFileSync(target,original);
  const result=scan([site]);
  assert.equal(result.exit,0);
  assert.deepEqual(result.notices.filter(n=>n.action==='REMOVE_APPROVED_SITE'),[{action:'REMOVE_APPROVED_SITE',...site,occurrences:1,used:0}]);
});
test('历史模式在缺失和损坏清单时返回完全相同的结果',()=>{
  const historical=()=>run(product,'A3',{historical:true});
  const expected=historical();
  assert.ok(expected.findings.some(hit=>hit.reason===reason));
  assert.equal(expected.exit,1);
  fs.unlinkSync(list);
  assert.deepEqual(historical(),expected);
  fs.writeFileSync(list,'{');
  assert.deepEqual(historical(),expected);
  assert.equal(Object.hasOwn(expected.authority,'approvedSites'),false);
});

for(const deadline of ['T3','T5'])test('同一命中同时登记债务和裁定 — '+deadline,()=>{
  const entries=[...JSON.parse(fs.readFileSync(debts)),{...site,deadline,fingerprint:digest(JSON.stringify([reason,call]))}];
  const phase=currentPhase(checker,history(checker));
  const options={entries,phase};
  assert.equal(check([site],0).exit,0);
  const expected=scan([],options);
  assert.equal(expected.exit,1);
  const lines=original.split('\n').flatMap((line,index)=>line.includes(call)?[index+1]:[]);
  assert.equal(lines.length,2);
  const due=phases.indexOf(phase)>=phases.indexOf(deadline);
  assert.deepEqual(expected.findings.map(hit=>[hit.line,hit.reason,hit.deadline]),(due?lines:lines.slice(-1)).map(line=>[line,reason,due?deadline:undefined]));
  const result=scan([site],options);
  assert.deepEqual(result.findings,expected.findings);
  assert.equal(result.exit,1);
  assert.deepEqual(result.notices.filter(n=>n.action==='REMOVE_APPROVED_SITE'),[{action:'REMOVE_APPROVED_SITE',...site,occurrences:1,used:0}]);
});

const chain=String.raw`a.b().write('\x1b')`;
const chainSite={...site,fingerprint:exact(['a','.','b','(',')','.','write','(',String.raw`'\x1b'`,')'])};
for(const [name,expression,allowed] of [
  ['参数不同',String.raw`a.b().write('\r')`,false],
  ['方法不同',String.raw`a.b().sendKeys('\x1b')`,false],
  ['接收者不同',String.raw`a.c().write('\x1b')`,false],
  ['仅含额外空白和注释',String.raw`a . b() /* fixture */ .write( '\x1b' )`,true]
])test('链式调用 — '+name,()=>{
  const writeCall=value=>fs.writeFileSync(target,original.replace(needle,'void 0;await '+value+';return true;'));
  writeCall(chain);
  assert.equal(scan([chainSite]).exit,0);
  writeCall(expression);
  const before=scan([]);
  assert.equal(before.exit,1);
  assert.deepEqual(before.findings.map(hit=>hit.reason),[reason]);
  const after=scan([chainSite]);
  assert.deepEqual(after.findings,allowed?[]:before.findings);
  assert.equal(after.exit,allowed?0:1);
});

test('uncertain 路径保留退出 2，即使规则给出可登记的原因',t=>{
  assert.equal(check([site],0).exit,0);
  const originalRule=implementations.A3;
  t.mock.method(implementations,'A3',context=>originalRule({...context,issue:context.uncertain}));
  const before=scan([]),after=scan([site]);
  assert.equal(before.exit,2);
  assert.deepEqual(before.findings.map(hit=>hit.reason),[reason]);
  assert.deepEqual(after.findings,before.findings);
  assert.equal(after.exit,2);
});

test('部分使用提示登记量和用量且不阻断',()=>{
  const entry={...site,occurrences:2};
  const result=check([entry],0);
  assert.deepEqual(result.notices.filter(n=>n.action==='REMOVE_APPROVED_SITE'),[{action:'REMOVE_APPROVED_SITE',...entry,used:1}]);
  assert.deepEqual(check([entry],0,2).notices.filter(n=>n.action==='REMOVE_APPROVED_SITE'),[]);
});
test('历史检查保留原始命中和提示',()=>{
  const historical={historical:true};
  const before=run(product,'A3',historical);
  save(list,[site]);
  const after=run(product,'A3',historical);
  assert.ok(before.findings.some(hit=>hit.reason===reason));
  assert.deepEqual(after.findings,before.findings);
  assert.deepEqual(after.notices,before.notices);
  assert.equal(after.exit,before.exit);
});
test('到期债务仍报告，同文件另一指纹的裁定仍有效',()=>{
  const other=call.replace('terminalId','otherId');
  const debt={...site,deadline:'T3',fingerprint:digest(JSON.stringify([reason,call]))};
  save(debts,[...JSON.parse(fs.readFileSync(debts)),debt]);
  fs.writeFileSync(target,changed(1).replace(needle,'await '+other+';'+needle));
  const result=scan([{...site,fingerprint:exact(tokens.map(token=>token==='terminalId'?'otherId':token))}]);
  const dueLines=original.split('\n').flatMap((line,index)=>line.includes(call)?[index+1]:[]);
  assert.equal(dueLines.length,2);
  assert.deepEqual(result.findings.map(hit=>[hit.line,hit.reason,hit.deadline]),dueLines.map(line=>[line,reason,'T3']));
  assert.equal(result.exit,1);
});
test('权威输出列出清单的实际字节摘要及条数',async t=>{
  save(list,[site]);
  const output=t.mock.method(console,'log',()=>{});
  assert.equal(await main(['--root',product,'--rule','A3']),0);
  assert.deepEqual(JSON.parse(output.mock.calls[0].arguments[0]).authority.approvedSites,{
    file:directory+'/approved-sites.json',count:1,sha256:digest(fs.readFileSync(list))
  });
});

const invalid=[
  ['非数组',{}],['空条目',[null]],['越界路径',[{...site,file:'stage/terminal-chat/../delivery.mjs'}]],
  ['绝对路径',[{...site,file:'/deploy/file'}]],['空路径段',[{...site,file:'deploy//file'}]],
  ['非十六进制指纹',[{...site,fingerprint:'x'.repeat(64)}]],['指纹长度',[{...site,fingerprint:'abc'}]],
  ['空依据',[{...site,source:'  '}]],['空原因',[{...site,reason:''}]],['无效行号',[{...site,line:0}]],
  ['四项重复',[site,{...site,line:517,source:'另一裁定'}]],
  ...[0,-1,1.5,'2',null,Number.MAX_SAFE_INTEGER+1].map(occurrences=>['次数 '+JSON.stringify(occurrences),[{...site,occurrences}]]),
  ...['A1','S1','S2','S3','S5','UNCLASSIFIED_MODULE','IMPLICIT_ANY','unknown'].map(rule=>[rule,[{...site,rule}]]),
  ...['REQUIRED_VERSION_CONTRACT','REQUIRED_OUTLET_CONTRACT'].map(reason=>[reason,[{...site,reason}]]),
  ...['UNKNOWN_HOOK_BIND_ADDRESS','UNKNOWN_HOST_OPEN_FLAGS','UNKNOWN_FUTURE','MISSING_SDK_LOADER'].map(reason=>[reason,[{...site,reason}]]),
  ['与 must-clear 重合',[site]]
];
for(const [name,entries] of invalid)test('输入错误退出 2 — '+name,async t=>{
  if(name==='与 must-clear 重合')save(debts,[...JSON.parse(fs.readFileSync(debts)),{...site,deadline:'T3'}]);
  save(list,entries);
  t.mock.method(console,'log',()=>{});
  t.mock.method(console,'error',()=>{});
  assert.equal(await main(['--root',product,'--rule','A3']),2);
});
