from pathlib import Path
p=Path('m5/tests/r3/m5-3g-r1-session-scenes.mjs');s=p.read_text(encoding='utf-8').replace('await wait(()=>b().claudeSessionId===uuid);',"await wait(()=>b().claudeSessionId===uuid&&row().currentVisible?.sessionId===uuid&&read(dir+'/bindings.json').bindings[visible.terminalId]?.claudeSessionId===uuid);");p.write_text(s,encoding='utf-8')
