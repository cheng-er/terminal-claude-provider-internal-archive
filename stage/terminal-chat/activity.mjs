// Foreground ACP lifecycle and conservative cancel/replace discrimination.
import {randomUUID} from 'node:crypto';
import {localCommand,localStdout} from './local-command.mjs';
import {taskNotification} from './task-notifications.mjs';
export class Activity{
 constructor({queue,result,fail,emit,log=()=>{},now=Date.now,windowMs=600,maxMs=21600000,pollMs=1000,fallbackMs=30000,formal=false,lifecycle=()=>{},stopTimeoutMs=10000}){Object.assign(this,{queue,result,fail,emit,log,now,windowMs,maxMs,pollMs,fallbackMs,formal,lifecycle,stopTimeoutMs});this.active=null;this.external=null;this.closed=false;this.pendingIds=new Set();this.transferred=new Set();}
 pending(id){return this.pendingIds.has(id);}
 transferredId(id){return this.transferred.has(id);}
 releasedId(id){return !!this.released?.entries.includes(id);}
 open(id,entries,turnId){
  if(this.released){const released=this.released;this.released=null;this.queue.closeCards?.(released.entries);}
  clearTimeout(this.cancelTimer);this.cancelTimer=null;
  if(this.active)this.finish('cancelled','前台轮次已被替换');
  this.endExternal('前台对话接续');
  const transfer=[...this.pendingIds];this.pendingIds.clear();
  this.queue.resumeQueue?.();
  let all=entries??[];
  if(transfer.length){const ids=new Set([...transfer,...all.map(e=>e.id)]);all=this.queue.state.entries.filter(e=>ids.has(e.id));}
  this.active={id,turnId:turnId??String(id),entries:all.map(e=>e.id),start:this.now(),busySeen:false,idleSince:null,lastRecordAt:this.now()};
  if(transfer.length){
   const owner=(entries??[]).at(-1)?.id;
   this.transferred=new Set(transfer);
   try{this.queue.transfer?.(transfer,owner);}finally{this.transferred.clear();}
  }
  for(const e of all)this.queue.card?.(e);
  this.kick();this.checkDelivery();
 }
 canSteer(expectedTurnId){return !this.closed&&!this.finishing&&!this.cancelling&&!this.cancelTimer&&!this.stopOperation&&!this.stopConfirmation&&!!this.active&&typeof expectedTurnId==='string'&&expectedTurnId.length>0&&this.active.turnId===expectedTurnId;}
 append(entries){
  if(!this.active)return false;
  const added=[];
  for(const e of entries??[])if(!this.active.entries.includes(e.id)){this.active.entries.push(e.id);added.push(e);}
  this.active.idleSince=null;this.active.noPromptSince=null;this.active.lastRecordAt=this.now();
  for(const e of added)this.queue.card?.(e);
  this.kick();this.checkDelivery();
  return true;
 }
 finish(stopReason='end_turn',reason=''){const a=this.active;if(!a||this.finishing)return;this.finishing=true;try{this.queue.closeCards?.(a.entries);this.active=null;this.pendingIds.clear();this.transferred.clear();this.queue.resumeQueue?.();if(reason)this.emit({sessionUpdate:'agent_message_chunk',messageId:'turn-end-'+randomUUID(),content:{type:'text',text:reason}});this.result(a.id,stopReason);this.log('foreground-finished',{id:a.id,stopReason,reason});}finally{this.finishing=false;}}
 checkDelivery(){
  const released=this.released,settled=released&&this.queue.state.entries.filter(e=>released.entries.includes(e.id));
  if(settled?.length&&(settled.every(e=>['expired','unverified','cancelled'].includes(e.state))||
     released.pendingTerminalHook&&settled.some(e=>e.state==='delivered'))){
   this.released=null;
   this.queue.closeCards?.(released.entries);
  }
  if(!this.active||this.cancelling)return;
  const entries=this.queue.state.entries.filter(e=>this.active.entries.includes(e.id));
  const pending=entries.some(e=>['queued','writing','verifying'].includes(e.state));
  if(this.active.pendingTerminalHook&&!pending){
   const held=this.active.pendingTerminalHook;
   const event=held.event??held;
   const deliveredAfter=held.at!==undefined&&entries.some(e=>e.state==='delivered'&&Number.isFinite(e.finishedAt)&&e.finishedAt>held.at&&((Number.isFinite(e.attemptAt)&&e.attemptAt>held.at)||e.claudeQueuedAt!==undefined));
   this.active.pendingTerminalHook=null;
   if(!deliveredAfter&&entries.some(e=>e.state==='delivered')){this.hook(event);return;}
  }
  if(entries.length&&entries.every(e=>['expired','unverified','cancelled'].includes(e.state))){if(this.formal)this.failActive('DeliveryUnconfirmed','消息投递未确认');else this.finish('end_turn');}
 }
 release(id){const a=this.active;if(a?.id!==id)return false;this.active=null;this.released=a;this.result(id,'cancelled');this.log('foreground-finished',{id,stopReason:'cancelled',reason:'transport-closed'});return true;}
 failActive(type,message){const a=this.active;if(!a)return;this.queue.closeCards?.(a.entries);this.active=null;this.fail(a.id,{type,message});}
 async cancel(){
  if(this.formal)return this.confirmedCancel();
  if(this.closed||this.cancelTimer||this.cancelling)return;
  this.cancelling=true;
  try{
  const a=this.active;
  if(a){
   if(this.queue.pauseQueue)await this.queue.pauseQueue();
   if(this.closed||this.active!==a)return;
   const pending=a.entries.filter(id=>this.queue.state?.entries?.some(e=>e.id===id&&e.state==='queued'));
   this.queue.freezeWritten?.(a.entries);
   this.pendingIds=new Set(pending);
   this.queue.freezeQueued?.(pending);
   this.active=null;
   this.result(a.id,'cancelled');
   this.log('foreground-finished',{id:a.id,stopReason:'cancelled',reason:'session/cancel'});
  }
  clearTimeout(this.cancelTimer);
  const at=this.now();this.log('cancel-window-start',{at,windowMs:this.windowMs});
  this.cancelTimer=setTimeout(async()=>{
   this.cancelTimer=null;
   const ids=[...this.pendingIds];this.pendingIds.clear();
   if(ids.length){
    const stopped=this.queue.stopPending?.(ids)??{count:0,previews:[]};
    this.queue.resumeQueue?.();
    if(stopped.count)this.emit({sessionUpdate:'agent_message_chunk',messageId:'stop-cancelled-'+randomUUID(),content:{type:'text',text:`已取消 ${stopped.count} 条还没送出的消息：`+stopped.previews.map(x=>'「'+x+'」').join('、')}});
   }else this.queue.resumeQueue?.();
   if(this.closed||this.active)return;
   try{const frame=await this.queue.inspect();if(this.closed||this.active)return;const sent=await this.queue.escape(frame);this.log('cancel-window-result',{at,sent,reason:frame.reason});if(!sent)this.emit({sessionUpdate:'agent_message_chunk',messageId:'stop-suppressed-'+randomUUID(),content:{type:'text',text:'未发送 Esc：终端未确认正在工作，或正在菜单/确认框中，或距离上一次 Esc 不足 2 秒'}});}catch(e){this.log('stop-error',{error:String(e)});}
  },this.windowMs);
  }finally{this.cancelling=false;}
 }
 confirmedCancel(){
  this.stopOperation??=this.performConfirmedCancel().finally(()=>{this.stopOperation=null;});
  return this.stopOperation;
 }
 async performConfirmedCancel(){
  if(this.stopConfirmation)return this.stopConfirmation.promise;
  await this.queue.pauseQueue?.();
  const a=this.active??this.external;
  if(!a){this.queue.resumeQueue?.();return;}
  const queued=(a.entries??[]).filter(id=>this.queue.state.entries.some(e=>e.id===id&&e.state==='queued'));
  this.queue.stopPending?.(queued);
  this.queue.freezeWritten?.(a.entries??[]);
  let resolve,reject;
  const promise=new Promise((ok,fail)=>{resolve=ok;reject=fail;});
  const controller=new AbortController();
  let expired=false;
  const timer=setTimeout(()=>{expired=true;const error=Object.assign(Error('Terminal stop was not confirmed'),{code:'STOP_UNCONFIRMED'});controller.abort(error);reject(error);},this.stopTimeoutMs);
  void promise.catch(()=>{});
  this.stopConfirmation={promise,resolve,reject,timer};
  try{
   const written=(a.entries??[]).some(id=>this.queue.state.entries.some(e=>e.id===id&&e.state!=='queued'&&e.state!=='cancelled'));
   if(this.active&&!written){this.finish('cancelled');resolve();}
   else{
    let frame;
    for(let attempt=0;attempt<5;attempt++){
     frame=await Promise.race([this.queue.inspect(),promise.then(()=>null)]);
     if(expired)throw Error('Terminal stop inspection timed out');
     if((this.active??this.external)!==a)break;
     if(frame.busy||['menu','ended'].includes(frame.reason))break;
     await new Promise(done=>setTimeout(done,50));
    }
    if((this.active??this.external)===a&&!await Promise.race([this.queue.escape(frame,{signal:controller.signal,isCurrent:()=>!this.closed&&!controller.signal.aborted&&(this.active??this.external)===a}),promise.then(()=>true)]))throw Error('Terminal rejected Escape, stop unconfirmed');
   }
   await promise;
  }catch(error){error.code='STOP_UNCONFIRMED';throw error;}finally{controller.abort(Error('Stop operation ended'));clearTimeout(timer);this.stopConfirmation=null;this.queue.resumeQueue?.();}
 }
 startExternal(value){this.external=value;this.lifecycle({turnId:value.id,state:'started'});}
 hook(event){
  const released=this.released;
  if(released&&['Stop','StopFailure'].includes(event.hook_event_name)&&
     (!event.turn_id||!released.hookTurnId||event.turn_id===released.hookTurnId)){
   if(this.queue.state.entries.some(e=>released.entries.includes(e.id)&&e.state==='delivered')){
    this.released=null;
    this.queue.closeCards?.(released.entries);
   }else if(this.formal)released.pendingTerminalHook=event;
  }
  const current=this.active??this.external;
  if(['Stop','StopFailure'].includes(event.hook_event_name)&&event.turn_id&&current?.hookTurnId&&event.turn_id!==current.hookTurnId)return;
  if(event.hook_event_name==='UserPromptSubmit'&&this.active){this.active.hookTurnId=event.turn_id;this.active.pendingTerminalHook=null;}
  const activeEntries=this.active?this.queue.state.entries.filter(entry=>this.active.entries.includes(entry.id)):[];
  const activePending=activeEntries.some(entry=>['queued','writing','verifying'].includes(entry.state));
  if(this.active&&['Stop','StopFailure'].includes(event.hook_event_name)&&(activePending||this.formal&&!activeEntries.some(entry=>entry.state==='delivered'))){this.active.pendingTerminalHook={event,at:this.now()};return;}
  if(event.hook_event_name==='UserPromptSubmit'){if(!this.active&&!this.external)this.startExternal({id:'work-'+(event.turn_id??randomUUID()),hookTurnId:event.turn_id,start:this.now(),last:0,busySeen:false,lastRecordAt:this.now()});this.kick();}
  if(['Stop','StopFailure'].includes(event.hook_event_name)){if(this.active){const delivered=activeEntries.some(e=>e.state==='delivered');if(delivered){if(event.hook_event_name==='StopFailure'){const a=this.active;this.finishing=true;try{this.queue.closeCards?.(a.entries);this.active=null;this.fail(a.id,{type:'StopFailure',message:String(event.error??'Claude 本轮出错')});}finally{this.finishing=false;}}else this.finish('end_turn');}}this.endExternal(event.hook_event_name==='StopFailure'?'出错':'完成');this.stopConfirmation?.resolve();}
 }
 recordText(content){return typeof content==='string'?content:Array.isArray(content)?content.filter(b=>b?.type==='text').map(b=>b.text??'').join(''):'';}
 record(r,{replay=false}={}){if(r.type==='queue-operation')return;const at=this.now();this.lastRecordAt=at;if(this.active)this.active.lastRecordAt=at;if(this.external)this.external.lastRecordAt=at;
  if(replay&&this.formal){this.replayRecord(r);return;}
  // A delivered task notification is evidence of a real autonomous wake-up.
  // ACP has no unsolicited turn-start: show work through the existing external
  // activity card, without manufacturing a prompt or changing foreground RPCs.
  if(!replay&&r.type==='user'&&r.origin?.kind==='task-notification'&&taskNotification(r)&&!this.active&&!this.external){this.startExternal({id:'autonomous-'+(r.uuid??randomUUID()),start:at,last:0,busySeen:false,lastRecordAt:at,autonomous:true});this.externalCard();this.kick();}
  if(this.external?.autonomous&&r.type==='assistant'&&r.message?.stop_reason==='end_turn')this.endExternal('完成');
  const command=localCommand(r),entryId=this.queue.state.recordMap?.[r.uuid];if(command&&this.active?.entries.includes(entryId))this.active.localCommand={entryId,sessionId:r.sessionId};
  if(localStdout(r)!==null&&this.active?.localCommand?.sessionId===r.sessionId&&this.queue.state.entries.some(e=>e.id===this.active.localCommand.entryId&&e.state==='delivered'))this.finish('end_turn');
  if(r.type==='user'&&/^\[Request interrupted/.test(this.recordText(r.message?.content??r.content))){this.finish(this.formal?'cancelled':'end_turn','终端本轮已中断');this.endExternal('已中断');this.stopConfirmation?.resolve();}}
 endExternal(label){if(!this.external)return;const a=this.external;this.externalCard(label);this.external=null;const state=label==='完成'?'completed':label==='已中断'?'canceled':'failed';this.lifecycle({turnId:a.id,state,...(state==='failed'?{error:{message:label}}:{})});}
 replayRecord(record){
  const at=Date.parse(record.timestamp??'')||0;
  const text=this.recordText(record.message?.content??record.content);
  if(record.type==='user'&&!record.isMeta&&text.trim())this.recoveryRecord={at,pending:!/^\[Request interrupted/.test(text),turnId:'recovered-'+(record.uuid??randomUUID())};
  if(record.type==='assistant'&&record.message?.stop_reason==='end_turn'||localStdout(record)!==null)this.recoveryRecord={at,pending:false};
 }
 recover(hook,frame){
  const candidate=hook&&(!this.recoveryRecord||hook.at>=this.recoveryRecord.at)?hook:this.recoveryRecord;
  if(!candidate?.pending||this.active||this.external)return;
  this.startExternal({id:candidate.turnId,start:this.now(),last:0,busySeen:!!frame.busy,lastRecordAt:this.now(),autonomous:true});
  if(!frame.busy&&frame.reason!=='menu')this.endExternal('恢复时无法确认终端运行状态');
  else this.kick();
 }
 externalCard(label='Claude 正在工作'){const a=this.external;if(!a)return;const seconds=Math.floor((this.now()-a.start)/1000);this.emit({sessionUpdate:'tool_call_update',toolCallId:a.id,title:label+' · '+seconds+'s',kind:'other',status:label==='Claude 正在工作'?'in_progress':label==='出错'?'failed':'completed',content:[{type:'content',content:{type:'text',text:label+'，用时 '+seconds+' 秒'}}]});a.last=this.now();}
 kick(){if(this.closed||this.timer||this.polling||(!this.active&&!this.external))return;this.timer=setTimeout(()=>{this.timer=null;void this.poll();},this.pollMs);}
 shellFrame(f){
  if(f.reason!=='no-prompt'||f.box||!Array.isArray(f.lines))return false;
  const lines=f.lines.map(l=>String(l));
  if(!lines.some(l=>l.trim()))return false;
  const text=lines.join('\n');
  if(/[─━]{8,}/u.test(text)||/esc to\b/i.test(text)||/Enter to select|Esc to cancel|Review your answers|Do you want to proceed/i.test(text))return false;
  return true;
 }
 async poll(){if(this.closed)return;this.polling=true;try{
  this.checkDelivery();const a=this.active??this.external;if(!a)return;
  if(this.now()-a.start>=this.maxMs){if(this.formal)this.failActive('TurnTimeout','终端轮次超时，运行状态未确认');else this.finish('end_turn','终端轮次已达到 6 小时上限，请检查终端');this.endExternal('超时');return;}
  const f=await this.queue.inspect();if(this.closed||a!==(this.active??this.external))return;
  if(f.reason==='menu'&&this.active&&await this.queue.checkDirectMenus?.(a.entries)){this.checkDelivery();return;}
  if(f.reason==='ended'){this.queue.terminalEnded?.();if(this.formal)this.failActive('TerminalExited','终端里的 Claude 已退出');else this.finish('end_turn','终端里的 Claude 已退出');this.endExternal('终端已结束');return;}
  if(f.busy){a.busySeen=true;a.idleSince=null;a.noPromptSince=null;if(this.active&&a===this.active)a.pendingTerminalHook=null;}
  else if(this.shellFrame(f)){
   a.noPromptSince??=this.now();
   const quiet=Math.max(a.noPromptSince,a.lastRecordAt??a.start);
   if(this.now()-quiet>=this.fallbackMs){
    if(this.active){const old=this.active;this.queue.closeCards?.(old.entries);this.active=null;this.fail(old.id,{type:'TerminalExited',message:'终端 Claude 已退出'});this.log('foreground-finished',{id:old.id,stopReason:'failed',reason:'终端 Claude 已退出'});}
    this.endExternal('终端已退出');return;
   }
  }
  else if(f.box&&f.reason!=='menu'){
   a.noPromptSince=null;
   a.idleSince??=this.now();
   const quiet=Math.max(a.idleSince,a.lastRecordAt??a.start);
   const entries=this.active?this.queue.state.entries.filter(e=>this.active.entries.includes(e.id)):[];
   const settled=!this.active||(!entries.some(e=>['queued','writing','verifying'].includes(e.state))&&entries.some(e=>e.state==='delivered'));
   if(settled&&this.now()-quiet>=this.fallbackMs&&!this.formal){this.finish('end_turn');this.endExternal('完成');return;}
  }else {a.idleSince=null;a.noPromptSince=null;}
  if(this.external&&(this.external.last===0||this.now()-this.external.last>=15000))this.externalCard();
 }catch(e){this.log('activity-inspect-error',{error:String(e)});}finally{this.polling=false;this.kick();}}
 async close(){this.closed=true;clearTimeout(this.timer);clearTimeout(this.cancelTimer);while(this.polling)await new Promise(r=>setTimeout(r,10));}
}
