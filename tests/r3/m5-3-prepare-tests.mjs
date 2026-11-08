import fs from 'node:fs';import path from 'node:path';
const root=import.meta.dirname,dir=root+'/stage3a';
fs.cpSync(root+'/../../stage3a/fixtures',dir+'/fixtures',{recursive:true});
for(const name of fs.readdirSync(dir).filter(n=>n.endsWith('.mjs'))){let s=fs.readFileSync(dir+'/'+name,'utf8');s=s.replaceAll("from '../","from '../../../stage/terminal-chat/").replaceAll("new URL('../fixtures/","new URL('./fixtures/");fs.writeFileSync(dir+'/'+name,s);}
const edit=(f,fn)=>fs.writeFileSync(root+'/'+f,fn(fs.readFileSync(root+'/'+f,'utf8')));
edit('stage3a/question.test.mjs',s=>s.replace('immediately returns empty and exact terminal notice','immediately denies and asks Claude to use prose').replace("assert.equal(done.body, ''); assert.equal(done.statusText, '这个问题请到终端回答，可用 /show-terminal 查看');","assert.equal(done.body.hookSpecificOutput.permissionDecision,'deny'); assert.equal(done.statusText,'Claude 的提问含多选或自由填写，已请它改在正文里问。');").replace("const r = make(environment(), questionHook([question(), question()])); assert.equal((await r.result).body, '');","const r = make(environment(), questionHook([question(), question()])); assert.equal((await r.result).body.hookSpecificOutput.permissionDecision,'deny');"));
edit('stage3a/usage.test.mjs',s=>s.replaceAll('u.used, 32','u.used, 131').replaceAll('m.observe(r).used, 32','m.observe(r).used, 131').replace('excludes output','includes output').replace("assert.equal(n.observe(r), null);","assert.equal(n.observe(r).used,10);").replace('assert.equal(m.observe(r).used, 0);','assert.equal(m.observe(r), null);'));
edit('stage3a/transcript-extras.test.mjs',s=>s.replace('u.input_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens','u.input_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens + u.output_tokens'));
edit('stage3a/vendor.test.mjs',s=>s.replace("new URL('../vendor/'","new URL('../../../stage/terminal-chat/vendor/'").replace("assert.deepEqual(manifest.entries, ['task-state.js']);","assert.ok(manifest.pureRules.entries.includes('task-state.mjs'));").replaceAll("'task-state.js'","'task-state.mjs'"));
// stage3a keeps only usage updated; imports explicitly reference the integrated
// vendor so no second unmanaged vendor copy is created.
const usage=fs.readFileSync(root+'/../../stage/terminal-chat/usage.mjs','utf8').replaceAll("'./vendor/","'../stage/terminal-chat/vendor/");fs.writeFileSync(root+'/../../stage3a/usage.mjs',usage);
for(const name of ['sol-rework.test.mjs','rv-e2e.mjs'])edit(name,s=>s.replaceAll('下次启动生效','下一条消息生效'));
edit('hotfix-lazy.test.mjs',s=>s.replaceAll("await assert.rejects(q.step(),{code:'ENOENT'});","await q.step();assert.match(q.state.entries.find(x=>x.state==='queued').reason,/会话记录尚未出现/);"));
