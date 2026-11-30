export const visibleRestartTimeoutNotice='终端没有按时退出。请到项目工作区的可操作终端确认 Claude 已退出，再发送 /restart-terminal 重试。当前终端仍保留。';

export function managedNoticeEvent(binding){
 if(!binding)return null;
 const visibleFailure=binding.state==='close-timeout'&&binding.terminalVisible===true;
 const visibleTimeout=visibleFailure&&binding.stopFailure?.stage!=='identity';
 // A retained success notice must not lend its already-acked ID to a later
 // startup/stop failure. Legacy errors get a stable ID scoped to the operation.
 const notice=visibleFailure||!binding.error||binding.notice?.text===binding.error?binding.notice:null;
 const text=visibleTimeout?visibleRestartTimeoutNotice:binding.error??(['mcp-control-unavailable','empty-session'].includes(notice?.kind)?null:notice?.text);
 if(!text)return null;
 const originalId=notice?.id??JSON.stringify([binding.runId,binding.epoch,binding.state,binding.lastVisibleRestartRequest??binding.lastRestartRequest,text]);
 const level=binding.error||visibleFailure?'error':notice?.kind==='options-restart-blocked'?'warning':'info';
 const message=visibleTimeout?'终端未按时退出，重开未完成。请确认 Claude 已退出，再用 /restart-terminal 重试。':
  visibleFailure?'无法确认原终端状态，重开未完成。请核对终端后再试。':
  binding.error?'终端运行异常。请检查终端，或用 /restart-terminal 重开。':
  notice?.kind==='options-restart-blocked'?'上一次操作结果待确认，终端未重开。请核对结果后再试。':
  '终端已重开并保留上下文。可以继续发送消息。';
 return {id:originalId,level,message,
  operationId:notice?.operationId,text,commandResult:visibleFailure||notice?.kind==='forced-restart'||notice?.kind==='options-restart-blocked'};
}

// Ownership is local to the live ACP command; the event and its ack are durable.
export function commandOwnsNotice(event,command,transportClosed=false){
 return !!event?.commandResult&&!!event.operationId&&!transportClosed&&
  command?.noticeOperation===event.operationId&&command.controller?.signal.aborted===false;
}
