import fs from 'node:fs';import {randomUUID} from 'node:crypto';
export const root=import.meta.dirname,sleep=ms=>new Promise(r=>setTimeout(r,ms));
export const tid=name=>JSON.parse(fs.readFileSync(root+'/fixture/terminal-'+name+'.json')).terminal.id;
export const aid=name=>JSON.parse(fs.readFileSync(root+'/fixture/registry/bindings.json')).bindings[tid(name)].agentId;
export const reg=name=>JSON.parse(fs.readFileSync(root+'/fixture/registry/'+tid(name)+'.json'));
export const state=name=>JSON.parse(fs.readFileSync(root+'/fixture/registry/delivery/'+reg(name).runId+'.json'));
export const fakeLog=name=>fs.readFileSync(root+'/logs/fake-'+name+'.ndjson','utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
export async function wait(p,ms=12000){const end=performance.now()+ms;while(!await p()){if(performance.now()>end)throw Error('condition timeout');await sleep(25);}}
export async function control(name,op,extra={}){const nonce=randomUUID();fs.appendFileSync(root+'/fixture/control-'+name+'.ndjson',JSON.stringify({op,nonce,...extra})+'\n');await wait(()=>fakeLog(name).some(r=>r.nonce===nonce));}
