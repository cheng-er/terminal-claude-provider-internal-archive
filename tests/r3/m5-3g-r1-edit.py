from pathlib import Path
p=Path('m5/stage/terminal-chat/hook/register.mjs');s=p.read_text();s=s.replace('previous?.userPromptSeen&&!newRun&&previous.sessionId===p.session_id','previous?.userPromptSeen&&!newRun&&(!following||previous.sessionId===p.session_id)');p.write_text(s,encoding='utf-8')
