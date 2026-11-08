from pathlib import Path
p=Path('m5/tests/r3')
s=(p/'m5-3g-session.test.mjs').read_text(encoding='utf-8-sig'); start=s.index('const put='); end=s.index("for(const reason")
helper="import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';import {register} from '../../stage/terminal-chat/hook/register.mjs';import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';\n"+s[start:end].replace('async function fixture','export async function fixture').replace("const owner=new ManagedOwner", "const logs=[];const owner=new ManagedOwner").replace('log(){}','log:(event,data)=>logs.push({event,...data})').replace('return {d,sid','return {logs,d,sid')
(p/'m5-3g-r1-fixture.mjs').write_text(helper,encoding='utf-8')
for name in ['run.mjs','suite.mjs','session-scenes.mjs','notice-scenes.mjs','takeover-scenes.mjs','visible-timeout.mjs','exitdraft.mjs','native-recovery.mjs','regressions.mjs','start-web.ps1','cleanup.ps1','health.ps1','isolation.mjs']:
 src=p/('m5-3g-'+name)
 (p/('m5-3g-r1-'+name)).write_text(src.read_text(encoding='utf-8-sig').replace('m5-3g-','m5-3g-r1-'),encoding='utf-8')
s=(p/'m5-3g-r1-suite.mjs').read_text();s=s.replace('"m5-3g-r1-session.test.mjs","m5-3g-r1-notice.test.mjs"','"m5-3g-session.test.mjs","m5-3g-notice.test.mjs","m5-3g-r1-fixes.test.mjs"');(p/'m5-3g-r1-suite.mjs').write_text(s)
(p/'m5-3g-r1-legacy-reselect.mjs').write_text(Path('m5/review/m5-3g-repro/legacy-reselect.mjs').read_text(),encoding='utf-8')
