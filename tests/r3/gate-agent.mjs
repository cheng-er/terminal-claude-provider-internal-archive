import fs from 'node:fs';import readline from 'node:readline';
const file=import.meta.dirname+'/logs/gate-acp.ndjson';let active;
const out=(id,result)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(file,JSON.stringify({at:Date.now(),...m})+'\n');
if(m.method==='initialize')out(m.id,{protocolVersion:1,agentCapabilities:{loadSession:true}});
else if(m.method==='session/new')out(m.id,{sessionId:'m4-gate'});
else if(m.method==='session/load')out(m.id,{});
else if(m.method==='session/prompt'){active={id:m.id,timer:setTimeout(()=>{out(m.id,{stopReason:'end_turn'});active=null;},8000)};}
else if(m.method==='session/cancel'&&active){clearTimeout(active.timer);out(active.id,{stopReason:'cancelled'});active=null;}
});
