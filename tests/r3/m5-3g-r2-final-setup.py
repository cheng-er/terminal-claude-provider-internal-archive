from pathlib import Path
p=Path('m5/tests/r3');s=(p/'m5-3g-r1-final.mjs').read_text(encoding='utf-8').replace('m5-3g-r1-', 'm5-3g-r2-')
s=s.replace("'m5-3g-r2-stuck-reselect.test.mjs'", "'m5-3g-r1-stuck-reselect.test.mjs'")
s=s.replace("'r1-online'", "'r2-online'").replace("'r1-stage'", "'r2-stage'")
s=s.replace("check('final-sessions'", "check('final-cwd-scenes',process.execPath,'m5-3g-r2-cwd-scenes.mjs');\n check('final-sessions'")
s=s.replace(";run('python',['m5-3g-r2-report.py']);",';')
(p/'m5-3g-r2-final.mjs').write_text(s,encoding='utf-8')
