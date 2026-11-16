export const visibleRestartTimeoutNotice='终端没有按时退出。请到项目工作区的可操作终端确认 Claude 已退出，再发送 /restart-terminal 重试。当前终端仍保留。';

export function managedNoticeEvent(binding){
 if(!binding)return null;
 const visibleFailure=binding.state==='close-timeout'&&binding.terminalVisible===true;
 const visibleTimeout=visibleFailure&&binding.stopFailure?.stage!=='identity';
 // A retained success notice must not lend its already-acked ID to a later
 // startup/stop failure. Legacy errors get a stable ID scoped to the operation.
 const notice=visibleFailure||!binding.error||binding.notice?.text===binding.error?binding.notice:null;
 const originalText=visibleTimeout?visibleRestartTimeoutNotice:binding.error??notice?.text;
 const control=binding.mcpAvailability?.source==='native-mcp-control'?binding.mcpAvailability:null;
 const combined=!!(control?.message&&originalText&&originalText!==control.message),text=combined?originalText+'\n'+control.message:originalText??control?.message;
 if(!text)return null;
 const originalId=notice?.id??JSON.stringify([binding.runId,binding.epoch,binding.state,binding.lastVisibleRestartRequest??binding.lastRestartRequest,originalText??text]);
 return {id:combined?JSON.stringify([originalId,'native-mcp-control',control.challengeHash,control.code]):originalId,
  operationId:notice?.operationId,text,commandResult:visibleFailure||notice?.kind==='forced-restart'||notice?.kind==='options-restart-blocked'};
}

// Ownership is local to the live ACP command; the event and its ack are durable.
export function commandOwnsNotice(event,command,transportClosed=false){
 return !!event?.commandResult&&!!event.operationId&&!transportClosed&&
  command?.noticeOperation===event.operationId&&command.controller?.signal.aborted===false;
}
