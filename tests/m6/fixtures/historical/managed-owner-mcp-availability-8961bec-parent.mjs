// Verbatim historical writer extracted from commit 8961bec^ (63c1488197c8fb5ff2d60a0e2b5b50f035995f7d),
// file stage/terminal-chat/managed-owner.mjs lines 53-59.
import {createHash} from 'node:crypto';

export class HistoricalManagedOwnerMcp {
 constructor({mcp=null}={}){this.mcp=mcp;}
 setMcpAvailability(b,code,status){
  const context=this.mcp?.context?.snapshot(),challengeHash=status?.challengeHash??createHash('sha256').update(JSON.stringify([context?.bootToken??null,context?.connectionNonce??null])).digest('hex');
  const failed=status?.state==='failed',active=['queued','validating','running','awaiting-open'].includes(status?.state),message=failed?'Paseo 工具连接未恢复，请刷新对话后重试。':active?'Paseo 工具暂不可用，正在恢复连接。':'Paseo 工具连接不可用，请刷新对话后重试。';
  b.mcpAvailability={version:1,source:'native-mcp-control',code:failed?status.code:code,challengeHash,state:status?.state??'blocked',message};
  if(!b.notice||b.notice.kind==='mcp-control-unavailable')b.notice={id:'mcp-control:'+b.acpSessionId+':'+challengeHash+':'+b.mcpAvailability.code,kind:'mcp-control-unavailable',text:message};
 }
 clearMcpAvailability(b){if(b.mcpAvailability?.source==='native-mcp-control')delete b.mcpAvailability;if(b.notice?.kind==='mcp-control-unavailable')delete b.notice;}
}
