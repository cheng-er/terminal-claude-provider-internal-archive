import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const filename = path.resolve('stage/terminal-chat/bridge.mjs');
const source = fs.readFileSync(filename, 'utf8').replaceAll('\r\n','\n');
const from = source.indexOf('function cursorSnapshot(');
const to = source.indexOf(' const formal=process.env.TERMINAL_CHAT_FORMAL_PROVIDER', from);
assert.ok(from >= 0 && to > from);
const code = source.slice(source.indexOf('function registrationSessions('),to) + '\n}\nbind(ctx,ctx.sessionId)';
const fixture = state => ({
  missing: null,
  json: '{',
  agent: JSON.stringify({...state, managedAgentId:'different-agent'}),
  sid: JSON.stringify({...state, managedSessionId:'different-sid'}),
  cursor: JSON.stringify({...state, sessions:[]}),
});

const cases = ['missing','json','agent','sid','cursor','unreadable'];
for (const kind of cases) {
  test('invalid registration ' + kind + ' closes old reader and clears state',async t=>{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'review-invalid-reader-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const transcript = path.join(dir,'synthetic.jsonl');
    fs.writeFileSync(transcript,'');
    const regFile = path.join(dir,'run.json');
    const fields={v:1,terminalId:'terminal',runId:'run',managedAgentId:'agent',managedSessionId:'sid',sessions:[{sessionId:'claude',transcriptPath:transcript}]};
    const raw = kind === 'unreadable' ? JSON.stringify(fields) : fixture(fields)[kind];
    if (raw !== null) fs.writeFileSync(regFile,raw);
    const newReader=()=>({current:null});
    let closes=0;
    const oldReader={current:{path:transcript,sessionId:'claude',identity:'fixture',offset:1,maxBytes:Infinity},async close(){closes++;this.current=null;}};
    class SubagentReader { constructor(){this.readers=new Map();this.session=null;} async close(){} }
    const readFs = kind === 'unreadable' ? {promises:{readFile:async filename=>{
      assert.equal(filename,regFile);
      throw Object.assign(new Error('synthetic unreadable registration'),{code:'EACCES'});
    }}} : fs;
    const context={fs:readFs,JSON,Map,Set,Error,SyntaxError,clearTimeout,sessionGeneration:0,log(){},regFile,sessionId:'sid',terminalId:'terminal',runId:'run',managed:{intent:{agentId:'agent'}},
      projectedSid:'sid',projectedOwner:{sid:'sid',agentId:'agent',terminalId:'terminal',runId:'run'},cursorHandoff:null,reader:oldReader,childReader:new SubagentReader(),SubagentReader,
      transcriptReader:newReader,Normalizer:class{},normalizer:{old:true},version:17,interactionCompletions:new Map(),interactions:null,closePermissionRun(){},
      deferredTools:new Map(),emitUpdate(){},streaming:null,replaying:false,replayingCards:false,replaySeen:new Set(),replayPending:[],replayInteractionUpdates:[],
      replayProjectedInteractions:new Set(),activity:null,delivery:null,terminalClient:null,hub:null,barrier:null,localOutputs:new Map(),localOutputSent:new Set(['old']),
      sentTools:new Set(['old']),outputs:new Map(),inputs:new Map(),messageIds:new Map(),exitPlans:new Map(),registration:null,warning:null,clearPending:true,pendingTitle:null,boundAgentId:null,titleSync:null,
      connectRun:async()=>assert.fail('invalid registration cannot connect')};
    assert.equal(await vm.runInNewContext(code,{...context,ctx:context}),false);
    assert.equal(closes,1,'invalid registration must close the old reader before returning');
    assert.notEqual(context.reader,oldReader);
    assert.equal(context.sentTools.size,0);
    assert.equal(context.localOutputSent.size,0);
  });
}
