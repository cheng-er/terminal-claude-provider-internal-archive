import {normalizeClaudeRuntimeModelId} from './vendor/claude-model-manifest.mjs';
import {getManifestModels} from './managed-contract.mjs';
import {readUsageTokenTotal,readCompactionMetadata,ClaudeContextUsageState} from './vendor/claude-usage-rules.mjs';
const fields={input_tokens:'inputTokens',output_tokens:'outputTokens',cache_creation_input_tokens:'cacheCreationInputTokens',cache_read_input_tokens:'cacheReadInputTokens'};
const valid=value=>Number.isSafeInteger(value)&&value>=0;
export const modelCapacity=id=>typeof id==='string'&&id.trim().toLowerCase().endsWith('[1m]')?1000000:(getManifestModels().find(m=>m.id===id)??getManifestModels().find(m=>m.id===normalizeClaudeRuntimeModelId(id)))?.contextWindowMaxTokens;
export class UsageMapper{
 #seen=new Set();#snapshot=null;#size;#model;
 constructor({contextWindowSize,getContextWindowSize,model,getModel}={}){
  if(contextWindowSize!==undefined&&(!valid(contextWindowSize)||!contextWindowSize))throw new RangeError('contextWindowSize must be a known positive capacity');
  this.#model=getModel??(()=>model);this.#size=getContextWindowSize??(r=>contextWindowSize??modelCapacity(this.#model()??r.message?.model));
 }
 observe(record){
  if(!record||record.isSidechain)return null;
  const size=this.#size(record);
  if(record.type==='system'&&record.subtype==='compact_boundary'){
   const id=record.uuid;if(!id||this.#seen.has(id))return null;this.#seen.add(id);
   const post=readCompactionMetadata(record)?.postTokens;
   // ACP requires a numeric used field; no post-count cannot clear it. Keep
   // the previous valid snapshot/occupancy rather than manufacturing a value.
   if(!valid(post))return null;
   const native=new ClaudeContextUsageState(size).buildCompactionUsageEvent(valid(post)?post:undefined);
   this.#snapshot={messageId:id,usage:structuredClone(native.usage)};
   return this.#update(native.usage.contextWindowUsedTokens,size);
  }
  if(record.type!=='assistant')return null;
  const {id,usage}=record.message??{};
  if(!id||!usage||typeof usage!=='object'||!valid(usage.input_tokens))return null;
  const counts={};for(const [key,target]of Object.entries(fields))if(Object.hasOwn(usage,key)){if(!valid(usage[key]))return null;counts[target]=usage[key];}
  if(!Object.keys(counts).length)return null;
  const signature=id+':'+JSON.stringify(counts);if(this.#seen.has(signature))return null;this.#seen.add(signature);
  this.#snapshot={messageId:id,usage:counts};
  return this.#update(readUsageTokenTotal(usage),size);
 }
 #update(used,size){if(!valid(used)||!valid(size)||!size)return null;return {sessionUpdate:'usage_update',used,size,_meta:{'terminal-chat/usage':structuredClone(this.#snapshot)}};}
 snapshot(){return structuredClone(this.#snapshot);}
 reset(){this.#seen.clear();this.#snapshot=null;}
}
