import {disposeApplyOnline,disposePreviewOnline} from './dispose-core.mjs';

let replied=false;
function reply(value){
  if(replied)return;
  replied=true;
  try{
    process.send(value,()=>process.exit(0));
  }catch{
    process.exit(1);
  }
}

process.on('uncaughtException',()=>reply({ok:false,code:'PROBE_FAILED'}));
process.on('unhandledRejection',()=>reply({ok:false,code:'PROBE_FAILED'}));

process.once('message',async message=>{
  try{
    if(message?.op==='preview'){
      const preview=await disposePreviewOnline({registry:message.registry,agentsRoot:message.agentsRoot});
      reply({ok:true,preview});
      return;
    }
    if(message?.op==='apply'){
      const result=await disposeApplyOnline({
        registry:message.registry,
        agentsRoot:message.agentsRoot,
        stateRoot:message.stateRoot,
        reviewHash:message.reviewHash,
        selectedKeys:message.selectedKeys,
        serviceRunning:message.serviceRunning
      });
      reply(result);
      return;
    }
    reply({ok:false,code:'PROBE_FAILED'});
  }catch{
    reply({ok:false,code:message?.op==='apply'?'APPLY_FAILED':'PROBE_FAILED'});
  }
});
