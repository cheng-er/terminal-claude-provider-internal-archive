import records from './legacy-takeover-snapshots.json' with {type:'json'};

const {done,failed}=records;
const ready={fromSource:failed.source,hiddenRestartReady:true,queueStillFrozen:true,command:'/restart-terminal',sessionId:failed.source.sessionId};
const restored={...failed.source,runId:'hidden-restored',terminalId:'pty-restored'};
const other='22222222-2222-4222-8222-222222222222';
export const legacyCases=[
 ['live visible target',true,done],
 ['visible target exited',true,{...done,visibleExited:true,pendingVisibleExit:false}],
 ['pending visible exit',true,{...done,pendingVisibleExit:true}],
 ['failed without recovery',true,failed],
 ['failed in-place recovery settled',false,{...failed,recovery:{inPlaceRestored:true}}],
 ['ready hidden restart before completion',true,{...done,visibleExited:true,recovery:ready}],
 ['hidden restart preparing',true,{...failed,recovery:{...ready,hiddenRestartCompleted:true,mode:'preparing-hidden-restart'}}],
 ['different current visible UUID',true,{...done,currentVisible:{...done.source,...done.target,sessionId:other},recovery:{hiddenRestartCompleted:true}}],
 ['different restored UUID',true,{...failed,recovery:{...ready,hiddenRestartCompleted:true,restoredSource:{...restored,sessionId:other}}}],
 ['completed hidden restart',false,{...failed,recovery:{...ready,hiddenRestartCompleted:true,queueStillFrozen:false,restoredSource:restored}}],
];
