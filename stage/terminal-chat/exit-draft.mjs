// Only inspect prompt text inside the same structural frame used by delivery.
export function promptDraft(lines,frame){
 if(frame.reason!=='draft')return undefined;
 const clean=lines.map(l=>String(l).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g,'').trimEnd()),borders=clean.map((l,i)=>/^\s*[─━]{8,}\s*$/u.test(l)?i:-1).filter(i=>i>=0),area=clean.slice(borders.at(-2)+1,borders.at(-1));
 return area.length&&area.slice(1).every(l=>!l.trim())?area[0].replace(/^\s*❯[ \u00a0]?/u,''):undefined;
}
export async function stableExitDraft(inspect,{now=Date.now,pause=ms=>new Promise(r=>setTimeout(r,ms)),assertCurrent=async()=>{},timeoutMs=3000}={}){
 const end=now()+timeoutMs;let count=0,frame;
 do{
  await assertCurrent();frame=await inspect();
  if(frame.ended||frame.processExited||frame.present===false)return {...frame,exitDraftStable:false};
  count=frame.promptText==='/exit'&&!frame.busy&&!frame.menu?count+1:0;
  if(count>=3)return {...frame,exitDraftStable:true};
  if(now()>=end)break;await pause(Math.min(50,end-now()));
 }while(now()<=end);
 return {...frame,exitDraftStable:false};
}
