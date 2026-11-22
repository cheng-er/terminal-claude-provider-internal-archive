import path from 'node:path';
export const registrationCommand=(runtime,node=process.execPath)=>'"'+node+'" "'+path.resolve(import.meta.dirname,'hook/register.mjs')+'" --runtime "'+runtime+'" --terminal-chat-owned-v1';
export function hookSettings({port,runtimeFile,node=process.execPath}){
 if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid hook port');
 const http=(event,timeout)=>({type:'http',url:`http://127.0.0.1:${port}/terminal-chat/${event}`,headers:{'X-Paseo-Terminal-Id':'$PASEO_TERMINAL_ID'},allowedEnvVars:['PASEO_TERMINAL_ID'],timeout});
 const command=registrationCommand(runtimeFile,node),notification='"'+node+'" "'+path.resolve(import.meta.dirname,'hook/notify.mjs')+'" --runtime "'+runtimeFile+'"';
 return {promptSuggestionEnabled:false,hooks:{...Object.fromEntries(['SessionStart','UserPromptSubmit','SessionEnd'].map(e=>[e,[{hooks:[{type:'command',command,timeout:1}]}]])),...Object.fromEntries(['MessageDisplay','Stop','StopFailure'].map(e=>[e,[{hooks:[http(e,1)]}]])),PermissionRequest:[{hooks:[http('PermissionRequest',1800)]}],PreToolUse:[{matcher:'AskUserQuestion',hooks:[http('PreToolUse',1800)]}],Notification:[{matcher:'permission_prompt',hooks:[{type:'command',command:notification,timeout:1}]}]}};
}
export function hookSettingsForLaunch({port,runtimeFile,node=process.execPath}){
 if(port)return hookSettings({port,runtimeFile,node});
 const {hooks,...settings}=hookSettings({port:1,runtimeFile,node});
 return settings;
}
