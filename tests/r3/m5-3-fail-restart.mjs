import fs from 'node:fs';import path from 'node:path';
const args=process.argv.slice(2),marker=path.join(import.meta.dirname,'fixture/m5-3-fail-restart-'+process.env.TERMINAL_CHAT_MANAGED_SESSION);
if(args[args.indexOf('--effort')+1]==='low'&&!fs.existsSync(marker)){fs.writeFileSync(marker,'failed once');console.error('M5-3 intentional changed-option restart failure');process.exit(23);}
await import('./fake-claude.mjs');
