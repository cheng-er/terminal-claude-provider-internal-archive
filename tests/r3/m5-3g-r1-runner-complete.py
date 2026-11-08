from pathlib import Path
p=Path('m5/tests/r3/m5-3g-r1-final.mjs');s=p.read_text(encoding='utf-8').replace("check('final-review-repro',", "check('final-legacy-prompt',process.execPath,'--test','--test-reporter=tap','m5-3g-r1-legacy-prompt.test.mjs');\n check('final-review-repro',");p.write_text(s,encoding='utf-8')
p=Path('m5/tests/r3/m5-3g-r1-report.py');s=p.read_text(encoding='utf-8').replace('另用实际 ACP bridge 子进程', '另用 mock SDK 下的实际 ACP bridge 子进程');p.write_text(s,encoding='utf-8')
