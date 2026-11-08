import fs from 'node:fs/promises';import path from 'node:path';
const required=['terminalId','workspaceId','sessionId','transcriptPath','cwd','event','updatedAt'];
export async function discover(directory,terminals){
 let files;try{files=await fs.readdir(directory);}catch(e){if(e.code==='ENOENT')return [];throw Error('终端登记目录读取失败');}
 const live=new Map(terminals.map(t=>[t.id,t])),entries=[];
 for(const name of files.filter(n=>n.endsWith('.json'))){const id=name.slice(0,-5),t=live.get(id);if(!t)continue;
  const entry={terminalId:id,workspaceId:t.workspaceId,name:t.name,valid:false,error:null,reg:null};
  try{const r=JSON.parse((await fs.readFile(path.join(directory,name),'utf8')).replace(/^\uFEFF/,''));
   if(r?.v!==1||required.some(k=>typeof r[k]!=='string'||!r[k])||!Number.isInteger(r.generation)||r.generation<1||typeof r.ended!=='boolean'||!path.isAbsolute(r.transcriptPath)||!path.isAbsolute(r.cwd)||!Number.isFinite(Date.parse(r.updatedAt)))throw Error('会话登记字段缺失或格式错误');
   if(r.terminalId!==id||r.workspaceId!==t.workspaceId)throw Error('终端登记身份不符');
   entry.reg=r;if(r.ended)entry.error='Claude 会话已结束';else entry.valid=true;
  }catch(e){entry.error=e instanceof SyntaxError?'会话登记 JSON 损坏':e.code?'会话登记读取失败':e.message;}
  entries.push(entry);
 }
 return entries;
}
