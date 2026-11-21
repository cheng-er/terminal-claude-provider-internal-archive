// Verbatim historical writer extracted from commit 9fef8bc (9fef8bc12d19fe3d06c8907f54a3323ab4311419),
// file stage/terminal-chat/attachment-retention.mjs lines 1-29 (relative imports adjusted for fixtures/historical/).
import fs from 'node:fs/promises';
import path from 'node:path';
import {atomicJson} from '../../../../stage/terminal-chat/registration.mjs';
import {sweep,isAttachmentAgentId} from '../../../../stage/terminal-chat/attachments.mjs';

// Same policy for managed recovery records and traditional attachment records:
// retain only the newest 500 archived records within 90 days; active never ages out.
export function retainedArchives(rows,now=Date.now()){
 return [...rows].sort((a,b)=>b.at-a.at||a.n.localeCompare(b.n)).filter((r,i)=>i<500&&r.at>=now-7776000000);
}
export async function cleanupAttachments(directory,{records=[],bindings={},retiredAgentIds=[],now=Date.now(),log=()=>{}}={}){
 const root=path.join(directory,'attachments'),file=path.join(directory,'attachment-retention.json');
 let dirs;try{dirs=await fs.readdir(root,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return {removed:[]};throw e;}
 let index;try{index=JSON.parse(await fs.readFile(file,'utf8'));if(index.v!==1||!index.agents||Array.isArray(index.agents))throw Error('附件保留记录格式无效');}catch(e){if(e.code!=='ENOENT')throw e;index={v:1,agents:{}};}
 const existing=new Map(dirs.filter(d=>d.isDirectory()&&!d.isSymbolicLink()&&isAttachmentAgentId(d.name)).map(d=>[d.name.toLowerCase(),d.name]));
 for(const id of retiredAgentIds.filter(isAttachmentAgentId))if(existing.has(id.toLowerCase()))index.agents[id.toLowerCase()]={managed:true,retired:true};
 // Remaining recovery records override a retired sibling of the same agent.
 for(const b of records)if(b.agentId&&existing.has(b.agentId.toLowerCase()))index.agents[b.agentId.toLowerCase()]={managed:true,retired:false};
 for(const b of Object.values(bindings))if(!b.managed&&b.agentId&&existing.has(b.agentId.toLowerCase()))index.agents[b.agentId.toLowerCase()]={managed:false,archived:!!b.archived,at:b.archivedAt?Date.parse(b.archivedAt):now};
 const archived=Object.entries(index.agents).filter(([,r])=>!r.managed&&r.archived).map(([n,r])=>({n,at:r.at}));
 const retained=new Set(retainedArchives(archived,now).map(r=>r.n));
 const keep=[];
 for(const [id,name] of existing){const r=index.agents[id];if(!r||r.managed&&!r.retired||!r.managed&&(!r.archived||retained.has(id)))keep.push(name);}
 // Persist deletion eligibility before sweeping so an interrupted cleanup retries.
 await atomicJson(file,index);
 const result=await sweep({root,keepAgentIds:keep,olderThanMs:0,now:()=>now,log});
 for(const id of result.removed)delete index.agents[id.toLowerCase()];
 await atomicJson(file,index);return result;
}
