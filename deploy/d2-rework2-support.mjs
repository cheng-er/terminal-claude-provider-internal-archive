import fs from 'node:fs';
export const LOG_LIMIT=5*1024*1024;
export const productLine=(pid,event,details={})=>JSON.stringify({at:new Date().toISOString(),pid,...details,event,direction:event,message:details})+'\n';
// Deliberately constructed product-format fixture, not observed product errors.
export function seedLog(file,pid,budget=LOG_LIMIT-2){
  const line=productLine(pid,'error',{error:'synthetic rotation fixture',count:1}),size=Buffer.byteLength(line);let n=Math.floor(budget/size)-1;
  const remaining=budget-n*size,pad=Math.max(0,Math.floor((remaining-size)/2)),last=productLine(pid,'error',{error:'synthetic rotation fixture'+'x'.repeat(pad),count:1}),b=Buffer.from(line.repeat(n)+last);
  if(b.length>budget||budget-b.length>2)throw Error('SEED_SIZE_INVALID');fs.writeFileSync(file,b);return {bytes:b.length,constructed:true};
}
