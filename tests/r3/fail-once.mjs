import fs from 'node:fs';import path from 'node:path';
const marker=path.join(import.meta.dirname,'fixture/fail-once-'+process.env.TERMINAL_CHAT_MANAGED_SESSION);
if(!fs.existsSync(marker)){fs.writeFileSync(marker,'failed');console.error('M5 intentional first-launch failure');process.exit(23);}
await import('./fake-claude.mjs');
