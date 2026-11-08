from pathlib import Path
p=Path('m5/tests/r3/m5-3g-r1-proof.mjs');s=p.read_text(encoding='utf-8').replace("checked('final-A',493)","checked('final-A',494)").replace('A:493','A:494');p.write_text(s,encoding='utf-8')
