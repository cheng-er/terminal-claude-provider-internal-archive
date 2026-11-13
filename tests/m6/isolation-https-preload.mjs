// Test-only isolation loader for artifacts/m6-https/<runId>. It enforces the
// same builtin-provider lockdown as tests/m6/isolation-preload.mjs without
// changing that historical fixture.
import fs from 'node:fs';
import path from 'node:path';
import {registerHooks} from 'node:module';
const root=path.resolve(process.env.M6_HTTPS_ROOT??''),repoRoot=path.resolve(import.meta.dirname,'../..');
if(!root.includes(path.join('artifacts','m6-https')+path.sep)||!fs.existsSync(path.join(root,'run.json')))throw Error('M6 HTTPS isolation root required');
const run=JSON.parse(fs.readFileSync(path.join(root,'run.json'),'utf8'));
const config=JSON.parse(fs.readFileSync(path.join(root,'home','config.json'),'utf8'));
if(run.root!==root||config.daemon.listen!=='127.0.0.1:'+run.ports.daemon||config.daemon.usage.enabled!==false||config.daemon.relay.enabled!==false)throw Error('Unsafe HTTPS daemon config');
if(Object.entries(config.agents.providers).some(([id,value])=>id!=='terminal-claude'&&value.enabled!==false))throw Error('Builtin providers must be disabled');
if(Object.keys(config.plugins).join()!=='terminal-claude-provider')throw Error('Unexpected plugins');
const provider=config.agents.providers['terminal-claude'];
if(!provider||provider.command.at(-1)!==path.join(repoRoot,'stage/terminal-chat/bridge.mjs'))throw Error('Unexpected bridge path');
const runtime=JSON.parse(fs.readFileSync(provider.env.TERMINAL_CHAT_RUNTIME,'utf8'));
if(runtime.claudeArgs?.[0]!==path.join(repoRoot,'tests/m6/fake-claude.mjs')||runtime.hookPort!==run.hookPort||runtime.nativeMcpHttpsPort!==run.httpsPort)throw Error('Only the synthetic HTTPS terminal is allowed');
registerHooks({load(url,context,next){
 const result=next(url,context);
 if(url.endsWith('/plugins/builtin/index.js')){
  const source=String(result.source);
  if(!source.includes('list = builtinPlugins'))throw Error('Builtin loader changed');
  console.log('M6 HTTPS isolation enforced');
  return {...result,source:source.replace('list = builtinPlugins','list = []')};
 }
 return result;
}});
