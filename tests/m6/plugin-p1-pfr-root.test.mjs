import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {after,test} from 'node:test';
import {classifyMaintenance} from '../../deploy/maintenance/index.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {AT,createPf1Harness,createTemplatePool,put,readJson} from './plugin-p1-pf1-fixtures.mjs';
import {legacyCases} from './legacy-takeover-fixture.mjs';

const VALID_ROOTS=new Set(['registry','agentsRoot']);
const CORRUPT_NAME='bindings.json.corrupt-11111111-1111-4111-8111-111111111111';

async function archiveSession(h,{agentId,sid,pid}){
  const s=await h.startSession({agentId,sid});
  await h.stopRunningSession(s,{archive:true,pid});
  return s;
}

function deliveryQueue(h,{terminalId,runId,managed=false,settle}){
  const q=new DeliveryQueue({
    directory:h.s.registry,
    terminalId,
    ...(runId?{runId}:{}),
    managed,
    retainCount:500,
    inspect:async()=>({ready:false}),
    write:async()=>({}),
    emit(){}
  });
  const [entry]=q.enqueue({messageId:'pfr-'+terminalId,prompt:[{type:'text',text:'pfr-body'}]},'turn');
  if(settle)q.settle(entry,settle);
  return q;
}

export const CLASS_CASES=[
  {
    name:'MANAGED_RUNNING',
    async build(h){
      const s=await h.startSession({agentId:'pfr-mr',sid:'terminal-pfr-mr'});
      return {expect:[{class:'MANAGED_RUNNING',path:'managed/'+s.sid+'.json',root:'registry'}]};
    }
  },
  {
    name:'MANAGED_START_FAILED',
    async build(h){
      const s=await h.seedStartFailed({agentId:'pfr-sf',sid:'terminal-pfr-sf',pid:24051});
      return {expect:[{class:'MANAGED_START_FAILED',path:'managed/'+s.sid+'.json',root:'registry'}]};
    }
  },
  {
    name:'MANAGED_RECOVERY_MISSING',
    async build(h){
      const s=await h.seedRecoveryMissing({agentId:'pfr-rm',sid:'terminal-pfr-rm'});
      return {expect:[{class:'MANAGED_RECOVERY_MISSING',path:'managed/'+s.sid+'.json',root:'registry'}]};
    }
  },
  {
    name:'MANAGED_OTHER_STATE',
    async build(h){
      const s=await archiveSession(h,{agentId:'pfr-os',sid:'terminal-pfr-os',pid:24052});
      const file=h.registry('managed/'+s.sid+'.json');
      await atomicJson(file,{...readJson(file),state:'close-timeout'});
      return {expect:[{class:'MANAGED_OTHER_STATE',path:'managed/'+s.sid+'.json',root:'registry'}]};
    }
  },
  {
    name:'RUN_NOT_ENDED',
    async build(h){
      const s=await h.startSession({agentId:'pfr-rne',sid:'terminal-pfr-rne'});
      await h.stopRunningSession(s,{archive:true,pid:24053,sendSessionEnd:false});
      return {expect:[{class:'RUN_NOT_ENDED',path:'runs/'+s.binding.runId+'.json',root:'registry'}]};
    }
  },
  {
    name:'RUN_REGISTRATION_MISSING',
    async build(h){
      const s=await archiveSession(h,{agentId:'pfr-rrm',sid:'terminal-pfr-rrm',pid:24054});
      fs.unlinkSync(h.registry('runs/'+s.binding.runId+'.json'));
      return {expect:[{class:'RUN_REGISTRATION_MISSING',path:'runs/'+s.binding.runId+'.json',root:'registry'}]};
    }
  },
  {
    name:'OLD_EPOCH_NOT_ENDED',
    async build(h){
      const e1=await h.startSession({agentId:'pfr-oe',sid:'terminal-pfr-oe'});
      await h.stopRunningSession(e1,{archive:false,pid:24055,sendSessionEnd:false});
      const e2=await h.startSession({agentId:'pfr-oe',sid:'terminal-pfr-oe',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
      await h.stopRunningSession(e2,{archive:true,pid:24056,sendSessionEnd:true});
      return {expect:[{class:'OLD_EPOCH_NOT_ENDED',path:'runs/'+e1.binding.runId+'.json',root:'registry'}]};
    }
  },
  {
    name:'ORPHAN_AGENT',
    async build(h){
      const s=await archiveSession(h,{agentId:'pfr-oa',sid:'terminal-pfr-oa',pid:24057});
      fs.unlinkSync(h.registry('managed/'+s.sid+'.json'));
      delete h.state.bindings[s.binding.terminalId];
      await h.save();
      return {expect:[{class:'ORPHAN_AGENT',path:'project/'+s.agentId+'.json',root:'agentsRoot'}]};
    }
  },
  {
    name:'ARCHIVED_WHILE_STARTING',
    async build(h){
      const e1=await h.startSession({agentId:'pfr-aws',sid:'terminal-pfr-aws'});
      await h.stopRunningSession(e1,{archive:false,pid:24058});
      const e2=await h.startStartingSession({agentId:'pfr-aws',sid:'terminal-pfr-aws',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
      put(h.agentFile(e2.agentId),{...readJson(h.agentFile(e2.agentId)),archivedAt:AT});
      return {expect:[{class:'ARCHIVED_WHILE_STARTING',path:'managed/'+e2.sid+'.json',root:'registry'}]};
    }
  },
  {
    name:'REPLAY_UNVERIFIED',
    async build(h){
      const s=await h.startSession({agentId:'pfr-rep',sid:'terminal-pfr-rep'});
      await h.seedDeliveryQueue(s,{mode:'unverified',replay:true});
      await h.stopRunningSession(s,{archive:false,pid:24059});
      return {expect:[{class:'REPLAY_UNVERIFIED',path:'delivery-replay/'+s.binding.runId+'.json',root:'registry'}]};
    }
  },
  {
    name:'LEGACY_TAKEOVER_PENDING',
    async build(h){
      const s=await archiveSession(h,{agentId:'pfr-lt',sid:'terminal-pfr-lt',pid:24060});
      const pending=legacyCases.find(([name])=>name==='ready hidden restart before completion')[2];
      const row=JSON.parse(JSON.stringify(pending,(_k,v)=>v===pending.key?s.sid:v===pending.source.agentId?s.agentId:v));
      await atomicJson(h.registry('takeover/'+s.sid+'.json'),row);
      return {expect:[{class:'LEGACY_TAKEOVER_PENDING',path:'takeover/'+s.sid+'.json',root:'registry'}]};
    }
  },
  {
    name:'PROJECTION_OTHER',
    async build(h){
      const s=await archiveSession(h,{agentId:'pfr-po',sid:'terminal-pfr-po',pid:24061});
      put(h.registry('managed/'+s.sid+'.json'),'{broken');
      return {expect:[
        {class:'PROJECTION_OTHER',path:'bindings.json',root:'registry'},
        {class:'PROJECTION_OTHER',path:'managed/'+s.sid+'.json',root:'registry'}
      ]};
    }
  },
  {
    name:'UNPROVEN_BINDINGS',
    async build(h){
      await atomicJson(h.ledgerFile,{v:1,bindings:{},unprovenBindings:true,preRebuildFiles:[]});
      return {expect:[{class:'UNPROVEN_BINDINGS',path:'bindings.json',root:'registry'}]};
    }
  },
  {
    name:'CORRUPT_BINDINGS_EVIDENCE',
    async build(h){
      put(h.registry(CORRUPT_NAME),'{"v":1}\n');
      return {expect:[{class:'CORRUPT_BINDINGS_EVIDENCE',path:CORRUPT_NAME,root:'registry'}]};
    }
  },
  {
    name:'ORPHAN_DELIVERY_LEDGER',
    async build(h){
      const q=deliveryQueue(h,{terminalId:'pfr-orphan',settle:'delivered'});
      await q.close();
      return {expect:[{class:'ORPHAN_DELIVERY_LEDGER',path:'delivery/pfr-orphan.json',root:'registry'}]};
    }
  },
  {
    name:'ATTACHMENT_RETIRED_UNVERIFIED',
    async build(h){
      await atomicJson(h.registry('attachment-retention.json'),{v:1,agents:{'pfr-att':{managed:true,retired:true}}});
      return {expect:[{class:'ATTACHMENT_RETIRED_UNVERIFIED',path:'attachment-retention.json',root:'registry'}]};
    }
  },
  {
    name:'STALE_INTENT_CONFLICT',
    async build(h){
      const s=await h.startSession({agentId:'pfr-si',sid:'terminal-pfr-si'});
      fs.renameSync(h.registry('intents/'+s.sid+'.json'),h.registry('intents/intent-pfr-moved.json'));
      return {expect:[
        {class:'MANAGED_RUNNING',path:'managed/'+s.sid+'.json',root:'registry'},
        {class:'STALE_INTENT_CONFLICT',path:'intents/intent-pfr-moved.json',root:'registry'}
      ]};    }
  },
  {
    name:'MCP_CONTROL_UNAVAILABLE_NOTICE',
    async build(h){
      const s=await archiveSession(h,{agentId:'pfr-mcp',sid:'terminal-pfr-mcp',pid:24062});
      const file=h.registry('managed/'+s.sid+'.json');
      await atomicJson(file,{
        ...readJson(file),
        notice:{id:'notice-pfr',kind:'mcp-control-unavailable',text:'pfr'},
        mcpAvailability:{source:'native-mcp-control',message:'pfr'}
      });
      return {expect:[{class:'MCP_CONTROL_UNAVAILABLE_NOTICE',path:'managed/'+s.sid+'.json',root:'registry'}]};
    }
  },
  {
    name:'DELIVERY_UNSETTLED',
    async build(h){
      const q=deliveryQueue(h,{terminalId:'pfr-queued'});
      await q.close();
      return {expect:[{class:'DELIVERY_UNSETTLED',path:'delivery/pfr-queued.json',root:'registry'}]};
    }
  }
];

export async function buildComposite(h){
  const s=await archiveSession(h,{agentId:'pfr-base',sid:'terminal-pfr-base',pid:24070});
  const managedFile=h.registry('managed/'+s.sid+'.json');
  await atomicJson(managedFile,{
    ...readJson(managedFile),
    notice:{id:'notice-baseline',kind:'mcp-control-unavailable',text:'pfr'},
    mcpAvailability:{source:'native-mcp-control',message:'pfr'}
  });
  put(h.registry(CORRUPT_NAME),'{"v":1,"baseline":true}\n');
  await atomicJson(h.registry('attachment-retention.json'),{v:1,agents:{'pfr-att':{managed:true,retired:true}}});
  const orphan=deliveryQueue(h,{terminalId:'pfr-base-orphan',settle:'delivered'});
  await orphan.close();
  const queued=deliveryQueue(h,{terminalId:'pfr-base-queued'});
  await queued.close();
  return {sid:s.sid,runId:s.binding.runId};
}

const BASELINE={
  "version": 1,
  "items": [
    {
      "class": "ATTACHMENT_RETIRED_UNVERIFIED",
      "path": "attachment-retention.json",
      "id": "pfr-att",
      "disposition": "verify-then-clear",
      "evidence": {
        "reason": "ATTACHMENT_RETIRED_UNVERIFIED",
        "agentId": "pfr-att",
        "managed": true,
        "retired": true,
        "verified": null,
        "hasAttachmentDir": false
      }
    },
    {
      "class": "CORRUPT_BINDINGS_EVIDENCE",
      "path": "bindings.json.corrupt-11111111-1111-4111-8111-111111111111",
      "id": "bindings.json.corrupt-11111111-1111-4111-8111-111111111111",
      "disposition": "verify-then-clear",
      "evidence": {
        "reason": "CORRUPT_BINDINGS_EVIDENCE",
        "file": "bindings.json.corrupt-11111111-1111-4111-8111-111111111111",
        "size": 24,
        "sha256": "daa5f24c28efa53d693e2ccc6c816cc8e8d05a16ae08dcdf64c20e5c2a231c46"
      }
    },
    {
      "class": "DELIVERY_UNSETTLED",
      "path": "delivery/pfr-base-queued.json",
      "id": "pfr-base-queued",
      "disposition": "block",
      "evidence": {
        "reason": "DELIVERY_UNSETTLED",
        "runId": "pfr-base-queued",
        "terminalId": "pfr-base-queued",
        "archiveConfirmed": false,
        "ownerTerminal": null,
        "states": [
          "queued"
        ],
        "unsettledCount": 1,
        "orphan": true
      }
    },
    {
      "class": "MCP_CONTROL_UNAVAILABLE_NOTICE",
      "path": "managed/terminal-pfr-base.json",
      "id": "terminal-pfr-base",
      "disposition": "verify-then-clear",
      "evidence": {
        "reason": "MCP_CONTROL_UNAVAILABLE_NOTICE",
        "sid": "terminal-pfr-base",
        "agentId": "pfr-base",
        "state": "archived",
        "noticeKind": "mcp-control-unavailable",
        "hasNoticeId": true,
        "hasMcpNotice": true,
        "hasMcpAvailability": true
      }
    },
    {
      "class": "ORPHAN_DELIVERY_LEDGER",
      "path": "delivery/pfr-base-orphan.json",
      "id": "pfr-base-orphan",
      "disposition": "user",
      "evidence": {
        "reason": "ORPHAN_DELIVERY_LEDGER",
        "orphanReason": "OWNER_MISSING",
        "runId": "pfr-base-orphan",
        "terminalId": "pfr-base-orphan",
        "managedSessionId": null,
        "managedAgentId": null,
        "entryCount": 1,
        "unsettledCount": 0,
        "states": [],
        "archiveConfirmed": false
      }
    }
  ],
  "counts": {
    "ATTACHMENT_RETIRED_UNVERIFIED": 1,
    "CORRUPT_BINDINGS_EVIDENCE": 1,
    "DELIVERY_UNSETTLED": 1,
    "MCP_CONTROL_UNAVAILABLE_NOTICE": 1,
    "ORPHAN_DELIVERY_LEDGER": 1
  },
  "blocking": true
};

async function classify(h){
  return classifyMaintenance({registry:h.s.registry,agentsRoot:h.agentsRoot});
}

function rootDir(h,root){
  return root==='registry'?h.s.registry:h.agentsRoot;
}

function projected(items){
  return items.map(item=>({class:item.class,path:item.path,root:item.root}))
    .sort((left,right)=>left.class<right.class?-1:left.class>right.class?1:
      left.path<right.path?-1:left.path>right.path?1:
        left.root<right.root?-1:left.root>right.root?1:0);
}

if(process.env.PFR_CAPTURE!=='1'){
  const pool=createTemplatePool();
  after(()=>pool.dispose());

  test('PFR scenario 1: every item of every class declares a valid root',async t=>{
    for(const entry of CLASS_CASES){
      await t.test(entry.name,async st=>{
        const tpl=await pool.getTemplate(entry.name,entry.build);
        const h=pool.cloneFrom(st,tpl);
        const result=await classify(h);
        assert.ok(result.items.length>0,entry.name+' must emit at least one item');
        for(const item of result.items){
          assert.ok(VALID_ROOTS.has(item.root),entry.name+' item '+item.class+' has invalid root: '+String(item.root));
        }
        const classes=new Set(result.items.map(item=>item.class));
        for(const expected of tpl.meta.expect)assert.ok(classes.has(expected.class),entry.name+' missing expected class '+expected.class);
      });
    }
  });

  test('PFR scenario 2: root plus path resolves to an existing file or directory',async t=>{
    for(const entry of CLASS_CASES){
      await t.test(entry.name,async st=>{
        const tpl=await pool.getTemplate(entry.name,entry.build);
        const h=pool.cloneFrom(st,tpl);
        const result=await classify(h);
        for(const item of result.items){
          const full=path.join(rootDir(h,item.root),item.path);
          if(item.class==='RUN_REGISTRATION_MISSING'){
            assert.equal(fs.existsSync(path.dirname(full)),true,item.class+' '+item.root+':'+item.path+' parent does not exist at '+path.dirname(full));
          }else{
            assert.equal(fs.existsSync(full),true,item.class+' '+item.root+':'+item.path+' does not exist at '+full);
          }
        }
      });
    }
  });

  test('PFR scenario 3: root plus path equals the fixture file the item targets',async t=>{
    for(const entry of CLASS_CASES){
      await t.test(entry.name,async st=>{
        const tpl=await pool.getTemplate(entry.name,entry.build);
        const h=pool.cloneFrom(st,tpl);
        const result=await classify(h);
        assert.deepEqual(projected(result.items),projected(tpl.meta.expect));
      });
    }
  });

  test('PFR scenario 4: identical relative paths under registry and agentsRoot carry different roots',async t=>{
    const tpl=await pool.getTemplate('same-relative-path',async h=>{
      put(h.registry('managed/x.json'),'{broken');
      put(path.join(h.agentsRoot,'managed','x.json'),'{broken');
      return {};
    });
    const h=pool.cloneFrom(t,tpl);
    const result=await classify(h);
    const hits=result.items.filter(item=>item.path==='managed/x.json');
    assert.equal(hits.length,2,'expected one registry item and one agentsRoot item');
    assert.deepEqual(new Set(hits.map(item=>item.root)),new Set(['registry','agentsRoot']));
    for(const item of hits){
      assert.equal(fs.existsSync(path.join(rootDir(h,item.root),item.path)),true);
    }
    const registryItem=hits.find(item=>item.root==='registry');
    const agentsItem=hits.find(item=>item.root==='agentsRoot');
    assert.equal(path.join(rootDir(h,registryItem.root),registryItem.path),path.join(h.s.registry,'managed','x.json'));
    assert.equal(path.join(rootDir(h,agentsItem.root),agentsItem.path),path.join(h.agentsRoot,'managed','x.json'));
  });

  test('PFR scenario 5: removing root reproduces the starting output exactly',async t=>{
    const tpl=await pool.getTemplate('composite',buildComposite);
    const h=pool.cloneFrom(t,tpl);
    const result=await classify(h);
    const stripped={
      version:result.version,
      items:result.items.map(item=>{
        const {root,...rest}=item;
        return rest;
      }),
      counts:result.counts,
      blocking:result.blocking
    };
    assert.deepEqual(stripped,BASELINE);
  });

  test('PFR scenario 6: two runs over the same fixture are byte-identical',async t=>{
    const tpl=await pool.getTemplate('composite',buildComposite);
    const h=pool.cloneFrom(t,tpl);
    const first=await classify(h);
    const second=await classify(h);
    assert.equal(JSON.stringify(first),JSON.stringify(second));
  });
}
