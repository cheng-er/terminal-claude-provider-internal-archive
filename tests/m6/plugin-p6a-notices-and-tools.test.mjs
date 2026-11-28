import test from 'node:test';
import assert from 'node:assert/strict';
import {noticeTransformer, noticeUpdate} from '../../stage/terminal-chat/server/notice-transformer.mjs';
import {buildToolDetail, toolDetailTransformer} from '../../stage/terminal-chat/server/tool-detail-transformer.mjs';
import {ApprovalCards} from '../../stage/terminal-chat/server/approval.mjs';
import {Activity} from '../../stage/terminal-chat/activity.mjs';

test('each notice level emits a separate Paseo timeline item', () => {
  const {notification} = noticeTransformer();
  for (const level of ['info', 'warning', 'error']) {
    const frame = noticeUpdate(level, '请检查终端。', 'PRIVATE_CODE', 'stable-' + level);
    const {id, message} = frame.params;
    assert.deepEqual(notification(frame), {type:'timeline', item:{type:'notification', id, level, message}});
  }
  for (const frame of [null, {}, {id:'x', level:'bad', message:'text'}, {id:' ', level:'info', message:'text'},
    {id:'x', level:'error', message:42}]) {
    assert.equal(notification({method:'_terminal_chat/notice', params:frame}), null);
  }
});

const cases = [
  ['Read', {file_path:'demo.mjs', offset:5, limit:10}, null, {type:'read', filePath:'demo.mjs', offset:5, limit:10}],
  ['Edit', {file_path:'demo.mjs', old_string:'before', new_string:'after'}, null,
    {type:'edit', filePath:'demo.mjs', oldString:'before', newString:'after'}],
  ['Write', {file_path:'demo.mjs', content:''}, null, {type:'write', filePath:'demo.mjs', content:''}],
  ['MultiEdit', {file_path:'demo.mjs', edits:[{old_string:'a',new_string:'b'},{old_string:'c',new_string:'d'}]}, null,
    {type:'edit', filePath:'demo.mjs', oldString:'a\nc', newString:'b\nd'}],
  ['Bash', {command:'echo hello', cwd:'project'}, {stdout:'hello', exit_code:0},
    {type:'shell', command:'echo hello', cwd:'project', output:'hello', exitCode:0}],
  ['Grep', {pattern:'hello', output_mode:'count', path:'project'}, {numMatches:2},
    {type:'search', toolName:'grep', query:'hello', mode:'count', numMatches:2}],
  ['Glob', {pattern:'*.mjs'}, {filePaths:['demo.mjs']}, {type:'search', toolName:'glob', query:'*.mjs', filePaths:['demo.mjs']}],
  ['WebFetch', {url:'https://example.invalid', prompt:'Read page'}, {result:'page'},
    {type:'fetch', url:'https://example.invalid', prompt:'Read page', result:'page'}],
  ['WebSearch', {query:'example'}, {results:[{title:'Example',url:'https://example.invalid'}]},
    {type:'search', toolName:'web_search', query:'example', webResults:[{title:'Example',url:'https://example.invalid'}]}],
  ['ExitPlanMode', {plan:'Review changes'}, null, {type:'plan', text:'Review changes'}],
];

for (const [name, input, output, detail] of cases) {
  test(`${name} yields native tool details`, () => {
    const locations = [input.file_path ?? input.path].filter(Boolean);
    assert.deepEqual(buildToolDetail(name, input, output), {detail, locations});
    const snapshot = {name, input, output, locations:['existing']};
    assert.deepEqual(toolDetailTransformer().toolCall(snapshot), {...snapshot, detail, locations:['existing', ...locations]});
  });
}

test('approval cards reuse edit and shell details', () => {
  const events = [];
  const cards = new ApprovalCards('boundary', event => events.push(event));
  cards.open('native', () => {});
  cards.receive('_terminal_chat/permission_bind', {sessionId:'native', runId:'run'});
  for (const [requestId, title, rawInput] of [['one','Edit',{file_path:'demo.mjs',old_string:'a',new_string:'b'}],
    ['two','Bash',{command:'echo hello'}]]) {
    cards.receive('_terminal_chat/permission_requested', {sessionId:'native',runId:'run',requestId,questionIndex:0,
      toolCall:{title,rawInput},options:[{optionId:'allow',name:'Allow',kind:'allow_once'}]});
  }
  assert.deepEqual(events.map(event=>event.request.detail), [
    {type:'edit',filePath:'demo.mjs',oldString:'a',newString:'b'}, {type:'shell',command:'echo hello'},
  ]);
});

test('exit labels distinguish host loss, process exit, and explicit close', () => {
  const notices=[];
  for (const kind of ['worker_lost','process_exited','user_closed']) {
    const activity=new Activity({emit:notice=>notices.push(notice.params)});
    activity.terminalEnded({kind});
    activity.terminalEnded({kind});
  }
  assert.deepEqual(notices.map(({level,code})=>[level,code]), [
    ['error','worker_lost'],['error','process_exited'],['info','user_closed'],
  ]);
  assert.equal(new Set(notices.map(({message})=>message)).size,3);
});
