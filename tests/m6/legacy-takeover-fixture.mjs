import rows from './legacy-takeover-snapshots.json' with {type:'json'};

const {done,exited,failed,preparing,prepared,completed,inPlace}=rows;
const other='22222222-2222-4222-8222-222222222222';
const currentVisible={...done.source,...done.target,terminalWorkspaceId:done.source.workspaceId,terminalVisible:true,ownerSuppressed:true,
 sessionId:other,previousSessionId:done.source.sessionId,startId:'visible-switch',generation:2};
export const legacyCases=[
 ['live visible target',true,done],
 ['visible target exited',true,exited],
 ['pending visible exit',true,{...done,pendingVisibleExit:true}],
 ['failed without recovery',true,failed],
 ['failed in-place recovery settled',false,inPlace],
 ['in-place restoration with a pending hidden restart',true,{...inPlace,recovery:{...inPlace.recovery,hiddenRestartReady:prepared.recovery.hiddenRestartReady}}],
 ['ready hidden restart before completion',true,{...exited,recovery:prepared.recovery}],
 ['hidden restart preparing',true,preparing],
 ['different current visible UUID',true,{...completed,currentVisible}],
 ['different restored UUID',true,{...completed,recovery:{...completed.recovery,restoredSource:{...completed.recovery.restoredSource,sessionId:other}}}],
 ['completed hidden restart',false,completed],
];
