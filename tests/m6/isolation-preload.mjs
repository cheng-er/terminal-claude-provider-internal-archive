import {registerHooks} from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(process.env.M6_ROOT ?? '');
if (!root.endsWith(path.join('artifacts', 'm6'))) throw Error('M6 isolation root required');
const config = JSON.parse(fs.readFileSync(path.join(root, 'home', 'config.json'), 'utf8'));
if (config.daemon.listen !== '127.0.0.1:19660' || config.daemon.usage.enabled !== false) throw Error('Unsafe daemon config');
if (Object.entries(config.agents.providers).some(([id, value]) => id !== 'terminal-claude' && value.enabled !== false)) throw Error('Builtin providers must be disabled');
if (!['m6-terminal-probe', 'terminal-claude-provider'].includes(Object.keys(config.plugins).join())) throw Error('Unexpected plugins');
if (config.agents.providers['terminal-claude']) {
 const provider=config.agents.providers['terminal-claude'];
 if(!provider.command.at(-1).endsWith('tests\\m6\\fake-acp.mjs')){
  if(provider.command.at(-1)!==path.resolve(root,'../../stage/terminal-chat/bridge.mjs'))throw Error('Unexpected bridge path');
  const runtime=JSON.parse(fs.readFileSync(provider.env.TERMINAL_CHAT_RUNTIME,'utf8'));
  if(runtime.claudeArgs?.[0]!==path.resolve(root,'../../tests/m6/fake-claude.mjs')||runtime.hookPort!==19468)throw Error('Only synthetic Claude allowed');
 }
}
registerHooks({load(url, context, next) {
  const result = next(url, context);
  if (url.endsWith('/plugins/builtin/index.js')) {
    const source = String(result.source);
    if (!source.includes('list = builtinPlugins')) throw Error('Builtin loader changed');
    console.log('M6 isolation enforced');
    return {...result, source: source.replace('list = builtinPlugins', 'list = []')};
  }
  return result;
}});
