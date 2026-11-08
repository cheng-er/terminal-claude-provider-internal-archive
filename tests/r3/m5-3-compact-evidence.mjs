import fs from 'node:fs';import path from 'node:path';
const root=path.join(import.meta.dirname,'regression/review/real'),records=[];
for(const name of fs.readdirSync(root).filter(n=>n.endsWith('.jsonl'))){
 for(const line of fs.readFileSync(path.join(root,name),'utf8').split('\n')){let r;try{r=JSON.parse(line);}catch{continue;}
  if(r.type==='system'&&r.subtype==='compact_boundary'){const m=r.compactMetadata??r.compact_metadata??r.compactionMetadata??{};records.push({file:name,keys:Object.keys(r),metadataKeys:Object.keys(m),tokens:Object.fromEntries(Object.entries(m).filter(([k,v])=>/tokens/i.test(k)&&typeof v==='number'))});}
 }
}
const out={scope:'existing tests/r3/regression/review/real only; no user credentials/config',records};
fs.writeFileSync(path.join(import.meta.dirname,'../../logs/m5-3-compact-evidence.json'),JSON.stringify(out,null,2));console.log(JSON.stringify(out));
