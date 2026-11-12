import fs from 'node:fs/promises';
import path from 'node:path';
import {captureNativeCliPin} from '../stage/terminal-chat/native-cli-admission.mjs';
export async function wrapFakeCli(cli,directory){
 if(cli.admissionPin)return cli;
 await fs.mkdir(directory,{recursive:true});
 const client=path.join(directory,'fixture-client.mjs'),host=path.join(directory,'fixture-host.mjs'),entry=path.join(directory,'fixture-cli.mjs');
 await fs.writeFile(client,`import {randomUUID} from 'node:crypto';import {spawnSync} from 'node:child_process';import {pathToFileURL} from 'node:url';
export class DaemonClient {
async close(){}
async sendAgentMessage(agentId,text,options={}){const m={type:'send_agent_message_request',requestId:randomUUID(),messageId:randomUUID(),agentId,text,sourceAgentId:options.sourceAgentId};const p=await this.sendRequest({message:m});if(!p.accepted)throw Error('rejected');return {deliveryStatus:p.deliveryStatus};}
async sendRequest(p){return this.sendSessionPayload(p.message);}
async sendSessionPayload(m){if(m.type==='wait_for_finish_request'){globalThis.__nativeTestClient=this;if(process.env.NATIVE_TEST_WAIT_SCRIPT)await import(pathToFileURL(process.env.NATIVE_TEST_WAIT_SCRIPT).href);return {status:'idle'};}const program=process.argv[2],prefix=JSON.parse(process.argv[3]),args=process.argv.slice(4),before=process.argv;if(program===process.execPath){try{if(prefix[0]==='-e'){process.argv=[program,...args];await import('data:text/javascript;base64,'+Buffer.from(prefix[1]).toString('base64'));}else{process.argv=[program,...prefix,...args];await import(pathToFileURL(prefix[0]).href);}}finally{process.argv=before;}}else{const r=spawnSync(program,[...prefix,...args],{stdio:'inherit',env:process.env});if(r.status!==0){process.exitCode=r.status??1;throw Object.assign(Error('fake transport failed'),{code:'FAKE_TRANSPORT'});}}return {accepted:process.env.NATIVE_TEST_REJECT!=='1',requestId:m.requestId,deliveryStatus:'queued'};}
async waitForFinish(agentId){return this.sendRequest({message:{type:'wait_for_finish_request',requestId:randomUUID(),agentId}});}
}`);
 await fs.writeFile(host,`import {DaemonClient} from './fixture-client.mjs';export function createHostClient(){return new DaemonClient();}`);
 await fs.writeFile(entry,`import {createHostClient} from './fixture-host.mjs';const client=createHostClient();try{await client.sendAgentMessage('target','fixture',{sourceAgentId:process.env.PASEO_AGENT_ID});if(!process.argv.slice(4).includes('--no-wait'))await client.waitForFinish('target');await client.close();}catch(e){console.error(e.code??e.message);process.exitCode||=1;}`);
 const args=[entry,cli.program,JSON.stringify(cli.args??[])];
 const admissionPin=await captureNativeCliPin({program:process.execPath,args,clientModule:client,hostModule:host,factorySpecifier:'./fixture-host.mjs',files:[entry]});
 return {program:process.execPath,args,admissionPin};
}
