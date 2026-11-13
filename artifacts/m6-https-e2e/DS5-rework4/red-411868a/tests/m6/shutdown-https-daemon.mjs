import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const root=path.resolve(process.env.M6_HTTPS_ROOT??'');
if(!root||!fs.existsSync(path.join(root,'run.json')))throw Error('M6_HTTPS_ROOT required');
const run=JSON.parse(fs.readFileSync(path.join(root,'run.json'),'utf8'));
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const client=new DaemonClient({url:run.daemonUrl,clientId:'m6-official-daemon-stop',clientType:'cli',appVersion:'0.16.0-beta.2',reconnect:{enabled:false}});
try{
 await client.connect();
 const result=await client.shutdownServer({timeout:15000});
 console.log(JSON.stringify({ok:true,result}));
}finally{
 try{await client.close();}catch{}
}
