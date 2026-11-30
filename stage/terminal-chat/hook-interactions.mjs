import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createPermissionRequest} from './permission.mjs';
import {createQuestionRequest} from './question.mjs';
import {atomicJson} from './registration.mjs';
import {interactionDir,recoverInteractions} from './interactions.mjs';
import {currentManagedRun} from './managed-run.mjs';
import {processCreated} from './process-created.mjs';
export class HookInteractions{
 constructor({directory,log=()=>{},hookTimeoutSeconds=1800,now=Date.now,pollMs=50,recover=true}){
  Object.assign(this,{directory,log,hookTimeoutSeconds,now,pollMs});this.active=new Set();this.owner={pid:process.pid,token:randomUUID(),startedAt:Date.now(),processCreated:null};
  this.ready=processCreated(process.pid,log).then(created=>{this.owner.processCreated=created;});
  const dir=path.join(directory,'interaction-owners');fsSync.mkdirSync(dir,{recursive:true});this.ownerFile=path.join(dir,this.owner.token+'.json');fsSync.writeFileSync(this.ownerFile,JSON.stringify(this.owner));
  if(recover)this.activate();this.heartbeat=setInterval(()=>{try{const at=new Date();fsSync.utimesSync(this.ownerFile,at,at);}catch(e){this.log('interaction-owner-heartbeat-error',{code:e.code});}},1000);this.heartbeat.unref();
 }
 activate(){recoverInteractions(this.directory,this.owner.token);}
 async handle(req,res,event,reg,receivedAt){
  const disconnected=Promise.withResolvers();
  let controller,timer,closed=false;
  const abort=()=>{
   if(res.writableFinished)return;
   closed=true;disconnected.resolve();controller?.terminalHandled();
  };
  const requestClosed=()=>{if(!req?.complete||req?.aborted)abort();};
  req?.on?.('close',requestClosed);req?.socket?.on?.('close',abort);res.on('close',abort);
  const checkClosed=()=>{if(res.destroyed||req?.socket?.destroyed||req?.aborted||req?.destroyed&&!req?.complete)abort();return closed;};
  let pendingWrite;
  try{
   if(checkClosed())return;
   await Promise.race([this.ready,disconnected.promise]);if(checkClosed())return;
   const managed=!!reg.managedAgentId&&reg.terminalVisible!==true;
   const context={sessionId:reg.managedSessionId??reg.acpSessionId,claudeSessionId:reg.sessionId,terminalId:reg.terminalId,runEpoch:reg.runId};
   if(!context.sessionId){
    const bindings=await Promise.race([fs.readFile(path.join(this.directory,'bindings.json'),'utf8'),disconnected.promise]);
    if(checkClosed())return;
    context.sessionId=JSON.parse(bindings).bindings?.[reg.terminalId]?.acpSessionId;
   }
   if(!context.sessionId)throw Error('ACP session binding is not ready');
   const id=randomUUID(),dir=interactionDir(this.directory,reg.runId),file=path.join(dir,id+'.json'),answerFile=path.join(dir,id+'.answer');
   let live=context,lastIndex=-1,lastParams=null,checking=false,published=false,invalidated=false;
   controller=(event.hook_event_name==='PreToolUse'?createQuestionRequest:createPermissionRequest)({hook:event,context,managed,hookTimeoutSeconds:this.hookTimeoutSeconds,receivedAt},{now:this.now,getContext:()=>live});
   this.active.add(controller);
   const settled=controller.result.then(completion=>{clearInterval(timer);this.active.delete(controller);return completion;});
   const writable=()=>controller.state==='pending'&&!checkClosed();
   const readOptions={encoding:'utf8',signal:controller.signal};
   const writePending=()=>{
    const questionIndex=controller.questionIndex??0,params=controller.params;
    const write=atomicJson(file,{id,context,owner:this.owner,state:'pending',deadline:controller.deadline,questionIndex,params})
     .then(()=>{published=true;lastIndex=questionIndex;lastParams=params;}).finally(()=>{pendingWrite=undefined;});
    pendingWrite=write;
    return write;
   };
   if(writable())await Promise.race([writePending(),settled]);
   if(writable())timer=setInterval(async()=>{
    if(checking||!writable())return;
    checking=true;
    try{
     const fresh=JSON.parse(await fs.readFile(path.join(this.directory,reg.terminalId+'.json'),readOptions));
     if(!writable())return;
     live=fresh.runId===reg.runId&&fresh.sessionId===reg.sessionId&&!fresh.ended?context:null;controller.refresh();
     if(!writable())return;
     const row=JSON.parse(await fs.readFile(file,readOptions));
     if(!writable())return;
     if(row.invalidated||!currentManagedRun(this.directory,fresh)){invalidated=!!row.invalidated;controller.cancel('owner_replaced');return;}
     let answer;try{answer=JSON.parse(await fs.readFile(answerFile,readOptions));await fs.unlink(answerFile);}catch(e){if(e.code!=='ENOENT')throw e;}
     if(!writable())return;
     if(answer?.id===id)controller.answer(answer.response,answer.context,answer.questionIndex);
     if(writable()&&lastIndex!==(controller.questionIndex??0))await writePending();
    }catch(e){if(writable()){controller.cancel('mailbox_error',String(e));this.log('interaction-mailbox-error',{id,code:e.code??'INVALID_INPUT'});}}finally{checking=false;}
   },this.pollMs);
   const completion=await settled;
   // HTTP finish precedes the completed-card publication in the mailbox.
   if(!checkClosed()){
    await new Promise(resolve=>{
     const done=()=>{res.off('finish',done);res.off('close',done);resolve();};
     res.once('finish',done);res.once('close',done);const body=completion.body===''?'':JSON.stringify(completion.body);
     res.writeHead(200,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)});res.end(body);
    });
   }
   const publishCompletion=async()=>{
    if(published||!closed)await atomicJson(file,{id,context,owner:this.owner,state:completion.state,httpFinished:!closed,...(closed||invalidated?{invalidated:true}:{}),questionIndex:lastIndex,params:lastParams,completion});
    try{await fs.unlink(answerFile);}catch(e){if(e.code!=='ENOENT')throw e;}
    this.log('interaction-settled',{id,state:completion.state,reason:completion.reason});
   };
   if(pendingWrite){
    if(published&&closed)await publishCompletion();
    void pendingWrite.then(publishCompletion,publishCompletion).catch(e=>this.log('interaction-mailbox-error',{id,code:e.code??'INVALID_INPUT'}));
   }else await publishCompletion();
  }finally{
   clearInterval(timer);controller?.cancel('mailbox_error');this.active.delete(controller);
   req?.off?.('close',requestClosed);req?.socket?.off?.('close',abort);res.off('close',abort);
  }
 }
 close(){clearInterval(this.heartbeat);for(const c of this.active)c.cancel('server_closed');try{fsSync.unlinkSync(this.ownerFile);}catch(e){if(e.code!=='ENOENT')throw e;}}
}
