// Test-only module interception: installed files are never changed. 0.15.0 has
// no builtin-plugin config switch (PluginService.start ignores that switch).
import {registerHooks} from 'node:module';import fs from 'node:fs';
const file=process.env.M5_ISOLATED_CONFIG;
if(!file||!/[\\/]m5[\\/]paseo-home(?:-r[234])?[\\/]config\.json$/.test(file))throw Error('Isolated config required');
const c=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
if(c.agents?.providers?.claude?.enabled!==false||c.daemon?.usage?.enabled!==false||c.pluginsEnabled!==false)throw Error('Unsafe isolation config');
registerHooks({load(url,context,next){const r=next(url,context);if(url.endsWith('/plugins/builtin/index.js')){const source=String(r.source);const needle='list = builtinPlugins';if(!source.includes(needle))throw Error('Builtin loader changed; refuse startup');console.log(JSON.stringify({msg:'M5 isolation enforced',claudeProvider:false,claudeUsageSource:false,usage:false,pid:process.pid}));return {...r,source:source.replace(needle,'list = []')};}return r;}});
