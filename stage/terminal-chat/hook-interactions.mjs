import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createPermissionRequest} from './permission.mjs';
import {createQuestionRequest} from './question.mjs';
import {atomicJson} from './registration.mjs';
import {interactionDir,recoverInteractions} from './interactions.mjs';
import {cardsFrozen} from './takeover-state.mjs';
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
  await this.ready;
  const managed=!!reg.managedAgentId&&reg.terminalVisible!==true;
  const context={sessionId:reg.managedSessionId??reg.acpSessionId,claudeSessionId:reg.sessionId,terminalId:reg.terminalId,runEpoch:reg.runId};
  if(!context.sessionId){const bindings=JSON.parse(await fs.readFile(path.join(this.directory,'bindings.json'),'utf8'));context.sessionId=bindings.bindings?.[reg.terminalId]?.acpSessionId;}
  if(!context.sessionId)throw Error('ACP session binding is not ready');
  const id=randomUUID(),dir=interactionDir(this.directory,reg.runId),file=path.join(dir,id+'.json'),answerFile=path.join(dir,id+'.answer');
  let live=context,lastIndex=-1,lastParams=null,checking=false;
  const controller=(event.hook_event_name==='PreToolUse'?createQuestionRequest:createPermissionRequest)({hook:event,context,managed,hookTimeoutSeconds:this.hookTimeoutSeconds,receivedAt},{now:this.now,getContext:()=>live});
  if(cardsFrozen(this.directory,reg))controller.cancel('take-over');
  this.active.add(controller);
  const writePending=async()=>{lastIndex=controller.questionIndex??0;lastParams=controller.params;await atomicJson(file,{id,context,owner:this.owner,state:'pending',deadline:controller.deadline,questionIndex:lastIndex,params:lastParams});};
  if(controller.state==='pending')await writePending();
  const abort=()=>controller.terminalHandled();res.on('close',abort);
  const timer=setInterval(async()=>{if(checking)return;checking=true;try{
   const fresh=JSON.parse(await fs.readFile(path.join(this.directory,reg.terminalId+'.json'),'utf8'));
   live=fresh.runId===reg.runId&&fresh.sessionId===reg.sessionId&&!fresh.ended?context:null;controller.refresh();
   const row=JSON.parse(await fs.readFile(file,'utf8'));if(row.invalidated||cardsFrozen(this.directory,fresh))controller.cancel('owner_replaced');
   let answer;try{answer=JSON.parse(await fs.readFile(answerFile,'utf8'));await fs.unlink(answerFile);}catch(e){if(e.code!=='ENOENT')throw e;}
   if(answer?.id===id)controller.answer(answer.response,answer.context,answer.questionIndex);
   if(controller.state==='pending'&&lastIndex!==(controller.questionIndex??0))await writePending();
  }catch(e){controller.cancel('mailbox_error',String(e));this.log('interaction-mailbox-error',{id,code:e.code??'INVALID_INPUT'});}finally{checking=false;}},this.pollMs);
  try{
   const completion=await controller.result;
   clearInterval(timer);while(checking)await new Promise(r=>setTimeout(r,1));
   // HTTP finish precedes the completed-card publication in the mailbox.
   if(!res.destroyed){await new Promise(resolve=>{res.once('finish',resolve);res.once('close',resolve);const body=completion.body===''?'':JSON.stringify(completion.body);res.writeHead(200,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)});res.end(body);});}
   let current;try{current=JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
   if(current||!lastParams)await atomicJson(file,{id,context,owner:this.owner,state:completion.state,httpFinished:true,...(current?.invalidated?{invalidated:true}:{}),questionIndex:lastIndex,params:lastParams,completion});
   this.log('interaction-settled',{id,state:completion.state,reason:completion.reason});
  }finally{clearInterval(timer);res.off('close',abort);this.active.delete(controller);}
 }
 close(){clearInterval(this.heartbeat);for(const c of this.active)c.cancel('server_closed');try{fsSync.unlinkSync(this.ownerFile);}catch(e){if(e.code!=='ENOENT')throw e;}}
}
