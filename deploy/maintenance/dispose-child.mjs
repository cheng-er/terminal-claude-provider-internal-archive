import {classifyMaintenance} from './index.mjs';

async function main(){
  const [registry,agentsRoot]=process.argv.slice(2);
  const result=await classifyMaintenance({registry,agentsRoot});
  process.stdout.write(JSON.stringify(result));
}

if(import.meta.main){
  try{await main();}
  catch{process.exitCode=1;}
}
