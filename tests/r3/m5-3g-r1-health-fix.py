from pathlib import Path
p=Path('m5/tests/r3/m5-3g-r1-health.ps1');s=p.read_text(encoding='utf-8-sig').replace("if(Test-Path -LiteralPath $receipt){foreach($item in @(Get-Content -Raw -Encoding UTF8 -LiteralPath $receipt|ConvertFrom-Json)){", "if(Test-Path -LiteralPath $receipt){\n $items=Get-Content -Raw -Encoding UTF8 -LiteralPath $receipt|ConvertFrom-Json\n foreach($item in $items){")
p.write_text(s,encoding='utf-8')
p=Path('m5/tests/r3/m5-3g-r1-report.py');s=p.read_text(encoding='utf-8').replace('收尾使用 PID/CreationDate 核验，只停止本任务进程；', '收尾使用本 job 的绝对运行时路径及 PID/CreationDate 核验，只停止本任务进程。原健康脚本按 m5 路径过宽，误把主会话的 paseo-dispatch --prompt-file 等待进程计作残留；已缩小为运行时路径与本轮 PID 回执，调用方进程保留为 externalTaskCallers，不终止。');p.write_text(s,encoding='utf-8')
