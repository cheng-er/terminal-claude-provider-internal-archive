// Transcript counterpart of Paseo's sidechain-tracker: child activity belongs to
// the declared parent Agent/Task card, never to the foreground message stream.
const text=c=>typeof c==='string'?c:Array.isArray(c)?c.filter(b=>b?.type==='text').map(b=>b.text??'').join('\n'):'';
const clip=s=>String(s??'').slice(0,4000);
export class SubagentProgress {
 constructor(){this.agents=new Map();}
 observe(record,meta={}){
  const agentId=meta.agentId??record?.agentId;if(typeof agentId!=='string'||!agentId)return null;
  let state=this.agents.get(agentId);if(!state){state={agentId,items:new Map(),seen:new Set()};this.agents.set(agentId,state);}
  if(meta.toolUseId)state.toolUseId=meta.toolUseId;
  if(record){
   const id=record.uuid??record.id;if(!id||state.seen.has(id))return state;state.seen.add(id);
   const blocks=record.message?.content??record.content;
   if(Array.isArray(blocks))for(const [i,b]of blocks.entries()){
    if(record.type==='assistant'&&b.type==='text')state.items.set(id+':'+i,{text:'回复：'+clip(b.text)});
    else if(record.type==='assistant'&&b.type==='thinking')state.items.set(id+':'+i,{text:'思考：'+clip(b.thinking)});
    else if(record.type==='assistant'&&b.type==='tool_use')state.items.set('tool:'+b.id,{name:b.name,status:'工作中',input:clip(JSON.stringify(b.input??{}))});
    else if(b.type==='tool_result'){const key='tool:'+b.tool_use_id,old=state.items.get(key);if(old)state.items.set(key,{...old,status:b.is_error?'失败':'完成',output:clip(text(b.content))});}
   }
   while(state.items.size>100)state.items.delete(state.items.keys().next().value);
   while(state.seen.size>4000)state.seen.delete(state.seen.values().next().value);
  }
  return state;
 }
 render(state){return [...state.items.values()].map(x=>x.text??[x.name+' · '+x.status,x.input,x.output].filter(Boolean).join('\n')).join('\n\n').slice(-24000);}
}
