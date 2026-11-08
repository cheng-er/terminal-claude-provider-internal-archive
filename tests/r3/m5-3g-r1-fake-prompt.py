from pathlib import Path
p=Path('m5/tests/r3/fake-claude.mjs');s=p.read_text(encoding='utf-8');s=s.replace("{switchSession(input);input='';continue;}","{const command=input;input='';switchSession(command);continue;}");p.write_text(s,encoding='utf-8')
