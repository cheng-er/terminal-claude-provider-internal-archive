from pathlib import Path
p=Path('m5/M5-3g-实施报告.md');s=p.read_text(encoding='utf-8').replace('最后首条登记的 cwd 取值','最后以新 run 首条 SessionStart 的 cwd 取值；传统终端以本 run 第一条登记的 cwd 取值');p.write_text(s,encoding='utf-8')
