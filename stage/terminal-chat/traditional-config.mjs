// A fixed binding marker, not a model selection or a terminal command.
export const traditionalModelId='readonly';
export function traditionalConfigOptions(){const name='绑定现有终端（模型在终端设置）';return [{id:'model',category:'model',name,type:'select',currentValue:traditionalModelId,options:[{value:traditionalModelId,name}]}];}
export function confirmTraditionalConfig(params,{sessionId,bound}){
 if(!bound||!sessionId||params.sessionId!==sessionId)throw Error('传统终端会话未绑定或身份不符');
 if(params.configId!=='model'||params.value!==traditionalModelId)throw Error('固定终端绑定只接受 readonly；模型请在终端设置');
 return {configOptions:traditionalConfigOptions()};
}
