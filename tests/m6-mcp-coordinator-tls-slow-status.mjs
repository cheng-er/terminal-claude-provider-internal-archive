// Test-only delay for the R4 out-of-order status publication regression.
import fs from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
const real=fs.promises.rename.bind(fs.promises);
fs.promises.rename=async function(source,destination){
 if(String(destination).endsWith('native-mcp-status.json')){
  let row;try{row=JSON.parse(await fs.promises.readFile(source,'utf8'));}catch{}
  if(row?.state==='available')await delay(1600);
 }
 return real(source,destination);
};
