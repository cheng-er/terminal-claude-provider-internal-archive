import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {baseFiles} from './fixtures/plugin-p1-review2.mjs';
import {run} from '../../deploy/plugin-p1/check.mjs';

const cases=[
  ['A3','deploy/net/local.cjs',"const {Server:S}=require('net');new S();",1],
  ['A3','deploy/lib/network.mjs',"import {createRequire} from 'module';const req=createRequire(import.meta.url);const {createServer:build}=req('http');build();",1],
  ['A3','server/input.ts',"import {spawn as open} from 'node:child_process';export const go=b=>open('fixture').stdin.write(b);",1],
  ['A3','hook-server.mjs',"import http from 'http';const srv=http.createServer();srv.listen(0,'::1');",0],
  ['A3','hook-server.mjs',"import * as net from 'net';const s=net.createServer();s.listen(1,process.env.ADDRESS);",2],
  ['A3','hook-server.mjs',"import tls from 'tls';tls.createServer().listen({port:0,host:'0.0.0.0'});",1],
  ['A4','server/fs.ts',"import {chmod} from 'node:fs/promises';const root=process.env.PASEO_HOME;function update(f){return chmod(f,0o600);}update(root+'/agents/a');",1],
  ['A4','server/dest.ts',"import * as fs from 'fs';import {join} from 'path';fs.symlinkSync('fixture',join(process.env.PASEO_HOME,'agents','x'));",1],
  ['A4','deploy/lib/write.ts',"import {open as acquire} from 'fs/promises';const {PASEO_HOME:home}=process.env; acquire(home+'/agents/stub', 'r+');",1],
  ['A4','server/readonly.ts',"import fs from 'fs';fs.openSync(process.env.PASEO_HOME+'/agents/x','r');",0],
  ['A2','server/split.ts',"import path from 'node:path';export const f=path.join('root','resources','app.asar','dist','x');",1],
  ['A2','server/escaped.ts',"import {resolve} from 'path';export const f=resolve('sdk','node_modules','@getpaseo','client','dist','entry.js');",1],
  ['A2','server/dynamic.ts',"import {createRequire} from 'module';const req=createRequire(import.meta.url);req('@getpaseo/client');",1],
  ['S1','server/secondary.ts',"import {createRequire} from 'module';const req=createRequire(import.meta.url);req('../sdk/node_modules/@getpaseo/client/dist/index.js');",1],
  ['S1','server/assigned-loader.ts',"export async function read(unknownRoot){const target=await externalResolver(unknownRoot);return import(target);}",1],
  ['S1','server/byte-loader.ts',"import {readFileSync as read} from 'fs'; const body=read('../sdk/node_modules/@getpaseo/client/dist/index.js','utf8');new Function(body);",1],
  ['S1','server/byte-loader2.ts',"import fs from 'node:fs';eval(fs.readFileSync('../sdk/node_modules/@getpaseo/client/dist/index.js','utf8'));",1],
];
for(const [rule,file,code,expected] of cases){
  test('自加 '+rule+' '+file+' '+expected,t=>{
    const parent=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(import.meta.dirname,'../../../runs/rework2/fixtures'));
    fs.mkdirSync(parent,{recursive:true});const root=fs.mkdtempSync(path.join(parent,'cap-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    fs.mkdirSync(path.join(root,'stage/terminal-chat'),{recursive:true});
    const relative=file.startsWith('deploy/')?file:'stage/terminal-chat/'+file;
    const dest=path.join(root,relative);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,code);
    if(rule==='S1')for(const [name,body] of Object.entries(baseFiles)){
      if(!['sdk.mjs','vendor-version.mjs','package-lock.json'].includes(name)&&!name.startsWith('sdk/'))continue;
      const dest=path.join(root,'stage/terminal-chat',name==='sdk.mjs'?'tools/plugin-files/sdk.mjs':name);
      fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,body);
    }
    const result=run(root,rule);
    assert.equal(result.exit,expected,JSON.stringify(result));
    if(expected)assert.ok(result.findings.some(row=>row.file===relative&&row.rule===rule));
  });
}
