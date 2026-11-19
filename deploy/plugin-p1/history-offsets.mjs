import {createHash} from 'node:crypto';

export const offsets=[
  ['equal',{pendingStart:10},{pendingStart:10},true],
  ['advance',{pendingStart:10},{pendingStart:11},true],
  ['back',{pendingStart:10},{pendingStart:9},false],
  ['negative',{pendingStart:-1},{pendingStart:1},false],
  ['fraction',{pendingStart:9.5},{pendingStart:11},false],
  ['negative-next',{pendingStart:10},{pendingStart:-1},false],
  ['fraction-next',{pendingStart:10},{pendingStart:10.5},false],
  ['missing-next',{pendingStart:10},{},false],
  ['missing-prior',{},{pendingStart:12},false],
  ['legacy-back',{},{pendingStart:11},false],
  ['early-success',{pendingStart:10,fast:true},{pendingStart:9},false],
];

export function checkOffsets(accepts) {
  const cases=offsets.map(([name,previous,current,expected])=>{
    const prior={v:2,mapping:{abc:'xyz'},checkpoint:12,...previous};
    const next={v:2,mapping:{abc:'xyz'},checkpoint:13,...current};
    const actual=accepts(prior,next);
    return {name,expected,actual,ok:actual===expected};
  });
  return {passed:cases.every(row=>row.ok),cases};
}

export function checkShutdown(shutdownChanges) {
  const name='streams/mapping-runA.json',reg='bindings.json';
  const bytes=v=>Buffer.from(JSON.stringify(v));
  const hash=b=>createHash('sha256').update(b).digest('hex');
  const bindings=bytes({v:1,bindings:{termA:{agentId:'agentA',runId:'runA',terminalId:'termA'}}});
  return checkOffsets((prior,next)=>{
    const before=bytes(prior),after=bytes(next);
    const changes=shutdownChanges({}, {[name]:hash(before),[reg]:hash(bindings)}, {[name]:hash(after),[reg]:hash(bindings)},
      file=>file===reg?bindings:before,file=>file===reg?bindings:after,{});
    if(changes.length>1)throw Error('unexpected shutdown change');
    return changes.length===0;
  });
}
