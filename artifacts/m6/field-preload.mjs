import fs from 'node:fs';
import path from 'node:path';
import {registerHooks} from 'node:module';
const root=path.resolve(import.meta.dirname),home=path.resolve(process.env.M6_FIELD_HOME??'');
if(!home.startsWith(path.join(root,'persistence-fields')+path.sep)||path.basename(home)!=='home')throw Error('Field isolation home required');
const config=JSON.parse(fs.readFileSync(path.join(home,'config.json')));
if(config.daemon.listen!=='127.0.0.1:19660'||config.daemon.usage.enabled!==false||config.daemon.mcp.enabled!==false||config.daemon.relay.enabled!==false)throw Error('Unsafe field daemon');
for(const [id,p]of Object.entries(config.agents.providers))if(id==='terminal-claude'){
 if(p.command[1]!==path.join(root,'field-acp.mjs'))throw Error('Only synthetic field ACP allowed');
}else if(p.enabled!==false)throw Error('Builtin must be disabled');
registerHooks({load(url,context,next){const r=next(url,context);if(url.endsWith('/plugins/builtin/index.js')){const s=String(r.source);if(!s.includes('list = builtinPlugins'))throw Error('Builtin loader changed');return {...r,source:s.replace('list = builtinPlugins','list = []')};}return r;}});
