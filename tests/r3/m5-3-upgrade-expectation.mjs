import fs from 'node:fs';
const p=new URL('./upgrade.test.mjs',import.meta.url);let s=fs.readFileSync(p,'utf8');
const extra=['commands.mjs','hook-interactions.mjs','hook-server.mjs','hook-settings.mjs','interaction.mjs','interactions.mjs','permission.mjs','plan.mjs','question.mjs','streaming.mjs','thinking.mjs','transcript-extras.mjs','usage.mjs','vendor/NOTICE','vendor/LICENSE','vendor/task-state.mjs','vendor/provider-notices.mjs','vendor/claude-usage-rules.mjs','vendor/claude-thinking-rules.mjs'];
s=s.replace('plan.vendorChanges,2','plan.vendorChanges,8').replace('["MANAGED.md"','['+extra.map(x=>JSON.stringify(x)).join(',')+',"MANAGED.md"');fs.writeFileSync(p,s);
