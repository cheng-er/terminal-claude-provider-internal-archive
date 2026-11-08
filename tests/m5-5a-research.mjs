import fs from 'node:fs';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'..');
const src=path.join(process.env.USERPROFILE,'.claude/projects/D--CCSwitch/b52a4b6c-f3b5-4cf2-b889-00fd39479bb2.jsonl');
const rows=fs.readFileSync(src,'utf8').split('\n').flatMap(s=>{try{return [JSON.parse(s)];}catch{return [];}});
const command=rows.find(r=>r.type==='system'&&r.subtype==='local_command'&&r.content.includes('<command-name>/context'));
const i=rows.indexOf(command),stdout=rows.slice(i+1).find(r=>r.type==='system'&&r.subtype==='local_command'&&r.content.includes('<local-command-stdout>'));
const markdown=rows.slice(i+1).find(r=>r.type==='user'&&r.isMeta&&typeof r.message?.content==='string'&&r.message.content.startsWith('## Context Usage'));
const compact=rows.find(r=>r.subtype==='compact_boundary');
if(!command||!stdout||!markdown||!compact)throw Error('Sample shape missing');
// Reconstruct only structural keys from the real sample; never retain its body or identities.
const clean=(r,id,content)=>({...Object.fromEntries(Object.keys(r).map(k=>[k,['type','subtype','isSidechain','isMeta','isDisplayOnly','rendered'].includes(k)?r[k]:null])),parentUuid:null,uuid:id,sessionId:'s',timestamp:'2026-01-01T00:00:00.000Z',cwd:'D:/fixture',...(r.message?{message:{role:r.message.role,content}}:{content})});
const fixture=[clean(command,'context-command','<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>'),clean(stdout,'context-stdout','<local-command-stdout>\u001b[32mContext Usage\u001b[0m\n[placeholder]</local-command-stdout>'),clean(markdown,'context-markdown','## Context Usage\n\n| Category | Tokens |\n|---|---|\n| Placeholder | 123 |'),{...clean(compact,'compact-boundary','Conversation compacted'),compactMetadata:{trigger:'manual',preTokens:461999,postTokens:1234,cumulativeDroppedTokens:460765,durationMs:1000}}];
fs.writeFileSync(path.join(root,'tests/r3/fixtures/m5-5a-local.json'),JSON.stringify(fixture,null,2)+'\n');
const web=path.join(root,'tests/fixtures/paseo-web/_expo/static/js/web');const source=fs.readFileSync(path.join(web,fs.readdirSync(web).find(n=>n.startsWith('index-')&&n.endsWith('.js'))),'utf8');
const snippets=[];for(const pattern of [/["']exit["']/g,/["']clear["']/g]){for(const m of source.matchAll(pattern)){const part=source.slice(Math.max(0,m.index-300),m.index+650);if(/archive|clearAgent|command|provider|sendMessage|handle|slash|reset|onSubmit/i.test(part))snippets.push({offset:m.index,code:part});}}
fs.writeFileSync(path.join(root,'logs/m5-5a-client-commands.json'),JSON.stringify(snippets,null,2));
console.log(JSON.stringify({sampleTypes:fixture.map(r=>[r.type,r.subtype,r.isMeta]),clientSnippets:snippets.length}));
