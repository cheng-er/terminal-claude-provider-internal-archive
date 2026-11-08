from pathlib import Path
p=Path('m5/tests/r3')
for n in ['run.mjs','session-scenes.mjs','notice-scenes.mjs','takeover-scenes.mjs','visible-timeout.mjs','exitdraft.mjs','native-recovery.mjs','regressions.mjs','start-web.ps1','stop-daemon.ps1','cleanup.ps1','health.ps1','isolation.mjs','audit.mjs','proof.mjs']:
 (p/('m5-3g-r2-'+n)).write_text((p/('m5-3g-r1-'+n)).read_text(encoding='utf-8-sig').replace('m5-3g-r1-','m5-3g-r2-'),encoding='utf-8')
s=(p/'m5-3g-r1-suite.mjs').read_text(encoding='utf-8').replace("'m5-3g-r1-run.mjs'","'m5-3g-r2-run.mjs'").replace('"m5-3g-r1-fixes.test.mjs"','"m5-3g-r1-fixes.test.mjs","m5-3g-r2-cwd.test.mjs"');(p/'m5-3g-r2-suite.mjs').write_text(s,encoding='utf-8')
(p/'m5-3g-r2-legacy-reselect.mjs').write_text(Path('m5/review/m5-3g-r1-repro/legacy-reselect.mjs').read_text(encoding='utf-8-sig'),encoding='utf-8')
